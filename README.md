# pi-pstack

Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack) skills, adapted to run in [pi](https://pi.dev).

Subagent package: this repo targets **edxeth/pi-subagents** (`https://github.com/edxeth/pi-subagents`), its `subagent` tool with `children[]`, and named agent files that own model and tools. It does not target `nicobailon/pi-subagents` (`npm:pi-subagents`).

Status: the spec is issue #1. 49 skills ship (see Shipped skills and sync). The stage map in pi-agent-config, `docs/stage-map.md`, holds their routes. A route names the stage and the agent that load a skill.

## Trials

Every map change runs as a paired trial on real past briefs before it lands. See [`trials/README.md`](trials/README.md) for the procedure and `trials/records/ticket-3/` for an example.

Upstream license: MIT, Copyright (c) 2026 Lauren Tan.

## Shipped skills and sync

`skills/` holds 49 upstream skills. 39 are byte-identical to `cursor/plugins` `pstack/` at `792440e8a560a4a3f63748cdee70491ecd412982` (vendored in `vendor/pstack/`, with its `LICENSE`): 25 plain skills from the first pin; `benchmark-checklist`, `correct`, `in-your-own-words`, and `principle-explain-the-number`; the formal verification skills `create-formal-verification-skill`, `maintain-formal-verification-skill`, and `statechart`; `why` (#34); and `blast-radius`, `ketchup`, `ketchup-video`, `principle-model-the-domain`, `principle-never-block-on-the-human`, and `sharpen` (#35). `no-comments` (#34) ships with exact edits: it launches `scout` in a brownfield project or `worker` in a new project instead of a Cursor agent, and it ships upstream `agents/comment-sicko.md` as `references/comment-sicko.md`. `statechart` runs `scripts/statechart` with Node 22.18 or later, Bun 1.1.5 or later, or Deno 2; its first run installs TLC and Java with mise. Its upstream test suite is not shipped. Nine skills from #35 ship with exact edits that replace only their Cursor parts: `arena`, `figure-it-out`, `how`, `interrogate`, `maintain-verification-skill`, `recall`, `reflect`, `show-me-your-work` (its script and template are copies), and `swarm`. They launch named pi agents with the `subagent` tool and read pi session files with the pi-session-reader skill. `arena`, `swarm` races, and `interrogate` give each child a different model family from its agent's `allowed-models`; the skills name no model. The fan-out skills (`arena`, `swarm`, `interrogate`, `recall`, `maintain-verification-skill`) run in the parent session, because scout, worker and reviewer cannot launch children. `interrogate` needs `arena` installed, and `ketchup-video` needs `ketchup` installed. Owner decision 2026-11-21: `tdd`, `teach`, `create-verification-skill`, and `architect` are not shipped, so they do not replace installed skills or the `architect` agent with the same names; `poteto-mode`, `poteto-help`, `setup-pstack`, `automate-me`, and `make-bot-ui` are not shipped, because they are the Cursor orchestration layer.

Install the full set (recommended, so that skills that use other skills find them): `bunx skills add FasalZein/pi-pstack --skill '*' -g`. Install one skill: `bunx skills add FasalZein/pi-pstack --skill <name> -g`.

Sync rules and bump review: [SYNCING.md](SYNCING.md). Check: `bun run check`.
