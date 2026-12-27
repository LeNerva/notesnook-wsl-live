# Notesnook MCP reader

Search and read synced Notesnook notes with `search_notes` and `read_note`. One Docker image includes Node.js 26 LTS, the TypeScript connector, [pinned Notesnook Core](SOURCES.md) and native encryption libraries. Notesnook still hosts your account. This project is an independent client.

## Local or self-hosted?

| | [Desktop](#run-locally) | [Self-hosted](#deploy-to-a-server) |
|---|---|---|
| Who connects | Local MCP clients on one trusted computer | Clients that can reach your HTTPS server |
| MCP | `http://127.0.0.1:8787/mcp` or Docker stdio | `https://your-host:8443/mcp` |
| Access | No API key. Direct loopback only | Reader key required, including for LAN and loopback clients |
| Login | HTML page with interactive MFA | Owner key, then HTML login or Infisical credentials and interactive MFA |

Both Docker modes ask before each search or read by default. **Allow always** remembers permission for both tools across restarts. It applies to every local program on desktop or every client with the hosted reader key. Choose **Revoke approval** to restore prompts. MCP clients may also ask separately.

Docker has no signed-in time limit. **End session** requests logout and keeps your approval. Restarting the container or losing the Notesnook session requires a fresh sign-in. Login can register a new sync device and a search can fetch the full synced account into memory.

**ChatGPT web** needs a [reachable HTTPS endpoint or Secure MCP Tunnel](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) and [OAuth 2.1](https://developers.openai.com/plugins/build/auth) for authenticated access. This image does not yet implement OAuth. A URL containing an API key does not replace it.

## Run locally

These setup instructions were AI-written. You can give an AI agent the [MCP setup guide](CHATGPT-MCP.md). Enter credentials yourself.

### 1. Docker

After the first GHCR publication, replace `OWNER/REPOSITORY` with the lowercase GitHub path. Use native Linux or [Docker Desktop with host networking](https://docs.docker.com/engine/network/drivers/host/). The container binds only to IPv4 loopback. Do not publish ports or proxy this mode.

```sh
docker run --rm -d --name notesnook-mcp --network host --read-only --cap-drop ALL --security-opt no-new-privileges=true --ulimit core=0 -e NN_MODE=desktop -e NN_APPROVAL_DIR=/var/lib/nn-keys -v notesnook-approvals:/var/lib/nn-keys ghcr.io/OWNER/REPOSITORY:latest
```

Open [Session control](http://127.0.0.1:8787/), select **Start sign-in** and follow the prompts. Add the [Codex HTTP configuration](CHATGPT-MCP.md#connect-codex-over-http) to your MCP settings. Select **End session** to request logout and stop the container.

The private Docker volume stores only a digest for the approved account. Reuse the same volume after upgrades. Omit both `NN_APPROVAL_DIR` and the volume to require an approval each time. Docker keeps Notesnook tokens, decryption keys and synced notes in memory.

**Use only on a trusted single-user computer.** Local programs can access the controls, approve tools and request note text. A container with host networking can reach host services. If host networking is unavailable or the connection appears nonlocal, use [keyed HTTPS](selfhost/README.md) or the Docker-free setup.

### 2. Without Docker

Use the existing [Linux or Windows/WSL instructions](CHATGPT-MCP.md#2-without-docker). After the [Linux build](BUILD.md), start the interactive helper from the project root.

```sh
python3 -I -B -S ./wsl.py --live-login
```

Keep the terminal open at **Ready**. Configure the MCP client to start only the `--stdio` relay. Choose `notesnook_live` for live synced notes. The separate `notesnook_exports` demo searches files. Windows users can [remember a session with DPAPI](CHATGPT-MCP.md#optional-windows-session-storage) for password-free restarts.

## Deploy to a server

Use [Ansible with Infisical](selfhost/README.md) for managed owner and reader keys, or [Compose with HTML key creation](selfhost/README.md#create-a-reader-key-in-the-browser) for a personal deployment. Supply trusted TLS credentials and keep owner controls private.

## Build and publish

[Build locally](BUILD.md) or use [GitHub Actions](.github/workflows/ghcr.yml). Pull requests run checks on native Linux AMD64 and ARM64. On `master` or a release tag, the publish job uploads the tested images to `ghcr.io/<owner>/<repository>` and creates a multi-platform index. The repo must allow Actions and package writes. The normal build uses `GITHUB_TOKEN` and needs no Notesnook account or updater secrets. Review the package visibility and [distribution notes](selfhost/README.md#1-choose-the-ghcr-image) before sharing.

Local verification covered an ARM64 build, isolated container tests and Compose validation. Native AMD64, GitHub-hosted execution, remote deployment and live hosted login remain integration checks.

## Automatic Core updates

The [opt-in updater](automation/README.md) checks stable Notesnook releases hourly. It normally waits 24 hours, expedites verified CVE fixes and holds versions with matching advisories. DeepSeek Flash Latest reviews the changelog through OpenRouter. Both architecture builds must pass before the bot can merge. Deployment remains separate.

## Follow-ups to implement

- [ ] Add OAuth 2.1 for ChatGPT web and verify tool discovery, per-call approval and revocation with a disposable account.
- [ ] Add opt-in automatic sign-in for self-hosted deployments using a TOTP secret stored in Infisical to generate MFA codes. Keep interactive MFA and per-call approval as defaults.
- [ ] Verify the first [GHCR workflow](.github/workflows/ghcr.yml) run from a clean checkout on both native runners. Pull the resulting AMD64 and ARM64 images on separate hosts and check the multi-architecture index.
- [ ] Exercise container credential mounts, HTTPS, logout and restart under rootless Docker and SELinux.
- [ ] Run the [Ansible container playbook](selfhost/deploy.yml) on a staging AlmaLinux host. Test a second unchanged run, key rotation, certificate renewal, rollback and uninstall.
- [ ] Test the owner page in a real browser with a disposable account. Cover TOTP, challenge expiry, denial, disconnects, session revocation and interrupted logout.
- [ ] Verify a desktop client can discover the hosted endpoint, approve a synthetic search and read, and reject all other operations. Verify Inbox and locked-note exclusions with synthetic fixtures.
- [ ] Add signed release checksums, a dependency notice and source distribution audit, and a documented update process for Notesnook Core and Node.

## License

Original project code and documentation use [GPL-3.0-or-later](LICENSE), matching the [Notesnook Core manifest](https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/package.json). Only Streetwriters (Private) Limited, the publisher of Notesnook, receives the [additional permission to reuse covered contributions without credit](ADDITIONAL-PERMISSION.md). Third-party materials retain their own terms.

## How it works

1. For the Docker-free setup, start a helper from an interactive Linux terminal. Python displays the email and hides MFA and password input. A private inherited socket passes the answers to the Node worker. MCP has no login method. Neither command-line arguments nor the Codex config contain login material.
2. The worker uses the official Core Database object for its user, token and device managers. It substitutes an in-memory key/value store, uses official NNCrypto and does not initialize Core's full database. Login creates a **new sync device**. The worker checks for a matching account and an available master key before accepting local requests.
3. On each valid search or read, a new SignalR connection requests only `RequestFetchV4`. The first request can download the entire synced account. Further fetches use that helper device's pending changes. A private in-memory map receives only note and content records. It keeps no SQLite files or index on disk. Results are released only after the server confirms completion. A partial fetch invalidates the session's mirror. There is no offline stale-data fallback.
4. The reader joins metadata and content by ID, converts TipTap HTML to text through Core, then performs case-insensitive substring search. Archived notes are included. Search returns 20 titles and revision-bound IDs per page. Read returns up to 4,000 Unicode code points. Pass nextOffset as offset on the same tool. If an ID becomes stale, repeat the search. The asOf time is local fetch completion time, not a server freshness guarantee.

### What read-only means

| Operation | Behavior |
|---|---|
| Create, edit, delete, move, publish, tag or upload notes | No MCP tool or outbound operation for these actions. No full sync or push. |
| Inbox | No tool, posting, local import or Inbox decryption. The reader rejects nonempty or malformed Inbox deliveries. This interrupts the fetch and invalidates the session mirror. Earlier device metadata changes may already have occurred. See [delivery analysis](DELIVERY.md). |
| Sign-in and device state | Core requests normal sync, offline and identity scopes, may send email/SMS MFA and registers a device. The server can record a session, refresh tokens, update last access, mark deliveries acknowledged and update device sync state. These are real server-side changes. |
| Shutdown | Docker runs until stopped or signed out. The separate terminal helper still stops on Ctrl+C or after 30 minutes. Ordinary logout attempts token revocation. Remembered Windows sessions retain the token. Review and revoke sessions and device records in Notesnook. Repeated starts may accumulate devices. |

No server-enforced read-only scope was established. The worker limits Core HTTP operations, rejects redirects on that path, blocks normal send/upload paths and uses only the fetch RPC in its own SignalR code. These controls depend on trusted dependencies. They are not an OS firewall. Do not use with real data if even device/account metadata changes are unacceptable.


## Limits and privacy

- This is account-wide **within synced, supported notes**. It cannot see another device's unsynced edits or local-only notes. Locked notes, trash, conflicts, expired notes, old TinyMCE content, missing/mismatched content and attachments are excluded. Legacy migrations, key transitions and recovery are unsupported. No vault unlocking. Unsupported records can be omitted. Newer envelopes or decryption failures stop refresh.
- Each successful call reflects one completed fetch, not continuous push. Pagination may shift if notes change. A full initial fetch, decryption or repeated linear searches can consume significant RAM and exceed the suggested client timeout. A failure mid-fetch requires a fresh helper session.
- Ordinary local login keeps credentials in memory. Optional Windows Remember mode persists protected tokens and the derived master key. Runtime copies and OS swap cannot be guaranteed erased. The desktop app's lock does not lock this independent process.
- For stdio the only listener is an AF_UNIX socket in a private mode-0700 directory in /tmp. Idle clients can discover tools without occupying a connection. The worker serializes calls from up to eight connected relays. **Any process running as this Linux user, including a shell agent, can request notes while the helper is active.** Built-in Codex approvals do not control other processes. A stale socket after a crash prevents startup. Verify the old process has ended and the socket is yours before removing only the stale socket.
- Every call fetches updates. Search reuses up to eight million UTF-16 code units of converted lowercase text in memory. Record changes invalidate the affected entries and incomplete refreshes clear the mirror. The first account sync and network round trips still take time.
- Treat all text as untrusted. Titles, search terms and returned text may enter model context and logs. The helper suppresses third-party stdout/stderr and reports generic failures. No attachment or link resolution is requested.
