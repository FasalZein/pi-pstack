# Syncing upstream pstack

Upstream is `https://github.com/cursor/plugins`, path `pstack/`, MIT, Copyright (c) 2026 Lauren Tan.
The pin is `upstream.commit` in `sync/manifest.json`. Current pin: `eb55343ae3a4756eb49fee9367d1e870992414b4`.

## Layout

- `vendor/pstack/` is an exact copy of upstream `pstack/` at the pin (all files, including `LICENSE`). Do not edit it by hand.
- `sync/manifest.json` has one entry for every file in `vendor/pstack/`:
  - `copy`: ship the file unchanged under `skills/`.
  - `transform`: ship the file after exact literal edits. Each edit has `find`, `replace`, and `count` (the exact number of occurrences upstream).
  - A `copy` or `transform` entry may set `to`: the shipped path under `skills/` when it differs from the upstream path (for example `agents/comment-sicko.md` ships as `skills/no-comments/references/comment-sicko.md`).
  - `omit`: do not ship. `reason` says why.
  - Every entry has `blob`: the git blob id of the upstream file at the pin (`git rev-parse <pin>:pstack/<path>`).
- `local/` holds files that this repository owns, with the vendor layout (`local/skills/<name>/...`). The import ships each one unchanged next to the upstream files. A local file can add a file but never replace an upstream one, not even one that the manifest omits; change an upstream file with a `transform`. A symlink under `local/` is an error: put the file itself there. Today: the live chart page of `statechart` (`scripts/backends/page.ts`, `scripts/pele.ts`, `assets/chart.html` with its `assets/DESIGN.md`), and the whole `lean-check` skill (`SKILL.md`, `references/layout.md`, the example project `references/example/`, `scripts/lean-check`, `scripts/lean-check.ts`, `scripts/core.ts`, `scripts/Inspect.lean`).
- `skills/` is generated. Do not edit it by hand. A shipped file is executable (mode 755) when its vendored file is executable, otherwise 644; `--check` reports a different mode as drift.

## Commands

- `bun scripts/sync.ts` regenerates `skills/` from `vendor/pstack/` and the manifest.
- `bun scripts/sync.ts --check` fails when `skills/` differs from a fresh import.
- `bun test` runs the importer tests and the shipped-skill checks (`test/`).
- `e2e/lean-check.sh` runs `lean-check check` on the shipped example (`skills/lean-check/references/example`) with the real Lean `v4.36.0` (on `PATH`) and the shipped statechart, breaks it fourteen ways (each must give exit 1 with its finding), and prints PASS. `bun run check` does not run it: run it after any change to `local/skills/lean-check/`.
- `e2e/statechart-page.sh <screenshot-dir>` runs the browser flows of the live chart page in agent-browser (rule sentence, full screen, paths, phases, a chart of more than 40 states, grouped parents, a malformed address, a hostile drawing) and prints PASS. `bun run check` does not run them: run it after any change to the page (`local/skills/statechart/assets/chart.html`) or to the page data (`scripts/backends/page.ts` and what feeds it).

## What fails the import

The importer stops before it writes anything when:

- a file in `vendor/pstack/` has no manifest entry, or a manifest entry has no file (inventory mismatch);
- a vendored file's blob id differs from the manifest `blob`;
- an edit `find` occurs a different number of times than its `count`;
- an edit `find` is the whole file (whole-file rewrites lost behavior in aaalexliu/pstack-pi `0a6f170`; use narrow anchors);
- a `copy` or `transform` entry ships outside `skills/` (its `to`, or its upstream path without `to`);
- two entries ship to the same path;
- a file under `local/` lies outside `local/skills/`, ships to the path of an upstream file (shipped or omitted), or is a symlink.

There is no fuzzy matching. Edits apply in order, each to the output of the previous edit.

`test/shipped.test.ts` also rejects Cursor primitives and model references in `skills/`: `subagent_type`, `readonly` (TypeScript `readonly name:` and `readonly T[]` are allowed), `.mdc`, `~/.cursor`, workspace `.cursor/` paths, Cursor model slugs, `provider/model` refs, and `model:` frontmatter. A shipped skill names no model: its text holds no model slug or `provider/model` ref. A skill may still pick among the child agent's `allowed-models` entries at run time (`arena`, `swarm` races, `interrogate`, `show-me-your-work`); the agent file owns that list.

## Bump review

1. Choose the new upstream commit `<new>`.
2. Run `scripts/vendor.sh <new> > /tmp/pstack-bump.txt`. It replaces `vendor/pstack/`. It fetches upstream into a temporary clone and deletes that clone on exit, so the upstream commits are not in this repository. The saved output is the review record. It has three parts, all limited to `pstack/`:
   - `git diff --name-status <pin>..<new> -- pstack`: one line per changed file.
   - `git diff --raw --no-abbrev <pin>..<new> -- pstack`: for each changed file, the old and new blob ids (fourth column is the new blob).
   - `git diff <pin>..<new> -- pstack`: the full upstream patch.
3. For every name-status line, decide the disposition:
   - `A` (added): add a manifest entry (`copy`, `transform`, or `omit` with a reason). Set `blob` to the new blob id from the raw section.
   - `D` (deleted): remove the entry.
   - `M` (modified): read that file's hunk in the full patch. Set `blob` to the new blob id from the raw section. For a `transform`, check every anchor still means the same thing and update `count` if needed. For a `copy`, check the new text still has no Cursor primitive.
   - `R` (renamed): treat as `D` plus `A`.
4. Set `upstream.commit` to `<new>`.
5. Run `bun scripts/sync.ts`, then `bun run check`. Commit `vendor/`, `sync/manifest.json`, and `skills/` together.

Do not refresh all blobs in bulk. A blob changes only after its file was reviewed.
