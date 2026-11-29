# Envision Code

**Envision Code is an unofficial Envision Construction maintenance fork of [T3 Code](https://github.com/pingdotgg/t3code). It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.**

This fork maintains changes for Envision's coding-agent workflows while keeping upstream improvements reviewable. The upstream application provides desktop, web, and mobile interfaces for agents including Claude Code, Codex, OpenCode, and Pi.

## Source and installed applications

This repository contains source changes. Updating or merging it does not update an installed application. Builds, installation, and acceptance in the actual client are separate steps.

No Envision-branded binary release is provided by this README. The source still includes upstream application names and assets; distributing an Envision build requires the remaining branding work and validation described by the [trademark policy](./TRADEMARK.md).

For the official upstream application, use [T3 Code's downloads](https://t3.codes/download), [upstream releases](https://github.com/pingdotgg/t3code/releases), or its [installation guide](./docs/user/install.md). Those distributions are maintained by upstream, not by this fork. To work on this fork, follow the [development runbook](./docs/operations/00_development.md#first-checkout).

## Upstream updates

Once activated, [Review upstream updates](./.github/workflows/upstream-sync.yml) checks `pingdotgg/t3code`'s `main` daily at 06:23 UTC and on manual dispatch from this fork's `main`. With no incoming commits it makes no changes. Otherwise it advances `sync/upstream` by fast-forward only and opens or updates one PR into `main`, linking the exact upstream commit. An upstream rewrite or conflicting branch history stops the update for maintainer review.

The workflow does not merge or deploy. Review each PR and its checks, then merge with a **merge commit** to retain upstream ancestry. Keep `sync/upstream` as an upstream-only branch; resolve conflicts on a separate integration branch. Squashing or rebasing upstream updates loses the ancestry used to recognize already-integrated commits.

Activation requires the workflow and helper on this fork's default `main` branch, GitHub Actions enabled for this workflow, and repository/organization policy allowing its `contents: write` and `pull-requests: write` permissions. Enable [Allow GitHub Actions to create and approve pull requests](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository); this workflow never approves PRs. Retain the `sync/upstream` branch after merges and allow its non-force updates. No personal token or copied upstream secrets are needed.

Fork schedules can be [disabled by GitHub](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows). After activation, verify a manual run and the resulting PR. [Workflow-created PR checks may require maintainer approval](https://docs.github.com/en/actions/concepts/security/github_token); a source sync does not establish a passing build or an installed-runtime result.

## Documentation and contributions

- [Documentation index](./docs/README.md)
- [Provider setup](./docs/user/install.md#providers)
- [Remote access](./docs/user/remote-access.md)
- [Permissions](./docs/user/permission-modes.md)
- [Architecture](./docs/internals/01_architecture.md)
- [Fork issues](https://github.com/Envision-Construction/envision-code/issues)
- [Upstream contribution guidelines](./CONTRIBUTING.md) and [upstream repository](https://github.com/pingdotgg/t3code)

Upstream documentation may describe upstream distributions and services. Keep fork changes focused and tested, and distinguish fork-specific reports from upstream bugs.

## License and attribution

Derived from the T3 Code source, copyright © 2026 T3 Tools Inc. The source remains available under the [MIT License](./LICENSE), with its original copyright and permission notice preserved. T3 names, logos, and other branding are governed separately by [TRADEMARK.md](./TRADEMARK.md).
