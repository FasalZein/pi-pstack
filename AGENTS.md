# AGENTS.md

Skills for the pi coding agent: upstream pstack and edxeth/formal-verification-suite (the base of `create-formal-verification-skill`, `statechart` and `lean-check`), imported by `scripts/sync.ts`, with this repository's parts as manifest `transform` edits and files under `local/`.

- Files under `vendor/` are pinned upstream copies, not rules for this repository: `vendor/formal-verification-suite/AGENTS.md` and its `.agents/skills/` (fv-upkeep) set nothing here, even in a session started inside that folder.
- `skills/` is generated from the pinned sources in `vendor/<source>/`. Edit under `local/` or `sync/manifest.json`, then run `bun scripts/sync.ts`. The rules are in `SYNCING.md`.
- This repository is public. Keep every private project name, user name and home path out of code, tests, fixtures and commit messages. Before a push, run gitleaks on the commits to push and search their added lines for such names.
- Run `bun run check` before handoff, and `e2e/statechart-page.sh <folder for screenshots>` too after a change to the chart page. Join the check and the land or push that follows it with `&&`, never `;`, and put no pipe after the check.
- After a change to lean-check (its entries in `sync/manifest.json`, or a bump of formal-verification-suite), run `e2e/lean-check.sh` too, with Lean `v4.36.0` first on `PATH`.
- When reading `local/skills/statechart/assets/chart.html`: single lines hold base64 fonts. Cut them (`cut -c1-200`), never print them whole.
- When testing the chart page: test the `chart.html` that the command writes from the shipped template, not a stand-in page.
- When changing `cleanSvg` or `mapSvg` in `chart.html`: the repository implicit-to-explicit holds the same routines in `skills/implicit-to-explicit/assets/viewer.html`. Change both. (The suite's copy under `vendor/formal-verification-suite/` is not shipped; do not edit it.)
- When changing how the page colours a drawing: the drawing tool writes colours and labels into the SVG, and they win over the page's theme. Look at one state of every class in the dark theme.
