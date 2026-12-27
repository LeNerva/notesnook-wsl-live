# Automatic Notesnook Core updates

The [updater](../.github/workflows/core-update.yml) is opt-in. It runs at minute 17 each hour and supports manual dispatch on `master`. It updates the connector repository. The separate [image workflow](../.github/workflows/ghcr.yml) publishes a fresh GHCR image after merge. It never runs the Ansible playbook.

## Enable in GitHub

1. Use a private GitHub App installed only on the target repository. Grant repository **Contents** and **Pull requests** read/write. Keep branch protections in place and do not give the app a bypass. Enable squash merging. Require the `image-amd64` and `image-arm64` checks and up-to-date branches on `master`. A mandatory human approval will pause automation.
2. In **Settings → Secrets and variables → Actions**, set the following values. Never commit them or paste them into chat.

| Kind | Name | Value |
| --- | --- | --- |
| Variable | `CORE_APP_CLIENT_ID` | App client ID |
| Secret | `CORE_APP_PRIVATE_KEY` | App private key in PEM format |
| Secret | `OPENROUTER_API_KEY` | Dedicated OpenRouter key with a spending limit |
| Variable | `CORE_UPDATES_ENABLED` | `true` when ready, `false` to disable future runs |

3. Review the [workflow](../.github/workflows/core-update.yml) before enabling. Use **Actions → Update Notesnook Core → Run workflow** on `master` for the first check. This is a real run and can merge a qualifying update. The app token lets PR checks and post-merge publishing run under [GitHub's event rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).

## Release policy

The repository builds Core from the official Notesnook monorepo. It checks the newest stable `vX.Y.Z` desktop tag in the [100 most recent releases](https://github.com/streetwriters/notesnook/releases), verifies the resolved commit and compares the Core directory's Git tree with the installed pin. A changed tree can qualify even if the package version stayed the same. Android-only tags, drafts, previews, unchanged trees and version downgrades do not qualify.

| Evidence | Decision |
| --- | --- |
| A reviewed, non-withdrawn GitHub npm advisory affects the candidate Core version | Hold regardless of age |
| A CVE affects installed Core, the candidate reaches the advisory's explicit first patched version, and the candidate has no matching advisory | Skip the normal wait |
| All other candidates | Wait at least 24 hours from GitHub publication |
| Lookup failure, unknown input format or incomplete advisory results | Stop without merging |

The [advisory lookup](https://docs.github.com/en/rest/security-advisories/global-advisories#list-global-security-advisories) queries `affects=@notesnook/core@<version>` twice, once for each version. It checks the proposed version again after CI. Mere CVE text in release notes cannot waive the wait. Coverage is limited to advisories indexed for this npm package. It misses unpublished issues, advisories filed only against the desktop app and transitive dependencies. A clean query does not certify safety. A hold prevents a new merge and does not revoke existing images.

## What can change

- The planner refreshes the upstream commit, package manifests, six lockfiles, Git blob hashes, dependency inventory and runtime version checks. Changes to reviewed build scripts, patch files, toolchain assumptions or unapproved package sources stop the process. A separate disposable runner measures the built Core SHA-256 with networking disabled for compilation.
- The [DeepSeek Flash Latest alias](https://openrouter.ai/~deepseek/deepseek-flash-latest) receives the upstream GitHub release body (the [changelog source used by Notesnook](https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/apps/web/src/utils/changelog.ts)), release metadata and a short list of adapter names. No private source files, account data or credentials are sent as prompt content. The response can request a compatible update, a bounded read-method rename, or manual review. Only the local allowlist in [core_update.py](core_update.py) can produce edits. Model-generated shell commands and free-form patches are never executed.
- The bot commits to `bot/notesnook-vX.Y.Z` and opens a PR. Both native architectures must build, match the proposed hashes and pass the synthetic tests, real Core API smoke check and container tests. A merge requires the same PR head and base, two successful image jobs, a passing workflow and a clean final advisory query. GitHub branch protections still apply.

## When automation stops

Check the failed step and resulting PR. A branch already present for the same release prevents duplicate attempts and charges. Review an interrupted branch before removing it or finishing the PR manually. For unsupported migrations, update the reviewed code and tests explicitly. Never suppress a hash mismatch to make a build pass. Disable the variable and cancel any active run to pause automation.

Run the policy tests from the repository root without credentials or network access.

```sh
python3 -IBS -m unittest discover -s automation -p 'test_*.py'
```
