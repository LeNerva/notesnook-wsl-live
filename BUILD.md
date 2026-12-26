# Build a private Linux release

The builder supports Linux on ARM64 (`aarch64`) and x86-64 (`x86_64`). Use glibc, a native filesystem and an ordinary user. Run on the target CPU architecture. A Windows installation and WSL are optional. The ARM64 path was exercised in AlmaLinux 10 under WSL. The x86-64 path remains untested.

## Tools and inputs

Use an isolated build environment with Git, Bash, Python 3.11+, an isolated NVM installation of Node **26.15.1** and its bundled npm 11.21.3. Do not load shell profiles, credentials or npm settings. Verify the architecture and version before installing packages. Retain the corresponding official [Node release archive and checksum](https://nodejs.org/en/blog/release/v26.15.1) for packaging. The release builder verifies its SHA-256 before extracting the Node executable.

| Linux CPU | Official Node archive |
| --- | --- |
| aarch64 | `node-v26.15.1-linux-arm64.tar.xz` |
| x86_64 | `node-v26.15.1-linux-x64.tar.xz` |

## TypeScript

The runtime modules use `.mts` with erasable types. Node runs them directly. The offline build runs strict type checking with the compiler from the reviewed upstream lockfile. There is no separate package install for this connector. To repeat the check after materializing dependencies, run `node vendor/notesnook/node_modules/typescript/bin/tsc -p tsconfig.json` in isolation.

For a runtime upgrade, update [the Node version](.node-version), both archive checksums, the npm check in `prepare.sh`, and the multi-platform image digest in the [Dockerfile](selfhost/docker/Dockerfile). Rebuild from a clean checkout and verify native module loading on both architectures.

## Build stages

Work from a clean private checkout. The first command fetches the pinned official source. Compare the inventory with the reference before allowing package downloads. Keep the same directory between stages.

```bash
umask 077
node --version
npm --version
uname -m
bash selfhost/linux-build/prepare.sh source-only
cmp reference/inventory.json vendor/inventory.json
```

After reviewing sources, allow only the locked registry downloads. The package stage disables npm lifecycle scripts.

```bash
bash selfhost/linux-build/prepare.sh packages-only
```

Disable networking externally before the build and synthetic tests. The npm offline flag alone does not provide network isolation. Run with the same pinned runtime and no account or SSH material.

```bash
bash selfhost/linux-build/prepare.sh build-only
node --test synthetic.test.mjs mfa.test.mjs
```

## Package and verify

Set `NODE_ARCHIVE` to the absolute path of the local official tar.xz. Output must be outside the checkout. The builder refuses to overwrite an existing archive. Record the printed digest independently. The [checksum file](selfhost/linux-build/node.sha256) pins both supported architectures.

```bash
out="$HOME/nn-releases/notesnook-linux-$(uname -m).tar.gz"
mkdir -p -m 700 "$HOME/nn-releases"
python3 -IBS selfhost/bundle.py --build-root "$PWD" --node-archive "$NODE_ARCHIVE" "$out"
read -r -p 'Trusted SHA-256: ' digest
bash selfhost/verify-offline.sh "$out" "$digest"
```

The verifier needs user, network and mount namespaces, tmpfs, OpenSSL and a merged /usr layout. It checks the extracted service against this checkout, isolates it from external networking and tests with temporary synthetic credentials. Never disable host security settings to make the verifier run. Use an isolated compatible builder if namespaces are unavailable.

Use [Docker Compose](selfhost/docker/README.md) to build locally. For a published image, skip these build steps and [deploy from GHCR via Ansible](selfhost/README.md). The service runs independently of the builder. No automatic login or deployment occurs during packaging.

## Resolved SignalR decision

[Core's v3.4.15 manifest][manifest] permits ^8.0.0. [Its lock][lock] specifies exactly **@microsoft/signalr 8.0.7** from https://registry.npmjs.org/@microsoft/signalr/-/signalr-8.0.7.tgz with integrity

```text
sha512-PHcdMv8v5hJlBkRHAuKG5trGViQEkPYee36LnJQx4xHOQ5LL4X0nEWIxOp5cCtZ7tu+30quz5V3k0b1YNuc6lw==
```

The [8.0.0-named patch][patch] changes only the isNode predicate in four generated bundles. It adds the same Electron renderer exclusion in each. In standalone Node on Linux, process.type is undefined and the extra predicate is true. This build leaves 8.0.7 unmodified. No downgrade, patch rename or lockfile edit. The worker checks standalone Node, the pinned manifest and local module resolution. Never reuse this choice for an Electron build.

The [pinned build input list](selfhost/linux-build/git-blobs.json) records Git blob IDs from the release tree, including the **excluded** SignalR patch. The [input checker](selfhost/linux-build/inputs.py) verifies those files, the exact locked versions of the other patch targets and the installed workspace links. A Git object ID identifies committed contents. npm tarball integrity is a separate SHA-512 check.


## What is executed in the build gate

- [Root prepare][root] would install hooks and bootstrap unrelated code. The recipe bypasses it and [bootstrap's native rebuilds][bootstrap]. It uses ignored lifecycle scripts, legacy peer resolution and explicit local links. The npm roots are the repository, sodium, crypto, logger, intl and core. The development lock can include SQLite packages. This recipe neither rebuilds SQLite nor needs it at runtime.
- Use only the local patch-package executable with one approved patch directory per package. Apply [libsodium-sumo 0.7.15][sumo], [Lingui CLI 5.1.2][lingui] and [html-to-text 9.0.5][html]. No wholesale postinstall. Stop on patch errors or warnings. Never run the stock Core postinstall afterwards.
- Build sodium, crypto and logger with the root tsdown executable and explicitly selected root configuration. Copy sodium types. Build intl using its generators, local Lingui, local Vite and locale copy. No npx or registry fallback. The upstream [crypto][crypto] and [sodium][sodium] workspace packages are distinct from Core. The Node binding requires sodium-native 4.2.0. Only an already shipped compatible Linux native binary is in scope, no native rebuild or remote fallback.
- Run the [Core prebuild][prebuild] with its sibling [language generator][lang]. Compile only the CommonJS runtime with upstream tsc flags. [Upstream build.mjs][build] resolves compiler exit codes without turning nonzero values into build failures. Invoking the compiler directly propagates failures. The script checks expected CJS artifacts and rechecks the lock inputs. It does not import the connector or execute those artifacts.


The [build script](selfhost/linux-build/prepare.sh) uses a temporary TypeScript resolution override for bundling. It checks the generated crypto output hash before changing its sodium import to the Node CommonJS entry. The packager checks the resulting hashes and the architecture-specific sodium prebuild. An unexpected result stops the build.

[manifest]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/package.json#L56-L82
[lock]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/package-lock.json#L665-L677
[patch]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/patches/%40microsoft%2Bsignalr%2B8.0.0.patch#L1-L52
[root]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/package.json#L1-L84
[bootstrap]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/scripts/bootstrap.mjs#L135-L161
[sumo]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/sodium/patches/libsodium-sumo%2B0.7.15.patch
[lingui]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/intl/patches/%40lingui%2Bcli%2B5.1.2.patch
[html]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/patches/html-to-text%2B9.0.5.patch
[crypto]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/crypto/package.json
[sodium]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/sodium/package.json
[prebuild]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/scripts/prebuild.mjs
[lang]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/editor/scripts/langen.mjs
[build]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/scripts/build.mjs#L39-L99
