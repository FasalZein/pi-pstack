# pi-pstack

Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack) skills, adapted to run in [pi](https://pi.dev).

Subagent package: this repo targets **edxeth/pi-subagents** (`https://github.com/edxeth/pi-subagents`), its `subagent` tool with `children[]`, and named agent files that own model and tools. It does not target `nicobailon/pi-subagents` (`npm:pi-subagents`).

Status: the spec is issue #1. 34 skills ship (see Shipped skills and sync). The stage map in pi-agent-config, `docs/stage-map.md`, holds their routes. A route names the stage and the agent that load a skill.

## Trials

Every map change runs as a paired trial on real past briefs before it lands. See [`trials/README.md`](trials/README.md) for the procedure and `trials/records/ticket-3/` for an example.

Upstream license: MIT, Copyright (c) 2026 Lauren Tan.

## Shipped skills and sync

`skills/` holds 34 upstream skills. 33 are byte-identical to `cursor/plugins` `pstack/` at `792440e8a560a4a3f63748cdee70491ecd412982` (vendored in `vendor/pstack/`, with its `LICENSE`): 25 plain skills from the first pin; `benchmark-checklist`, `correct`, `in-your-own-words`, and `principle-explain-the-number`; the formal verification skills `create-formal-verification-skill`, `maintain-formal-verification-skill`, and `statechart`; and `why` (#34). `no-comments` (#34) ships with exact edits: it launches `scout` in a brownfield project or `worker` in a new project instead of a Cursor agent, and it ships upstream `agents/comment-sicko.md` as `references/comment-sicko.md`. `statechart` runs `scripts/statechart` with Node 22.18 or later, Bun 1.1.5 or later, or Deno 2; its first run installs TLC and Java with mise. Its upstream test suite is not shipped. Upstream `tdd` and `teach` are not shipped, so they do not replace installed skills with the same names. Other Cursor-bound skills are not shipped yet.

Install one skill: `bunx skills add FasalZein/pi-pstack --skill <name> -g`.

Sync rules and bump review: [SYNCING.md](SYNCING.md). Check: `bun run check`.
