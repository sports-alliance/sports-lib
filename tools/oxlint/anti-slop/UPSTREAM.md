# Anti-slop provenance

These plugin assets were copied verbatim from the bundled anti-slop installer in
[Quantified Self at `71d68976980d70434deb3d854f0d4fee32ce6f59`](https://github.com/jimmykane/quantified-self/tree/71d68976980d70434deb3d854f0d4fee32ce6f59/.agent/skills/install-anti-slop/assets/anti-slop).
The original project is [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop).
An independently verified upstream anti-slop commit is unavailable; the linked immutable
Quantified Self snapshot is the recoverable source of this installation.

- Source directory: `.agent/skills/install-anti-slop/assets/anti-slop/`.
- Source Git tree: `54b50f11bed7f52ca1948f8802f4df591644762f`.
- Installed directory: `tools/oxlint/anti-slop/`.
- Intentional source changes: none. This provenance file is the only added asset.
- Oxlint and `@oxlint/plugins` are pinned together at `1.98.0`.
- Only the generic plugin is enabled. Sports Lib does not directly depend on Effect.

Preserve `vendor/eslint-stylistic/LICENSE` and its `UPSTREAM.md` on updates. They describe
the separately licensed spacing implementation and its adaptations. Review asset updates
as executable tooling changes, update the recoverable source identity, and run
`npm run test:anti-slop`, `npm run lint:anti-slop` and `npm run lint:anti-slop:all`.
The last command intentionally reports existing source debt until cleanup is complete.
