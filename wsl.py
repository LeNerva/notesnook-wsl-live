"""Explicit local sign-in supervisor and credential-free MCP stdio relay for WSL."""
import base64
import errno
import getpass
import json
import os
import re
from pathlib import Path
import resource
import select
import shutil
import socket
import stat
import struct
import subprocess
import sys
import warnings

ROOT = Path(__file__).resolve().parent
DIRECTORY = Path('/tmp') / f'nn-reader-{os.getuid()}'
ADDRESS = DIRECTORY / 'reader.sock'


def verify_directory():
    info = DIRECTORY.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise PermissionError


def stdio():
    # Discovery is local, even before sign-in. Never run the login supervisor here.
    node = ROOT / 'runtime' / 'node'
    if not node.is_file():
        node = shutil.which('node')
    if not node:
        raise SystemExit('Missing Node runtime for local MCP discovery.')
    os.execve(node, [str(node), str(ROOT/'stdio.mts'), sys.executable],
              {'PATH':'/usr/bin:/bin', 'LANG':'C.UTF-8'})


def relay_request():
    # One private connection per call. An idle Codex process holds no worker slot.
    line = sys.stdin.buffer.readline(262145)
    if not line.endswith(b'\n') or len(line) > 262144:
        raise ValueError
    verify_directory()
    info = ADDRESS.lstat()
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise PermissionError
    with socket.socket(socket.AF_UNIX) as channel:
        channel.settimeout(165)
        channel.connect(str(ADDRESS))
        _, uid, _ = struct.unpack('3i', channel.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        if uid != os.getuid():
            raise PermissionError
        channel.sendall(line)
        with channel.makefile('rb') as data:
            reply = data.readline(262145)
        if not reply.endswith(b'\n') or len(reply) > 262144:
            raise EOFError
        sys.stdout.buffer.write(reply)


HIDDEN_PROMPTS = {
    'code-app': 'Authenticator app (TOTP) - current 6-digit code',
    'code-email': 'Email - 6-digit code sent to the submitted address',
    'code-sms': 'SMS - 6-digit code sent to your registered phone',
    'choose-email': 'Type app for TOTP or email to send an email code (input hidden)',
    'choose-sms': 'Type app for TOTP or sms to send a text code (input hidden)',
    'password': 'Notesnook password',
}


def prompt_answer(kind, windows=False):
    if windows:
        print('ask '+kind,flush=True)
        answer=base64.b64decode(sys.stdin.buffer.readline(32768).strip(),validate=True).decode('utf8')
        if not answer:
            raise SystemExit('Cancelled.')
    if kind == 'email':
        address = (answer if windows else input('Notesnook email (visible, Enter submits, blank cancels): ')).strip().lower()
        if not address:
            raise SystemExit('Cancelled before sending email.')
        if (not address.isprintable() or any(c.isspace() for c in address)
                or address.count('@') != 1 or not all(address.split('@'))):
            raise SystemExit('Invalid email. Nothing sent.')
        return address
    if windows:
        return answer
    # getpass must never fall back to visible input.
    with warnings.catch_warnings():
        warnings.simplefilter('error', getpass.GetPassWarning)
        while True:
            value=getpass.getpass(HIDDEN_PROMPTS[kind]+': ')
            if not kind.startswith('code-') or not value or re.fullmatch('[0-9]{6}',value):
                return value
            print('Enter exactly six digits. Nothing was submitted.',file=sys.stderr)


def diagnostic_label(msg, previous):
    # Treat the child as untrusted. Never print its raw message.
    stages = {'email':'email preparation', 'token':'authentication request',
              'challenge':'MFA challenge', 'delivery':'code delivery',
              'profile':'profile request', 'device':'device registration',
              'password':'local password processing', 'listener':'local listener',
              'policy':'request allowlist','storage':'Windows DPAPI session storage'}
    reasons = {'local':'local step', 'blocked':'request blocked locally',
               'waiting':'no response received', 'returned':'successful HTTP response, processing incomplete',
               'dns':'name lookup failed', 'tls':'TLS verification or connection failed',
               'connecttimeout':'connection timed out',
               'headertimeout':'timed out waiting for response headers',
               'deadline':'request deadline reached or request aborted',
               'timeout':'network timeout, phase unknown', 'transport':'connection failed or redirect blocked',
               'limited':'HTTP 429, stop and wait before any further attempt',
               'upstream':'server error (5xx)', 'http':'unexpected HTTP status',
               'rejected':'request rejected (400/401/403)',
               'scope':'unexpected authentication step', 'method':'missing or unsupported MFA method',
               'expired':'MFA challenge expired', 'attempts':'three MFA codes rejected, stop and check the account'}
    parts = msg.split()
    if len(parts)==3 and parts[:2]==['diag','storage']:
        storage = {
            'directory':'private WSL directory check',
            'existing':'session file already exists or is unsafe',
            'preflight':'Windows protection round trip before login',
            'access':'missing sync scope or access token',
            'refresh':'missing offline access or refresh token',
            'lifetime':'invalid token lifetime',
            'binding':'account, salt or key layout mismatch',
            'keys':'Core could not verify the encryption keys',
            'size':'session record size check',
            'seal':'Windows protection of the session',
            'write':'private WSL session file write',
            'read':'missing or unsafe WSL session file',
            'unlock':'Windows unlock or session format check',
        }
        if parts[2] in storage:
            return f'Windows session storage ({storage[parts[2]]})'
    if len(parts) != 3 or parts[0] != 'diag' or parts[1] not in stages or parts[2] not in reasons:
        return previous
    return f'{stages[parts[1]]} ({reasons[parts[2]]})'


def supervise(node, listener, mode):
    warnings.simplefilter('error', getpass.GetPassWarning)
    control, child = socket.socketpair()
    with control, child:
        extra = [os.dup(0),os.dup(1)] if mode!='once' else []
        process = subprocess.Popen(
            # On this WSL network, the default 250 ms cuts off working IPv4
            # attempts before fallback to unreachable IPv6. Keep dual stack.
            [node, '--network-family-autoselection-attempt-timeout=1500',
             str(ROOT/'worker.mts'), '--private-worker', str(child.fileno()), str(listener.fileno()),mode,*map(str,extra)],
            pass_fds=(child.fileno(), listener.fileno(),*extra), start_new_session=True, cwd=ROOT,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            env={'PATH':'/usr/bin:/bin', 'NODE_ENV':'production','LANG':'C.UTF-8'})
        for fd in extra:
            os.close(fd)
        child.close()
        listener.close()
        stage='loading dependencies'
        submitted_email=False
        try:
            with control.makefile('rb') as signals:
                while True:
                    msg = signals.readline(64).decode('ascii').strip()
                    if msg == 'login':
                        stage = 'authentication'
                    elif msg.startswith('diag '):
                        stage = diagnostic_label(msg, stage)
                    elif msg == 'remembered':
                        print('Windows-protected session retained. Stopping ends local access only.',file=sys.stderr,flush=True)
                    elif msg in ('mfa-retry 2','mfa-retry 3'):
                        print(f'Code rejected. Enter a valid code (attempt {msg[-1]} of 3).',file=sys.stderr,flush=True)
                    elif mode!='resume' and (msg == 'email' or msg in HIDDEN_PROMPTS):
                        stage = {'email':'email submission', 'password':'password entry'}.get(msg, 'MFA entry')
                        answer = prompt_answer(msg,mode=='remember')
                        control.sendall(json.dumps(answer).encode('ascii')+b'\n')
                        if msg=='email':
                            submitted_email=True
                        del answer
                    elif msg == 'ready':
                        print('Ready for local MCP clients. Stop with Ctrl+C. Session limit 30 minutes.',file=sys.stderr,flush=True)
                        stage='session'
                        if mode!='once':
                            # The launcher owns the input pipe. A closed launcher must
                            # stop local access even when Ctrl+C doesn't cross WSL.
                            watch=select.poll()
                            watch.register(0,select.POLLHUP|select.POLLERR)
                            while process.poll() is None:
                                if watch.poll(300):
                                    return
                        if process.wait() == 0:
                            return
                        break
                    else:
                        break
            if stage.startswith('Windows session storage ('):
                raise SystemExit(f'Failed during {stage}. No automatic sign-in retry.')
            raise SystemExit(f'Failed during {stage}. Check dependency versions or account/session status. '
                             'A partial sign-in may leave device or session metadata.')
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            if process.returncode == 20:
                print('Logout request succeeded. A device record may remain.', file=sys.stderr)
            elif mode=='resume' and process.returncode != 0:
                print('Could not resume. Check the saved session and Notesnook sessions before signing in again.',file=sys.stderr)
            elif process.returncode != 0 and submitted_email:
                print('Logout unconfirmed. Check Notesnook sessions.', file=sys.stderr)


def login(mode):
    if mode=='once' and (not sys.stdin.isatty() or not sys.stdout.isatty()):
        raise PermissionError
    if mode in ('remember','resume') and (sys.stdin.isatty() or sys.stdout.isatty()):
        raise SystemExit('Use the Windows session launcher.')
    node = str(ROOT/'runtime/node') if (ROOT/'runtime/node').is_file() else shutil.which('node')
    if mode!='forget':
        if not node or not (ROOT/'vendor/notesnook/packages/core/dist/cjs/index.js').is_file():
            raise SystemExit('Missing Linux Node or reviewed Core build. See README.md.')
        print('Live Notesnook session. This can send an MFA code and register a new device.\n'
              'Any process running under this Linux user may request synced note text during this session.',file=sys.stderr,flush=True)
        if mode=='remember':
            print('Saving the returned session and derived master key for unattended unlock by this Windows user.',file=sys.stderr,flush=True)
    try:
        DIRECTORY.mkdir(mode=0o700,exist_ok=True)
        verify_directory()
    except OSError:
        raise SystemExit('Local startup failed. Cannot verify the private session directory.')
    with socket.socket(socket.AF_UNIX) as listener:
        try:
            listener.bind(str(ADDRESS))
        except OSError as exc:
            if exc.errno == errno.EADDRINUSE:
                raise SystemExit('Local startup stopped. Session address already in use. Check for another open helper.')
            raise SystemExit('Local startup failed. Cannot bind the private session address.')
        try:
            if mode=='forget':
                (ROOT/'.notesnook-session.dpapi').unlink(missing_ok=True)
                print('Local session file removed. Revoke the session and device separately in Notesnook.',file=sys.stderr)
                return
            # The worker starts listening only after authentication succeeds.
            supervise(node,listener,mode)
        finally:
            ADDRESS.unlink(missing_ok=True)


if __name__ == '__main__':
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    try:
        if os.getuid()==0:
            raise SystemExit('Use an unprivileged WSL user.')
        if sys.argv[1:]==['--stdio']:
            stdio()
        elif sys.argv[1:]==['--request']:
            relay_request()
        elif sys.argv[1:]==['--live-login']:
            login('once')
        elif len(sys.argv)==3 and sys.argv[1]=='--windows-session' and sys.argv[2] in ('remember','resume','forget'):
            login(sys.argv[2])
        else:
            raise SystemExit('Choose --stdio, --live-login or use the Windows session launcher.')
    except KeyboardInterrupt:
        pass
    except (OSError, EOFError, UnicodeError, getpass.GetPassWarning):
        raise SystemExit('Local session unavailable. Check the terminal, socket ownership and running helper.')
