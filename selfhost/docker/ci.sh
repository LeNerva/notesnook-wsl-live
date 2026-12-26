#!/usr/bin/env bash
# Run on a disposable native GitHub-hosted runner. No registry credentials here.
set -euo pipefail
umask 077
case "$(uname -m):${NODE_ARCH}:${IMAGE_ARCH}" in
  x86_64:x64:amd64|aarch64:arm64:arm64) ;;
  *) echo 'Architecture mismatch' >&2; exit 1 ;;
esac
tmp=$(mktemp -d)
version=$(<.node-version)
[[ "$version" =~ ^26\.[0-9]+\.[0-9]+$ ]]
node_archive="$tmp/node-v$version-linux-$NODE_ARCH.tar.xz"
sum=$(awk -v file="${node_archive##*/}" '$2==file {print $1}' selfhost/linux-build/node.sha256)
[[ "$sum" =~ ^[a-f0-9]{64}$ ]]
curl --fail --silent --show-error --proto '=https' --output "$node_archive" \
  "https://nodejs.org/dist/v$version/${node_archive##*/}"
printf '%s  %s\n' "$sum" "$node_archive" | sha256sum -c -
mkdir "$tmp/node" "$tmp/home"
tar -xJf "$node_archive" --strip-components=1 -C "$tmp/node"
clean=(/usr/bin/env -i "PATH=$tmp/node/bin:/usr/bin:/bin" "HOME=$tmp/home" LANG=C.UTF-8)
"${clean[@]}" node --version
"${clean[@]}" npm --version
"${clean[@]}" bash selfhost/linux-build/prepare.sh source-only
cmp reference/inventory.json vendor/inventory.json
"${clean[@]}" bash selfhost/linux-build/prepare.sh packages-only

# Only the namespace setup needs privilege. Drop it before executing project code.
offline=(sudo /usr/bin/unshare --net -- /usr/bin/setpriv --reuid="$(id -u)" --regid="$(id -g)" --clear-groups --no-new-privs)
"${offline[@]}" "${clean[@]}" bash selfhost/linux-build/prepare.sh build-only
if [[ ${1:-} == --measure-core ]]; then
  # Only the isolated, read-only updater job calls this mode. Normal pull request
  # and release builds always check the proposed digest and run the full suite.
  file=vendor/notesnook/packages/core/dist/cjs/index.js
  test -s "$file" && test ! -L "$file" || exit 1
  echo "digest=$(sha256sum "$file" | cut -c1-64)" >> "${GITHUB_OUTPUT:?}"
  exit 0
fi
"${offline[@]}" "${clean[@]}" node --test synthetic.test.mjs mfa.test.mjs
"${offline[@]}" "${clean[@]}" node automation/core-smoke.mjs
ctx=selfhost/docker
"${offline[@]}" "${clean[@]}" python3 -IBS selfhost/bundle.py --build-root "$PWD" \
  --node-archive "$node_archive" "$tmp/release.tar.gz"
test ! -e "$ctx/release.tar.gz"
cp "$tmp/release.tar.gz" "$ctx/release.tar.gz"
sha=$(sha256sum "$ctx/release.tar.gz" | cut -c1-64)
base=$(sed -n 's/^ARG NN_BASE=//p' "$ctx/Dockerfile")
[[ "$base" == "node:$version-bookworm-slim@sha256:"* ]]
[[ "${base##*:}" =~ ^[0-9a-f]{64}$ ]]
docker pull "$base"
image="nn-mcp:tested-$IMAGE_ARCH"
docker build --network none --build-arg "NN_BASE=$base" --build-arg "NN_SHA256=$sha" \
  --label "org.opencontainers.image.source=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" \
  --label "org.opencontainers.image.revision=$GITHUB_SHA" \
  --label 'org.opencontainers.image.licenses=GPL-3.0-or-later' \
  -t "$image" "$ctx"
# Run the exact image with loopback only. Certificate files never enter the image.
mkdir "$tmp/fixtures"
openssl req -x509 -nodes -newkey ec -pkeyopt ec_paramgen_curve:P-256 -days 1 \
  -subj '/CN=localhost' -addext 'subjectAltName=IP:127.0.0.1' \
  -keyout "$tmp/fixtures/key.pem" -out "$tmp/fixtures/cert.pem"
chmod 0444 "$tmp/fixtures/"*.pem
docker run --rm --network none --read-only --tmpfs /tmp:rw,noexec,nosuid,mode=1777 \
  --cap-drop ALL --security-opt no-new-privileges:true \
  -v "$tmp/fixtures/key.pem:/fixtures/key.pem:ro" -v "$tmp/fixtures/cert.pem:/fixtures/cert.pem:ro" \
  -v "$PWD/selfhost/offline.test.mjs:/app/selfhost/offline.test.mjs:ro" \
  --entrypoint /bin/sh "$image" -ec 'cp /fixtures/*.pem /tmp/; exec /app/runtime/node --test selfhost/offline.test.mjs'
echo "Verified $IMAGE_ARCH release $sha against $base" >> "$GITHUB_STEP_SUMMARY"
