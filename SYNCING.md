# Syncing upstream sources

`sync/manifest.json` names every pinned upstream under `sources`. Each source has `repo`, `path` (the vendored folder of that repository, `""` for the whole repository), `commit` (the pin) and `files`. The source name is its folder under `vendor/`.

- `pstack`: `https://github.com/cursor/plugins`, path `pstack/`, MIT, Copyright (c) 2026 Lauren Tan. Pin: `eb55343ae3a4756eb49fee9367d1e870992414b4`.
- `formal-verification-suite`: `https://github.com/edxeth/formal-verification-suite`, whole repository, MIT, Copyright (c) 2026 edxeth. Pin: `aceb8a2ab8d4d116ab89cf85032c6ebc35ebd2f6` (tag v0.1.0). Since the base switch (owner decision 2026-12-07, "theirs as base, our parts on top") it is the base of `create-formal-verification-skill`, `statechart` and `lean-check`: their files ship from it (`copy` or `transform`) and pstack's files at the same paths are `omit`. The rest of the suite is `omit`: its statechart tests and corpus (`skills/statechart/scripts/test/`), `skills/implicit-to-explicit/` (it ships from its own repository), `bin/`, `.agents/skills/fv-upkeep/`, `test/` and its repository files.

## Layout

- `vendor/<source>/` is an exact copy of that source's `path` at its pin (all files, including `LICENSE`). Do not edit it by hand. Every folder under `vendor/` must be a manifest source, and every source must have its folder.
- `sources.<source>.files` has one entry for every file in `vendor/<source>/`, keyed by its path in that folder:
  - `copy`: ship the file unchanged under `skills/`.
  - `transform`: ship the file after exact literal edits. Each edit has `find`, `replace`, and `count` (the exact number of occurrences upstream).
  - A `copy` or `transform` entry may set `to`: the shipped path under `skills/` when it differs from the upstream path (for example `agents/comment-sicko.md` ships as `skills/no-comments/references/comment-sicko.md`).
  - `omit`: do not ship. `reason` says why. An omit entry may set `shippedBy: "<source>"`: another source ships a file at the same path under `skills/`, and the import fails when it does not (a bump of that source deleted the file, omitted it, or moved it with `to`). Then decide whether the file may leave `skills/`, and remove `shippedBy` or restore the file. Every pstack file of `create-formal-verification-skill`, `statechart` and `lean-check` that the suite ships is omitted with `shippedBy: "formal-verification-suite"`; pstack's statechart tests are omitted in both sources.
  - Every entry has `blob`: the git blob id of the upstream file at the pin (`git rev-parse <pin>:<path>/<file>`, or `<pin>:<file>` when `path` is `""`).
- Shipped targets are distinct across all sources and `local/`. An omit in one source does not block a file that another source ships at that path.
- `local/` holds files that this repository owns, with the vendor layout (`local/skills/<name>/...`). The import ships each one unchanged next to the upstream files. A local file can add a file but never replace an upstream one, not even one that the manifest omits; change an upstream file with a `transform`. A symlink under `local/` is an error: put the file itself there. Today: the live chart page of `statechart` (`scripts/backends/page.ts`, `scripts/pele.ts`, which loads Pele 1.9.0 only from the folder `STATECHART_PELE` names and never installs it, `assets/chart.html` with its `assets/DESIGN.md` and `assets/THIRD-PARTY-NOTICES.md`), and `NOTICE` in `create-formal-verification-skill`, `statechart` and `lean-check`: edxeth's MIT notice, so that an installed skill folder carries it (`test/shipped.test.ts` checks it in every skill folder that ships a suite file).
- Our parts on the suite's files are `transform` edits in `sources.formal-verification-suite`:
  - `statechart`: the page hooks (`--open` in `SKILL.md` and `scripts/statechart.ts`, the view's `rules` export in `scripts/ir.ts` and `scripts/frontends/view.ts`, the page parts in `scripts/pipeline.ts` and `scripts/worker.ts`, label escaping in `scripts/backends/mermaid.ts`, the Pele notes in `references/render.md`: Pele only from `STATECHART_PELE`, never installed); `Readonly<Record<…>>` respelled in `scripts/lean/ir.ts`, `scripts/lean/toolchain.ts` and `scripts/lean/backends/mermaid.ts` for the shipped-text check; in `scripts/lean/run.ts` a failing `lean` on PATH stops with its stderr, and the mise install of Lean is cut, with the release download it used in `scripts/lean/toolchain.ts` (a check downloads nothing); `SKILL.md` says that the Nix `everystate-java` runs the version Nix pins and ignores a repository pin, and names the Lean pinned by the repository or by Nix.
  - `create-formal-verification-skill`: everystate pinned by the repository or by Nix (and a note that `statechart` runs the Nix version, so compare it with a repository pin), a check downloads nothing and a missing setup is exit 2, and `.pi/skills/<name>/` as a place for the generated skill.
  - `lean-check`: asked-only (`disable-model-invocation: true` and the description), Lean from PATH pinned by the repository or by Nix instead of elan, and with no `lean-check/lean/lean-toolchain` the Lean on PATH runs when it is the supported version (`SKILL.md`, `requireLean` in `scripts/lean-check.ts`), and the `T.ctorIdx` exception (`scripts/Inspect.lean`, `SKILL.md`, `references/layout.md`).
- `skills/` is generated. Do not edit it by hand. A shipped file is executable (mode 755) when its vendored file is executable, otherwise 644, and a write makes every folder 755. `--check` compares the contents, the execute bit and the kind of each entry: a different execute bit is drift (git keeps no other mode bit, so a checkout under another umask is not), and so is a symlink, a special file, an empty folder or a name with a backslash under `skills/`.

## Commands

- `bun scripts/sync.ts` regenerates `skills/` from every `vendor/<source>/`, `local/` and the manifest.
- `bun scripts/sync.ts --check` fails when `skills/` differs from a fresh import.
- Any other argument is refused with exit 2 and writes nothing.
- `bun test` runs the importer tests and the shipped-skill checks (`test/`). `test/sync-properties.test.ts` holds the importer's property tests, written with Hegel (`@hegeldev/hegel`, pinned exactly in `package.json`). Hegel 0.6.1 ships native engines for macOS arm64, Linux x64 and arm64 and Windows only, so these tests do not run on an Intel Mac.
- `e2e/lean-check.sh` runs `lean-check check` on the shipped example (`skills/lean-check/references/example`) with the real Lean `v4.36.0` (on `PATH`) and the shipped statechart, breaks it in every way its cases name (each must give exit 1 with its finding), checks that the `T.ctorIdx` pair Lean generates is not a finding (exit 0), and prints PASS. It keeps lean-check's audit store in its temporary folder. `bun run check` does not run it: run it after any change to the lean-check entries of the manifest or a bump of formal-verification-suite.
- The page tests in `test/statechart-page.test.ts` and `e2e/statechart-page.sh` need `STATECHART_PELE` set to the pele 1.9.0 folder (Nix sets it on the owner's machine; `nix build <nix-platform>#pele --no-link --print-out-paths` prints it).
- `e2e/statechart-page.sh <screenshot-dir>` runs the browser flows of the live chart page in agent-browser (rule sentence, full screen, paths, phases, a chart of more than 40 states, grouped parents, a malformed address, a hostile drawing) and prints PASS. `bun run check` does not run them: run it after any change to the page (`local/skills/statechart/assets/chart.html`) or to the page data (`scripts/backends/page.ts` and what feeds it).

## What fails the import

The importer stops before it writes anything when (a write that fails while staging also leaves `skills/` as it was and removes its stage folder):

- the manifest has no source, a source name is not lowercase letters, digits and single dashes, a `commit` is not a full 40-character id, or a `path` is not `""` or canonical;
- a folder under `vendor/` is not a source, or a source has no folder (source mismatch);
- a file in `vendor/<source>/` has no entry in that source, or an entry has no file (inventory mismatch);
- an entry under `vendor/` is a symlink, a special file or a name with a backslash, or `vendor/<source>` itself is a symlink;
- an entry is malformed: not an object, an unknown `action`, a field that does not belong to its action (a misspelt key included), an omit with no `reason`, a `transform` with no edits, or an edit whose `find` or `replace` is not a string;
- a vendored file's blob id differs from the manifest `blob`;
- a `transform` file is not valid UTF-8 (its bytes would change outside the edits; ship it with `copy`);
- an edit `find` occurs a different number of times than its `count`;
- an edit `find` is the whole file (whole-file rewrites lost behavior in aaalexliu/pstack-pi `0a6f170`; use narrow anchors);
- a `copy` or `transform` entry ships outside `skills/` (its `to`, or its upstream path without `to`), or its `to` holds a backslash;
- two entries ship to the same path, or one ships beneath another's file, also when the paths are one file on a case-insensitive APFS disk: they differ only in case under full Unicode case folding (`ß` against `ss`, `ſ` against `s`, `ﬁ` against `fi`, the final sigma), or in Unicode normal form (NFC against NFD). The dotless `ı` and the dotted `İ` stay apart from `i`, as on the disk. Every path rule below (local files, omitted and moved paths, `shippedBy`) compares paths the same way (`foldName` in `scripts/sync.ts`);
- a file under `local/` lies outside `local/skills/`, ships to the path of an upstream file (shipped, omitted, or the original path of a file moved with `to`), or is a symlink;
- `shippedBy` is set on an entry that is not `omit`, names its own source or no source, or names a source that does not ship `skills/<path>`.

Errors name the file as `<source>:<path>`.

There is no fuzzy matching. Edits apply in order, each to the output of the previous edit.

`test/shipped.test.ts` also rejects Cursor primitives and model references in `skills/`: `subagent_type`, `readonly` (TypeScript `readonly name:` and `readonly T[]` are allowed), `.mdc`, `~/.cursor`, workspace `.cursor/` paths, Cursor model slugs, `provider/model` refs, and `model:` frontmatter. A shipped skill names no model: its text holds no model slug or `provider/model` ref. A skill may still pick among the child agent's `allowed-models` entries at run time (`arena`, `swarm` races, `interrogate`, `show-me-your-work`); the agent file owns that list.

## Bump review

Each source is bumped on its own.

1. Choose the source `<source>` and its new upstream commit `<new>`.
2. Run `scripts/vendor.sh <source> <new> > /tmp/<source>-bump.txt`. It replaces `vendor/<source>/`. It fetches upstream into a temporary clone and deletes that clone on exit, so the upstream commits are not in this repository. The saved output is the review record. It has three parts, all limited to the source's `path`:
   - `git diff --name-status <pin>..<new> -- <path>`: one line per changed file.
   - `git diff --raw --no-abbrev <pin>..<new> -- <path>`: for each changed file, the old and new blob ids (fourth column is the new blob).
   - `git diff <pin>..<new> -- <path>`: the full upstream patch.
3. For every name-status line, decide the disposition:
   - `A` (added): add a manifest entry (`copy`, `transform`, or `omit` with a reason). Set `blob` to the new blob id from the raw section.
   - `D` (deleted): remove the entry. If another source omits that path with `shippedBy` naming this source, the import now fails: decide whether the file may leave `skills/`.
   - `M` (modified): read that file's hunk in the full patch. Set `blob` to the new blob id from the raw section. For a `transform`, check every anchor still means the same thing and update `count` if needed. For a `copy`, check the new text still has no Cursor primitive.
   - `R` (renamed): treat as `D` plus `A`.
4. Set `sources.<source>.commit` to `<new>`.
5. Run `bun scripts/sync.ts`, then `bun run check`. Commit `vendor/`, `sync/manifest.json`, and `skills/` together.

Do not refresh all blobs in bulk. A blob changes only after its file was reviewed.

## Adding a source

`vendor.sh` needs a pin to diff against, so a new source is added by hand once:

1. Clone anonymously with a timeout into a temporary folder (`timeout 180 git clone <repo> <tmp>`), no login.
2. `git -C <tmp> archive --format=tar <commit> [<path>] | tar -x -C vendor/<source>` (for a `path`, move that folder's contents up).
3. Add `sources.<source>` with `repo`, `path`, `commit`, and one entry per file from `git -C <tmp> ls-tree -r <commit> [<path>]` (its blob ids), each with a reviewed action.
4. Run `bun scripts/sync.ts --check`: it verifies every blob against the vendored bytes.
