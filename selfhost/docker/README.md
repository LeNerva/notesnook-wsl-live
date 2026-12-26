# Container deployment

For a published image, choose [keyless desktop](../../CHATGPT-MCP.md#1-docker), [hosted Compose with browser-generated reader key](../README.md#create-a-reader-key-in-the-browser) or [Ansible with Infisical](../README.md#3-configure-infisical-on-the-controller). These use the same Linux image. Never publish or proxy the keyless desktop port.

## Build your own image

The recommended [Ansible deployment](../README.md) pulls the prebuilt GHCR image. The following optional local build uses the same native archive. Use one deployment per listening address and port.

1. Prepare and verify the Linux archive on a matching ARM64 or x86-64 builder using the [build guide](../../BUILD.md). Use Docker Engine with Compose v2 or newer on Linux. Select a trusted, digest-pinned glibc Linux base image of the same architecture with a shell, GNU coreutils, tar, gzip, CA certificates and the shared libraries required by the bundled Node binary. Use a clean base without custom entrypoints, preload flags or embedded secrets. No base or registry is selected automatically.
2. From this directory, copy the verified archive to `release.tar.gz` without overwriting other files. The build context permits only the archive and Dockerfile. Set the trusted archive SHA-256 independently. Build steps use no network. Base image resolution can contact a registry, so pre-stage the approved base for offline builds.
3. Prepare a dedicated directory outside the checkout with regular files named `cert` (full chain), `tls` (private key), `owner` and `reader`. The two keys each contain exactly 64 random lowercase hex characters without a newline. Set `NN_VAULT=yes` only if also provisioning `email` and `password` through a trusted secrets manager or Ansible Vault. Never supply an MFA seed. The service user inside the container needs read-only access. For standard rootful Docker use a dedicated host group mapped to GID 10001, directory mode 0750 and root-owned files mode 0440. Adjust for user namespace mapping and SELinux as applicable. Never mount the Docker socket or a whole home directory.
4. Set these non-secret parameters in a private shell. Replace all example values. The default published address is loopback. For other clients use a private VPN address and a Docker-aware allowlist. Do not publish to all interfaces.

```sh
export NN_BASE='registry.example/linux-base@sha256:REPLACE_WITH_TRUSTED_DIGEST'
export NN_SHA256='REPLACE_WITH_TRUSTED_RELEASE_SHA256'
export NN_HOSTNAME='notes.internal.example'
export NN_CREDENTIALS_DIR='/etc/nn-mcp-container'
export NN_PRIVATE_IP='127.0.0.1'
export NN_VAULT='no'
docker compose -f compose.yml config --quiet
docker compose -f compose.yml build
docker compose -f compose.yml up -d --no-build --pull never
curl -sS -o /dev/null -w '%{http_code}\n' -X POST "https://$NN_HOSTNAME:8443/mcp"
```

Expect HTTP 401 when no key is provided. Ensure DNS and TLS match. Connect using [the owner page and MCP instructions](../README.md#5-connect-from-chatgpt-desktop-or-another-mcp-client). End the session from the page and verify revocation before running `docker compose -f compose.yml down`. Keep prior private images for rollback. Do not publish combined upstream artifacts without a license review.

The ARM64 image passed network-isolated tests and the named-volume permission check. Host networking, remote TLS and production host permissions must be checked on the target. [Docker Compose reference](https://docs.docker.com/reference/compose-file/services/)
