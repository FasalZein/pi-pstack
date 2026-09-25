# pi-pstack

Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack) skills, adapted to run in [pi](https://pi.dev).

Subagent package: this repo targets **edxeth/pi-subagents** (`https://github.com/edxeth/pi-subagents`), its `subagent` tool with `children[]`, and named agent files that own model and tools. It does not target `nicobailon/pi-subagents` (`npm:pi-subagents`).

Status: spec in issue #1. Nothing is ported yet.

## Trials

Every map change runs as a paired trial on real past briefs before it lands. See [`trials/README.md`](trials/README.md) for the procedure and `trials/records/ticket-3/` for an example.

Upstream license: MIT, Copyright (c) 2026 Lauren Tan.

## Shipped skills and sync

`skills/` holds 25 plain upstream skills, byte-identical to `cursor/plugins` `pstack/` at `fadd23794c0075468eb8964b0fd93e06e09486ad` (vendored in `vendor/pstack/`, with its `LICENSE`). Upstream `tdd` and `teach` are not shipped, so they do not replace installed skills with the same names. Cursor-bound skills are not shipped yet.

Install one skill: `bunx skills add FasalZein/pi-pstack --skill <name> -g`.

Sync rules and bump review: [SYNCING.md](SYNCING.md). Check: `bun run check`.
