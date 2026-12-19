# Development lint checks

Use Node 24, as in CI, and install the locked dependencies with `npm ci`.

```sh
npm run lint:package
npm run lint:anti-slop
npm run test:anti-slop
```

The anti-slop gate enables all 18 generic anti-slop rules and the native
`oxc/no-accumulating-spread` rule as errors. It supplements the existing ESLint and
Prettier configuration. Dependencies are development-only and do not enter the published
Sports Lib package. The [vendored plugin provenance](../tools/oxlint/anti-slop/UPSTREAM.md)
records the exact recoverable source snapshot and third-party license.

## Existing source debt

All branches and local runs use the same fixed Git revision in
[`tools/oxlint/adoption-revision`](../tools/oxlint/adoption-revision). CI fetches complete
history. The runner never substitutes an event-specific previous commit or moving remote
branch. A missing, invalid or divergent adoption revision fails the gate.

New JavaScript and TypeScript files receive a full check. Existing files are checked for
findings overlapping edited lines since adoption, including all intervening commits,
staged and unstaged edits. Renames retain their history. Spacing checks also inspect the
statement after an edited/deleted range. Syntax and runner errors fail the check.
Tracked source cannot be hidden by local Git excludes. Non-ignored untracked source and
hidden owned source are included. Generated outputs,
sample files, installed agent assets and the vendored rule implementation are excluded.

The pre-commit hook runs `npm run lint:anti-slop -- --staged`. This compares the
staged Git snapshot with the fixed adoption revision, using staged paths, source
bytes and line ranges. Earlier commits since adoption are included. Unstaged
edits and untracked files are outside this check. An unreadable or unresolved
index fails the check. The command leaves the working tree and index intact and
can also be run manually after staging changes.

To see all findings, including the legacy backlog:

```sh
npm run lint:anti-slop:all
```

This command returns a nonzero exit status while existing violations remain. The adoption
gate does not claim that existing files are clean. Do not advance the adoption revision,
disable rules, broaden ignores or add blanket safety comments to make a change pass.
After the separate cleanup reaches zero, replace the adoption gate with the full check.

Keep whitespace-only fixes separate from semantic changes. Review type assertions,
runtime checks and test doubles on their merits; preserve public APIs, serialized data,
parser results and assertions. Run affected tests after edits, and the complete test,
build and package checks when changing the runner or packaging.
