#!/usr/bin/env bash
# Build the pinned release in a private, non-root Linux checkout.
set -euo pipefail
umask 077
base=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
repo=$base/vendor/notesnook
pin=bc77ef420aa6622deb16564de8446be33851ce9f
[[ $EUID != 0 && $(uname -s) == Linux && $(uname -m) =~ ^(aarch64|x86_64)$ ]] || exit 2
export GIT_TERMINAL_PROMPT=0 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export npm_config_userconfig=/dev/null npm_config_globalconfig="$base/vendor/empty-global.npmrc"
[[ ! -e $npm_config_globalconfig && ! -L $npm_config_globalconfig ]] || exit 2
export npm_config_registry=https://registry.npmjs.org/ npm_config_cache="$base/vendor/npm-cache"
export npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false
inputs() { python3 -IBS "$base/selfhost/linux-build/inputs.py" "$@"; }
if [[ ${1:-} == source-only ]]; then
  [[ ! -e $repo ]] || exit 2
  mkdir -p "$base/vendor"
  git -c core.hooksPath=/dev/null clone --depth 1 --no-checkout --single-branch --branch v3.4.15 \
    https://github.com/streetwriters/notesnook.git "$repo"
  cd "$repo"
  [[ $(git rev-parse HEAD) == "$pin" ]] || exit 2
  # Omit the root .npmrc, app trees and unrelated workspaces from the worktree.
  git -c core.hooksPath=/dev/null restore --source=HEAD --staged --worktree -- \
    package.json package-lock.json tsconfig.json tsdown.config.ts scripts/build.mjs \
    packages/{sodium,crypto,logger,intl,core} packages/editor/scripts/langen.mjs
  inputs > "$base/vendor/inventory.json"
  echo 'Review inventory.json and build scripts before materialization.'
  exit 0
fi
[[ ${1:-} == packages-only || ${1:-} == build-only ]] || exit 2
cd "$repo"
[[ $(git rev-parse HEAD) == "$pin" && $(node --version) == "v$(<"$base/.node-version")" ]] || exit 2
[[ $(npm --version) == 11.21.3 ]] || exit 2
inputs | cmp - "$base/vendor/inventory.json"
git diff --exit-code --quiet HEAD -- package.json package-lock.json tsconfig.json tsdown.config.ts \
  scripts/build.mjs packages/{sodium,crypto,logger,intl,core} packages/editor/scripts/langen.mjs
if [[ $1 == packages-only ]]; then
  for part in . packages/{sodium,crypto,logger,intl,core}; do
    [[ ! -e $part/node_modules ]] || exit 2
    (cd "$part" && npm ci --legacy-peer-deps --ignore-scripts --install-links=false \
      --include=dev --include=optional --no-audit --no-fund)
  done
  inputs installed | cmp - "$base/vendor/inventory.json"
  exit 0
fi
# Run this phase ONLY with networking denied externally. No downloads or npx.
export npm_config_offline=true
inputs installed | cmp - "$base/vendor/inventory.json"
"$repo/node_modules/.bin/tsc" -p "$base/tsconfig.json"
for part in packages/{sodium,crypto,logger,intl,core}; do
  [[ ! -e $part/dist ]] || exit 2
done
export PATH="$repo/node_modules/.bin:$PATH"
apply_one() {
  local part=$1 file=$2
  (cd "packages/$part"
   mkdir .wsl-patches
   cp "patches/$file" .wsl-patches/
   "$repo/node_modules/.bin/patch-package" --patch-dir .wsl-patches --error-on-fail --error-on-warn)
}
# No blanket Core postinstall. The Electron-only SignalR patch is deliberately excluded.
apply_one sodium libsodium-sumo+0.7.15.patch
apply_one intl @lingui+cli+5.1.2.patch
apply_one core html-to-text+9.0.5.patch
for part in sodium crypto logger; do
  (cd "packages/$part"
   printf '%s\n' '{"extends":"./tsconfig.json","compilerOptions":{"moduleResolution":"bundler"}}' > tsconfig.wsl.json
   if [[ $part == sodium ]]; then
     tsdown --config ../../tsdown.config.ts --tsconfig tsconfig.wsl.json src/browser.ts src/node.ts
     node scripts/postbuild.mjs
   else
     tsdown --config ../../tsdown.config.ts --tsconfig tsconfig.wsl.json src/index.ts
   fi)
done
# The native addon exports CommonJS. Select the pinned Node require target
# instead of the ESM wrapper, whose static named imports fail at first use.
python3 -IBS - <<'FIX_NODE_LOADER'
from pathlib import Path
from hashlib import sha256
p = Path('packages/crypto/dist/index.js')
data = p.read_bytes()
old = b'new (await (import("@notesnook/sodium"))).Sodium()'
new = b'new (require("@notesnook/sodium").Sodium)()'
if sha256(data).hexdigest() != '494698c4df735815cf469953c0342dd54e3ea29bad16cb04340d7775d05d5c25' or data.count(old) != 1:
    raise SystemExit('Unreviewed crypto output. Stop and check the sodium loader.')
p.write_bytes(data.replace(old, new))
FIX_NODE_LOADER
(cd packages/intl
 node scripts/generate-strings.mjs
 node scripts/generate-locale-loaders.mjs
 ./node_modules/.bin/lingui extract --clean --overwrite
 ./node_modules/.bin/lingui compile --typescript
 ./node_modules/.bin/vite build
 node scripts/postbuild.mjs)
# Use the upstream CJS flags directly so compiler exit codes propagate.
(cd packages/core
 node scripts/prebuild.mjs
 "$repo/node_modules/.bin/tsc" --noCheck --declaration false --module commonjs \
   --moduleResolution node --outDir dist/cjs)
for artifact in sodium/dist/node.js crypto/dist/index.js logger/dist/index.js \
  intl/dist/index.js core/dist/cjs/index.js; do
  [[ -s packages/$artifact ]] || { echo "Missing $artifact" >&2; exit 1; }
done
inputs installed | cmp - "$base/vendor/inventory.json"
echo 'Build files present. No connector or tests launched.'
