# Private Notesnook MCP for one owner

This is an optional, separately deployed HTTPS service. The [Windows desktop connection](../CHATGPT-MCP.md) continues to work independently. This project self-hosts the connector. It still authenticates and syncs against the upstream Notesnook service.

| Purpose | Address in the example | Authentication |
|---|---|---|
| Owner control page | `https://notes.internal.example:8443/` | Enter the **owner key** locally to unlock the controls |
| Login, MFA, approvals, logout | `POST /owner` | Same-origin page plus owner key |
| Streamable HTTP MCP | `https://notes.internal.example:8443/mcp` | **Reader key** via `Authorization: Bearer <reader-key>` or `X-API-Key: <reader-key>` |

Hosted mode is the default. Every client needs a reader key, even on localhost, private subnets or behind a proxy. Choose one header. The owner key authorizes login, key management, approvals and logout only. Keep it separate from your MCP client. For a keyless single-user setup, see [desktop mode](../CHATGPT-MCP.md#1-docker).

## Create a reader key in the browser

Use [hosted.yml](docker/hosted.yml) for a standalone installation. The [Ansible example](#3-configure-infisical-on-the-controller) supplies both keys from Infisical instead.

1. Prepare the TLS files as described [below](#2-prepare-a-private-docker-host) and a file named `owner` containing exactly 64 random lowercase hexadecimal characters. Generate and save this value privately, for example with `openssl rand -hex 32` followed by removal of the trailing newline. Make all three files readable by container UID 10001. Do not put a `reader` file in this directory when using browser-managed keys.
2. Replace the example host, private listener and image digest. Keep the owner controls private on your VPN or trusted network.

```sh
export NN_IMAGE='ghcr.io/owner/repository@sha256:REPLACE_WITH_INDEX_DIGEST'
export NN_HOSTNAME='notes.internal.example'
export NN_PRIVATE_IP='127.0.0.1'
export NN_CREDENTIALS_DIR='/etc/nn-mcp-container'
docker compose -f selfhost/docker/hosted.yml up -d
```

3. Open `https://notes.internal.example:8443/` with the matching TLS hostname and unlock it using the owner key. Select **Create API key**. Save the reader key now. It appears once. The server stores its SHA-256 digest in a private named volume. Missing keys leave MCP locked. Never share this volume across replicas.
4. Configure your MCP client with the reader key and sign in on the owner page. **Replace key** and **Revoke key** invalidate the old credential, cancel pending approvals and clear **Allow always**. Restarting retains the reader digest but requires another Notesnook login. Removing the volume destroys both saved digests.

### Remembering approvals

By default each search and read waits up to 45 seconds for approval. **Allow always** on the ready page or a pending request allows **both tools for all clients using the reader key**. Close the tab if you like. The connector has no signed-in time limit. Notesnook can still expire or revoke the session.

**Revoke approval** restores per-call prompts, even from the signed-out page. It suppresses any result still being fetched. It cannot recall delivered results or undo sync metadata changes. **End session** requests logout and leaves the approval in place for your next login. Client-side prompts remain independent.

The named volume holds one approval digest bound to the account ID, origin, owner key and reader key. A different account or key requires a new approval. Revoke before switching accounts, rolling back keys or restoring a backup. Never share the volume across instances. Ansible and the static-key Compose example use `NN_APPROVAL_DIR=/var/lib/nn-keys`. Managed keys use `NN_KEY_DIR` for both digests. With neither directory configured, only per-call approval is available. The approval file contains no login credentials, tokens, decryption keys or note data.

### URL-only clients

Use headers when possible. If a client can only supply a URL, explicitly set `NN_QUERY_KEY=yes` before starting hosted Compose. Create or replace the reader key to see the full `https://your-host:8443/mcp?apikey=READER_KEY` value once. Paste directly into the client. Do not open it in a browser. The listener accepts one credential per POST. Owner URLs, duplicate keys and mixed header/query credentials are rejected.

This optional static-key format can expose a secret through client settings, history, access logs or diagnostic reports. Disable URL logging or redact the query at each proxy before enabling it. Rotate keys if exposed. [OWASP recommends headers](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html#sensitive-information-in-http-requests). OAuth access tokens must never go in query strings. This option does not add OAuth or ChatGPT web support.

## 1. Choose the GHCR image

[GitHub Actions](../.github/workflows/ghcr.yml) builds on native AMD64 and ARM64 runners. Pull requests build and test without publishing. Pushes to `master` publish `ghcr.io/<owner>/<repository>:latest` and `:sha-<full-commit>`. Version tags beginning with `v` publish the version and commit tags. A manual dispatch on `master` can also publish. Only the publish job has package write permission. It combines both tested images into one index using the workflow's built-in `GITHUB_TOKEN`. No registry password is needed in the repo. See [GitHub's container publishing guide](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images).

Use the lowercase owner and repository name. Check the run summary for the index digest. Pin `nn_image` to `ghcr.io/<owner>/<repository>@sha256:<digest>` for reproducible rollout and rollback. A `:latest` deployment updates when you rerun the playbook. Publishing does not trigger deployment. Before sharing images, review [license obligations](../ADDITIONAL-PERMISSION.md) and provide corresponding sources and notices for included dependencies.

## 2. Prepare a private Docker host

Use a native Linux x86-64 or ARM64 host with rootful Docker Engine already configured, Ansible's Docker dependencies and the `community.docker` collection on the controller. This follows the existing AlmaLinux `personal_hosts` pattern. Use the existing Docker setup once. The playbook handles only this container and its dedicated credentials. It does not install Docker, prune images, change Caddy or open firewall ports.

- Use a private IPv4 address or loopback. Allow only trusted clients to port 8443, including through Docker's port publishing rules. Configure private DNS, TLS trust on the target and client, and outbound DNS and HTTPS/WSS for `auth.streetwriters.co` and `api.notesnook.com`.
- Reserve container name `notesnook_mcp` and directory `/etc/nn-mcp-container`. Before deployment put two dedicated regular files there, `cert` (hostname-valid full chain) and `tls` (matching private key). Use owner root, group 10001 and mode 0440. Reserve that group for this container. Ensure the DNS name resolves to the bound address on the target for the health check.
- The playbook mounts only this directory as `/run/nn-mcp:ro,Z`. SELinux may relabel it for exclusive use. Never point the mount at a shared certificate or Caddy directory. For rootless Docker or remapped users, adapt IDs and test permissions first.

## 3. Configure Infisical on the controller

Run these commands from `selfhost/` in your Ansible environment. The [Infisical collection](https://infisical.com/docs/integrations/platforms/ansible) needs its Python SDK in the interpreter shown by `ansible-playbook --version`. If you installed Ansible with `uv tool`, include `infisicalsdk` in that tool environment instead of using system pip.

```bash
ansible-galaxy collection install -r requirements.yml
python -m pip install infisicalsdk
umask 077
mkdir -p -m 700 "$HOME/.config/nn-mcp"
cp -n inventory.example.yml "$HOME/.config/nn-mcp/inventory.yml"
```

Edit the [inventory](inventory.example.yml) to set the host, private address, TLS hostname, image and `nn_infisical` values. Use your trusted Infisical HTTPS origin, project ID, environment slug and a dedicated folder such as `/notesnook-mcp`. Grant a Universal Auth machine identity read access only to that folder. The controller reads the entire folder once per target, including during `--check`. A missing or invalid required secret stops deployment. No Ansible Vault file or password is needed.

| Infisical secret | When required |
|---|---|
| `NN_OWNER_KEY`, `NN_READER_KEY` | Always. Generate each separately with `openssl rand -hex 32`. Store exactly 64 lowercase hex characters per key. |
| `NN_EMAIL`, `NN_PASSWORD` | Only for `nn_use_saved_login: true`. The default is manual sign-in. MFA stays interactive. |
| `DOCKER_GHCR_PASS` | When you set `docker_ghcr_user` in inventory for [private image pulls](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry). Omit the username for public or pre-authenticated pulls. Docker can persist the registry login on the host. |

Keep TOTP seeds and recovery codes out of this folder. Ansible writes the selected keys and optional login pair to root-owned files with mode `0440` on the Docker host. The container reads them through the read-only mount. Protect host storage and backups. Switching back to manual login removes the saved email and password files. The Infisical machine credentials stay on the controller.

## 4. Pull and deploy

Inject `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID` and `INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET` into the controller environment through your existing secret manager or CI. For an interactive Bash session, use the prompts below. Skip the two `read` commands if both variables are already exported.

```bash
cfg="$HOME/.config/nn-mcp"
ansible-playbook -i "$cfg/inventory.yml" deploy.yml --syntax-check
(
  set +x
  read -rsp 'Infisical client ID: ' INFISICAL_UNIVERSAL_AUTH_CLIENT_ID; echo
  read -rsp 'Infisical client secret: ' INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET; echo
  export INFISICAL_UNIVERSAL_AUTH_CLIENT_ID INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET
  ansible-playbook -i "$cfg/inventory.yml" deploy.yml --limit notes --ask-become-pass
)
```

**Migrating from Ansible Vault?** Copy the existing values into Infisical under the names above to preserve client access. Add `nn_infisical` to inventory, rename `nn_use_vault_login` to `nn_use_saved_login` and drop the Vault flags. Remove any automatically loaded encrypted variables from this deployment's inventory if you want to run without a Vault password. When `nn_infisical` is absent, existing [Ansible variables](vault.example.yml) and the old login flag still work. A failed Infisical read never falls back to those values.

The play checks the two keys and TLS files, pulls the GHCR image, starts the non-root container, and expects HTTPS 401 without a reader key. It never signs in automatically. The Docker host needs no project checkout, npm, Node or build archive. Reapply with `-e nn_restart=true` after renewing certificates. End any live session before redeployment. For a local image build instead, see [Docker Compose](docker/README.md).

## 5. Connect from ChatGPT desktop or another MCP client

Use [desktop.example.toml](desktop.example.toml) as a separate optional `notesnook_hosted` entry. Replace the example hostname. Supply `NOTESNOOK_MCP_READER_KEY` securely in the client process environment before starting the app. A desktop app started independently of your shell may not inherit a shell variable. Do not put a literal key in TOML. For clients that accept custom headers, set **X-API-Key** to the reader key in the client's secret input. Select one authentication method.

In ChatGPT desktop's local Codex experience open **Settings → MCP servers**, restart the configured server if prompted, and check `/mcp` in a fresh local chat. Avoid duplicate configurations. Use tool discovery first. The stateless JSON endpoint supports MCP initialization, notifications (202), ping, tool listing and calls. GET returns 405. No streaming or shared session cookie is required. Confirm exactly `search_notes` and `read_note` are available. Discovery works while signed out.

1. Open the owner page in a private browser. Check the hostname and TLS certificate before entering any secrets. Unlock with the owner key. Start sign-in intentionally. A login may send an MFA code and register a device. The login challenge expires in five minutes.
2. If offered, select an enrolled authenticator app or the allowed email/SMS method. Enter the current code yourself. Keep the page open for prompts. The owner key is held by the page in memory. Do not save browser form data. Closing the tab does not end the session.
3. For the first authorized test, use a disposable account containing a synthetic note. Ask the client to search only for its unique title. Review the tool name and untrusted arguments on the owner page. Select **Allow once** or **Deny**. Repeat for reading that specific result. Only one call can run at a time. A client timeout can occur even after approval. See [remembering approvals](#remembering-approvals) for ongoing use.
4. Select **End session** and verify logout in Notesnook. Logout requests a best-effort token revocation and recycles the service. A successful logout request can leave device records. Check sessions and revoke the device if necessary. The UI cannot guarantee remote logout.

## Limits and revocation

- This is a single-owner service. All reader key holders share one account. An API key is not per-user OAuth. It has no user-level scopes. The allowlist is local. The underlying Notesnook session is not read-only at the server. A refresh may download broad synced data into memory and affect sync or device metadata. Unlocked archived notes may match. There is no separate Inbox permission or Inbox tool. Never treat a narrow query as account isolation.
- The service rejects missing, conflicting, malformed and wrong keys. It throttles failed authentication by source IP. Keep it on a private network. One shared IP can experience a temporary lockout. Browser rendering, live authentication, remote client compatibility and an actual Ansible deployment still require validation in the chosen environment.
- To stop access, revoke any saved approval, end the session, then run `sudo docker stop notesnook_mcp` on the target. Disable the hosted client entry. Verify Notesnook session and device revocation. Rotate the keys in Infisical, rerun the playbook and update the client. Revoking the machine identity prevents future reads but leaves deployed files in place. Roll back by setting the previous known-good image digest. On retirement remove only the dedicated container, state volume and credentials. Coordinate any shared GHCR logout with the other deployments. Existing chats may retain returned content.

## References

[OpenAI desktop MCP configuration](https://learn.chatgpt.com/docs/extend/mcp) · [MCP HTTP transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) · [Infisical for Ansible](https://infisical.com/docs/integrations/platforms/ansible) · [Docker container module](https://docs.ansible.com/projects/ansible/latest/collections/community/docker/docker_container_module.html)
