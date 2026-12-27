# Agent Instructions

Read this file first for every task.

Shared library path (keep stable for other apps/agents): `.agent/`

Always-on rules:
- Never install or add the official Garmin FIT SDK as a project dependency, development dependency, optional dependency,
  or vendored project code. Its license prevents its use as a dependency in sports-lib, fit-parser, and Quantified Self.
  When needed for investigation, run it only as a standalone tool outside those repositories and their dependency trees.
- Use prefixed commit subjects: `feat:`, `fix:`, `chore:`, `refactor:`, `test:`, `docs:`.
- Pick the dominant intent; do not create unprefixed commit subjects.
- Every new agent-created Git commit must be signed. Use the existing configured signer (`git commit -S`), or an already authorized GitHub-native signed publication after running the applicable checks. Verify the signature, parent and reviewed tree, and verify GitHub reports the commit as Verified after an authorized push. If signing is unavailable, preserve the work and resolve the blocker privately. Never fall back to unsigned commits, use `--no-gpg-sign`, disable signing, alter signing credentials or rewrite history without separate owner authorization.
- Respect repo-specific guidance in `.agent/README.md` and any referenced workflows or skills under `.agent/`.
- Link issue-related PRs using ordinary references for partial or staged work. On a PR targeting the default branch `main`, use `Closes #123` for each fully completed linked issue whose acceptance checks passed and whose agreed delivery milestone is the merge. Leave issues awaiting publication, downstream validation, or other work open with an ordinary reference. Verify native closure after the authorized merge; direct issue-state changes require owner authorization.
- When mentioning a pull request number in a reply to the user, always include the pull request's title alongside the number.
- Before committing JavaScript, TypeScript or lint-tooling changes, run `npm run lint:anti-slop`.
  Fix new findings without weakening rules, assertions or public contracts. Keep formatting-only changes separate.
  Do not advance `tools/oxlint/adoption-revision` to hide findings. See [lint maintenance](docs/development-lint.md).
  For runner, plugin or CI changes, also run `npm run test:anti-slop`, the full tests, build and package checks.
- When adding, renaming, removing, or changing an exported metric or its persisted representation, use
  `.agent/skills/metric-extension/SKILL.md` and assess the Quantified Self MCP consumer contract in the same change.
- When creating or editing a GitHub release, derive the notes from the commits since the previous release tag and match
  the established consumer-facing style. Name the release `sports-lib X.Y.Z`; use `## Fixed`, `## Migration`, and
  `## Compatibility` for patch releases, or `## Highlights`, `## Migration`, and `## Compatibility` for feature
  releases. State whether consumers must reparse source files, regenerate derived summaries, or migrate persisted data,
  and describe public API and serialized-data compatibility. Omit internal-only implementation and CI details unless
  they materially affect consumers.
