---
name: lean-check
description: "Check one small pure function of any project against a Lean 4 model and approved Lean claims, and leave a check in the project that fails on drift, a difference, an edited claim or an unclean proof. Use for /lean-check."
disable-model-invocation: true
---

# Lean check

Tie one small pure function to a Lean model and a few proved claims, so that the owner reads plain sentences and charts, and a later change that breaks any link fails a check.

`scripts/lean-check` runs `scripts/lean-check.ts` with Node 22.18 to 22.x, Node 23.6 or later, or Bun 1.1.5 or later. Run it from the project root. The folder layout, the manifest and the hashes are in [references/layout.md](references/layout.md); read it before step 2.

## Before you start

- Lean `v4.34.1` only: `lean --version` and `lake --version` on PATH must both name 4.34.1. When either is missing or another version, stop and tell the owner: "lean-check needs Lean v4.34.1 on PATH (lean and lake)". Installing it is the owner's decision.
- The `statechart` skill must sit beside this one (`<skills>/statechart`): `audit` runs its Lean mode.

## Steps

1. **Target.** Pick one function and name its file, line range and rule in one plain sentence. Refuse a target, and say which reason, when it is not pure (I/O, time, randomness, shared state), when it is large (more than about 40 lines or more than one helper deep), or when its rule does not fit one sentence. Done when the manifest entry holds `rule` and `source`, and `lean-check pin TARGET` has run.
2. **Model.** Write `Model.lean` as a second implementation that keeps the source's structure: the same branches in the same order, the same names. Use exact types where bugs hide: `Int` for money in cents, `Nat` for counts, the UTF-16 length for a JavaScript string's `length`, and the source's own rounding. Done when `lake build` in `lean-check/lean` passes.
3. **Compare.** Write three commands, each a JSON-lines filter: the generator prints inputs aimed at the boundaries (zero, negative, empty, at a cap and one off it, exactly half a rounding step, multi-byte and emoji text); the real runner calls the unchanged source function; the model runner (`Main.lean`, a `lean_exe`) calls the model. Run `lean-check compare TARGET`. On a difference, decide which side is wrong; change the model only when the model is wrong. Then write two or three wrong versions of the real code, each one changed behaviour (`>` to `>=`, a dropped cap, floor for round), and list them under `wrong`. Done when compare shows no difference and every wrong version differs.
4. **Claims.** Write two to five theorems in `Spec.lean`, each with one plain sentence as its doc comment and `sorry` as its proof. Run `lean-check statements TARGET` and show each sentence and statement to the owner. **A person approves every statement**: after the owner says yes to one, run `lean-check approve TARGET THEOREM`. Unattended, leave the claims awaiting approval, say so in the report, and go on with steps 5 to 7; `check` fails until a person approves.
5. **Companions.** For each claim `T`, write `T_witness` (one concrete input that fits every assumption of `T`) and `T_rejects` (the claim's property for one wrong version from `Wrong.lean`, proved false). A claim that no wrong version breaks is too weak: go back to step 4. Done when both companions build.
6. **Prove.** Replace each `sorry`. Keep every approved statement as it is, add no axiom, and use `decide`, `omega` or `simp` for concrete cases; `native_decide` stays out of every claim and companion. A stuck proof whose goal points at a bad input becomes a finding only after the real, unchanged code shows the same wrong output on that input, through the real runner; otherwise the model is wrong: back to step 2.
7. **Audit.** Run `lean-check audit TARGET`. It runs statechart's Lean mode on every claim and companion and keeps `lemmas.mmd`, `proof.mmd` and `report.md` under `lean-check/audit/TARGET/<theorem>/`. Done when every verdict is clean.
8. **Leave the check.** Run `lean-check check` until it exits 0, and add this line to the project's `AGENTS.md`: `Before you change a file named in lean-check/manifest.json, run <skills>/lean-check/scripts/lean-check check from the project root; on drift, update the model and redo the lean-check steps.` (with the real path to the skill).

## Exit codes

| Command | 0 | 1 | 2 |
| --- | --- | --- | --- |
| `pin TARGET`, `approve TARGET THEOREM`, `statements TARGET [--json]` | done | (never) | usage or setup error |
| `drift` | every target unchanged | a target's lines changed, or it is not pinned | setup error |
| `compare TARGET` | no difference, every wrong version differs | a difference, or a wrong version survived | missing command, non-JSON line, wrong line count, failing command |
| `audit TARGET` | every theorem clean | a theorem not clean | Lean missing, statechart failed |
| `check` | everything holds | each finding named: build failed, drift, difference, survivor, claim awaiting approval or changed, missing sentence or companion, audit not clean | usage or setup error |

## Hand to the owner

- The rule sentence and each claim's sentence, with its approval.
- For each claim: `lemmas.mmd` first, `proof.mmd` as a drill-down (as `mermaid` blocks), and the verdict line of `report.md`.
- The case count of `compare` and the wrong versions it caught.
- Each confirmed finding: input, real output, expected output, and the claim it breaks.
- What the check does not cover: the comparison is evidence, not proof; Lean integers do not overflow; I/O and concurrency are outside the model.
