#!/usr/bin/env bash
# Linux only. Refuse to run the verifier without namespace isolation.
set -euo pipefail
umask 077
test "$(id -u)" != 0
[[ $(uname -s) = Linux && $(uname -m) =~ ^(aarch64|x86_64)$ ]]
archive=$(realpath -e "${1:?Pass the private tar.gz and its trusted SHA-256}")
digest=${2:?Supply the trusted SHA-256}
[[ "$digest" =~ ^[0-9a-f]{64}$ ]]
test "$(sha256sum "$archive" | cut -d' ' -f1)" = "$digest"
script_dir=$(cd "$(dirname "$0")" && pwd -P)
test -f "$script_dir/offline.test.mjs"
test_script=$(cat <<'OFFLINE_TEST'
set -euo pipefail
node --network-family-autoselection-attempt-timeout=1500 selfhost/server.mts --check-build
node --input-type=module <<'JS'
import {createRequire} from 'node:module';
const req=createRequire('/home/vendor/notesnook/package.json');
const yaml=req('yaml');
import fs from 'node:fs';
for(const file of ['deploy.yml','infisical.yml','requirements.yml','inventory.example.yml','vault.example.yml','compose.yml','desktop.yml','hosted.yml','ghcr.yml','core-update.yml']){
 const data=yaml.parse(fs.readFileSync('/tools/'+file,'utf8'));
 if(file==='infisical.yml'){
   const read=data.find(task=>task['infisical.vault.read_secrets']);
   if(read?.delegate_to!=='localhost'||read.become!==false||read.no_log!==true||
      read.diff!==false||read.vars?.ansible_connection!=='local'){
     throw Error('Infisical reads must stay private on the controller');
   }
 }
 if(file==='core-update.yml'){
   if(data.permissions.contents!=='read'||data.jobs.merge.needs.join(',')!=='plan,propose'){
     throw Error('Unexpected updater permissions or dependencies');
   }
   for(const [name,job] of Object.entries(data.jobs)){
     fs.writeFileSync('/tmp/update-'+name+'.sh',job.steps.map(s=>s.run||'').join('\n'));
   }
 }
 if(file==='ghcr.yml'){
   const {image,publish}=data.jobs;
   if(data.permissions.packages || image.permissions?.packages ||
      publish.permissions.packages!=='write' || publish.needs!=='image' ||
      image.strategy.matrix.include.map(x=>x.arch).sort().join(',')!=='amd64,arm64'){
     throw Error('Unexpected GitHub publication policy');
   }
   for(const [name,job] of Object.entries(data.jobs)){
     fs.writeFileSync('/tmp/ghcr-'+name+'.sh',job.steps.map(s=>s.run||'').join('\n'));
   }
 }
 console.log('YAML parse OK',file);
}
JS
for script in /tmp/ghcr-*.sh /tmp/update-*.sh; do bash -n "$script"; done
node /tools/core-smoke.mjs
cp /tools/synthetic.test.mjs /tools/mfa.test.mjs .
node --test synthetic.test.mjs mfa.test.mjs
openssl req -x509 -nodes -newkey ec -pkeyopt ec_paramgen_curve:P-256 -days 1 -subj '/CN=localhost' -addext 'subjectAltName=IP:127.0.0.1' -keyout /tmp/key.pem -out /tmp/cert.pem
cp /tools/offline.test.mjs selfhost/
node --test selfhost/offline.test.mjs

OFFLINE_TEST
)
set -- "$test_script" installed "$archive" "$script_dir" "$digest"
set -euo pipefail
umask 077
d=$(mktemp -d /tmp/nn-synthetic.XXXXXXXX)
mkdir "$d/root"
trap 'cd /tmp; rmdir "$d/root" "$d"' EXIT
cd "$d"
mode=offline
net=(--net)
unshare --user --map-current-user --keep-caps --mount --ipc --uts --pid --fork --kill-child "${net[@]}" /bin/bash -eu -s -- "$mode" "$@" <<'NS'
set -o pipefail
d=$PWD
r=$d/root
mount --make-rprivate /
mount -t tmpfs tmpfs "$r" -o mode=755,nosuid,nodev
cd "$r"
mkdir -p usr/{bin,sbin,lib/locale,lib/systemd,lib64,libexec,share} proc dev etc/pki/tls/certs etc/ssl/certs tmp home work tools
ln -s usr/bin bin
ln -s usr/lib lib
ln -s usr/lib64 lib64
ln -s usr/sbin sbin
bindro() {
 mount --bind "$1" "$2"
 mount -o remount,bind,ro,nosuid,nodev "$2"
}
for f in usr/{bin,sbin,lib/locale,lib/systemd,libexec,share}; do
 if [[ -d /$f ]]; then bindro "/$f" "$f"; fi
done
case "$(uname -m)" in
 aarch64) loader=ld-linux-aarch64.so.1; multi=aarch64-linux-gnu; ldpath=usr/lib ;;
 x86_64) loader=ld-linux-x86-64.so.2; multi=x86_64-linux-gnu; ldpath=usr/lib64 ;;
esac
if [[ -d "/usr/lib/$multi" ]]; then
 mkdir -p "usr/lib/$multi"
 bindro "/usr/lib/$multi" "usr/lib/$multi"
 cp -L "/$ldpath/$loader" "$ldpath/$loader"
else
 bindro /usr/lib64 usr/lib64
 if [[ "$ldpath" == usr/lib ]]; then cp -L "/lib/$loader" usr/lib/; fi
fi
for f in /usr/lib/python3.*; do
 if [[ -d "$f" ]]; then mkdir -p ".${f}"; bindro "$f" ".${f}"; fi
done
for f in dev/{null,zero,random,urandom}; do touch "$f"; mount --bind "/$f" "$f"; done
mount -t proc proc proc -o nosuid,nodev,noexec,ro
ln -s /proc/self/fd dev/fd
printf 'builder:x:%s:%s:Builder:/home:/bin/bash\n' "$(id -u)" "$(id -g)" > etc/passwd
printf 'builder:x:%s:\n' "$(id -g)" > etc/group
mount -t tmpfs tmpfs tmp -o mode=700,nosuid,nodev
mount -t tmpfs tmpfs home -o mode=700,nosuid,nodev
test "$(wc -l < /proc/net/dev)" -eq 3
python3 -IBS - <<'PY'
import socket,fcntl,struct
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
fcntl.ioctl(s.fileno(),0x8914,struct.pack('16sh22x',b'lo',1))
PY
for f in "$5"/*; do
 case "${f##*/}" in *.mjs|*.mts|*.html|*.yml) touch "tools/${f##*/}"; bindro "$f" "tools/${f##*/}";; esac
done
for f in "$5/../.github/workflows/ghcr.yml" "$5/../.github/workflows/core-update.yml" "$5/../automation/core-smoke.mjs" "$5/docker/"{compose,desktop,hosted}.yml "$5/../synthetic.test.mjs" "$5/../mfa.test.mjs"; do
 dest="tools/${f##*/}"
 touch "$dest"
 bindro "$f" "$dest"
done
touch tools/release.tar.gz
bindro "$4" tools/release.tar.gz
mount -o remount,ro,nosuid,nodev "$r"
ulimit -c 0
exec /usr/sbin/chroot . /usr/bin/setpriv --no-new-privs --bounding-set=-all --inh-caps=-all --ambient-caps=-all /usr/bin/env -i PATH=/usr/bin:/bin HOME=/home LC_ALL=C.UTF-8 TMPDIR=/tmp OPENSSL_CONF=/dev/null /bin/bash --noprofile --norc -ec '
set -euo pipefail
umask 077
cd /home
test "$EUID" != 0
grep -Eq "^CapBnd:[[:space:]]+0+$" /proc/self/status
test ! -e /mnt
test "$(wc -l < /proc/net/dev)" -eq 3
grep -q "lo:" /proc/net/dev
echo "isolated loopback only"
test "$(sha256sum /tools/release.tar.gz | cut -c1-64)" = "$6"
tar -xzf /tools/release.tar.gz
for f in server.mts gateway.mts access.mts stdio.mts owner.html; do cmp "selfhost/$f" "/tools/$f"; done
echo "archive source checks passed"
export PATH=/home/runtime:/usr/bin:/bin
exec /bin/bash --noprofile --norc -ec "$2" </dev/null
' bash "$@"
NS
