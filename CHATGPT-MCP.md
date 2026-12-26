# Run Notesnook MCP locally

Choose one setup. Login can register a device, and a search can refresh your entire synced account.

**Want help?** These instructions were AI-written. Give an AI agent this file and the repo, with this prompt.

> Set up option 1 or 2 for my machine. Preserve existing MCP entries and per-call approvals. Let me enter secrets privately. Verify tool discovery without reading notes.

## 1. Docker

Start the container with the [desktop command](README.md#1-docker) or set `NN_IMAGE` to your GHCR image and run `docker compose -f selfhost/docker/desktop.yml up -d`. Desktop requires host networking. Only direct loopback clients qualify. No API key or TLS setup is needed. Keep this mode off shared systems and reverse proxies.

1. Open [Session control](http://127.0.0.1:8787/) and sign in. Leave it open for prompts or select **Allow always** for both tools across restarts. This covers all local programs. **Revoke approval** restores prompts. Docker has no session timer. Sign in again after a restart.
2. In **Settings → MCP servers**, add `notesnook_live` using Streamable HTTP at `http://127.0.0.1:8787/mcp`. Allow only `search_notes` and `read_note`, prompt for each call and allow a 180-second timeout.
3. For stdio clients such as Claude Desktop's local MCP configuration, use the following instead. Docker must be available to the desktop app. The fixed command opens a relay to the existing session. Do not grant an agent general Docker access.

```json
{
  "mcpServers": {
    "notesnook_live": {
      "command": "docker",
      "args": ["exec", "-i", "notesnook-mcp", "/app/runtime/node", "/app/selfhost/stdio.mts"]
    }
  }
}
```

Choose **End session** to request logout. If you need a remote connection or host networking is unavailable, use [hosted HTTPS with a reader key](selfhost/README.md).

## 2. Without Docker

After the [Linux build](BUILD.md), run this from the project root in a private Linux or WSL terminal with Node 26.15.1 on `PATH`. Skip it if the worker already says **Ready**.

```sh
python3 -I -B -S ./wsl.py --live-login
```

Leave the terminal open. Configure **`notesnook_live`** once, using the same Linux user. This server searches your live synced account. The separate `notesnook_exports` demo only searches selected files.

- **Linux** — adapt [codex.example.toml](codex.example.toml) with the absolute script path.
- **Windows** — add the following to `%USERPROFILE%\.codex\config.toml`. Substitute your WSL distribution, user and path.

```toml
[mcp_servers.notesnook_live]
command = 'C:\Windows\System32\wsl.exe'
args = ["-d", "AlmaLinux-10", "-u", "YOUR_LINUX_USER", "--cd", "/home/YOUR_LINUX_USER/notesnook-wsl-live", "--exec", "/usr/bin/python3", "-I", "-B", "-S", "/home/YOUR_LINUX_USER/notesnook-wsl-live/wsl.py", "--stdio"]
enabled_tools = ["search_notes", "read_note"]
default_tools_approval_mode = "prompt"
tool_timeout_sec = 180
```

Only use `--stdio` for MCP. Other processes under the same Linux user can request data. Press **Ctrl+C** to stop the worker.

### Optional Windows session storage

Run one command at a time in PowerShell from this repository. Replace `youruser` and `AlmaLinux-10` if needed. The installed client must be in `/home/<user>/notesnook-wsl-live` with its private `runtime/node`. Stop the previous login helper first.

Use Backspace to delete one character, Esc or Ctrl+U to clear the field, and Ctrl+C to cancel. Only the email is visible. Short or long MFA codes stay local. If Notesnook explicitly rejects a code, enter a fresh one at the next prompt. The client allows up to three submissions per challenge and stops on lockout, rate limit, expiry or network failure.

```powershell
# First sign-in. Enter your email, MFA if challenged and password in this terminal.
.\notesnook-session.ps1 -Mode Remember -LinuxUser youruser -Distribution AlmaLinux-10

# Later, after stopping the previous helper. No prompts while the session is valid.
.\notesnook-session.ps1 -Mode Resume -LinuxUser youruser -Distribution AlmaLinux-10

# Stop the helper first. This deletes only the local saved session.
.\notesnook-session.ps1 -Mode Forget -LinuxUser youruser -Distribution AlmaLinux-10
```

Remember saves the connector's access and refresh tokens, derived master key, user ID and salt in `.notesnook-session.dpapi` beside `wsl.py` with mode 0600. For older accounts where Core uses the master key directly, it also records the key revision if available. Resume rejects a change in key layout or a different saved revision. [Windows DPAPI CurrentUser](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.dataprotectionscope) protects the file. Programs running as your Windows user with access to this file can unlock it. The file contains no password, MFA seed, browser cookies or notes.

Resume checks the remote profile and keys and registers a **new sync device** so the empty in-memory reader gets a full snapshot. It saves token rotations. No scheduled task or background service is installed. Ctrl+C or the 30-minute timeout ends local serving but retains the remembered session. **To revoke**, stop the helper, run Forget, then revoke the session and device records in Notesnook. If the token expires or your keys change, revoke and enroll again.

## Verify either setup

In a fresh local Codex chat, type `/mcp`. Confirm only `search_notes` and `read_note` appear for your server and require approval. The local relay can list tools before login. Wait for **Ready** before requesting data. If a chat only sees the demo, restart the MCP server and open a fresh chat. For a live test, use this prompt.

> Use only notesnook_live to search for my Priorities note. If unavailable, stop and report the error. Do not use exports or a browser.
