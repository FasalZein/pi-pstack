---
name: lean-check
description: "Check one small pure function of any project against a Lean 4 model and approved Lean claims, and leave a check in the project that fails on drift, a difference, an edited claim or an unclean proof. Use for /lean-check."
disable-model-invocation: true
---

# Lean check

Tie one small pure function to a Lean model and a few proved claims, so that the owner reads plain sentences and charts, and a later change that breaks any link fails a check.

`scripts/lean-check` runs `scripts/lean-check.ts` with Node 22.18 to 22.x, Node 23.6 or later, or Bun 1.1.5 or later. Run it from the project root. The folder layout, the manifest, the hashes and what Lean reports are in [references/layout.md](references/layout.md); read it before step 1. A complete, tested project is in [references/example/](references/example/): copy its shape.

## Before you start

- Lean `v4.34.1` only: `lean --version` and `lake --version` on PATH must both name exactly 4.34.1. When either is missing or another version, stop and tell the owner: "lean-check needs Lean v4.34.1 on PATH (lean and lake)". Installing it is the owner's decision.
- The `statechart` skill must sit beside this one (`<skills>/statechart`): `audit` runs its Lean mode.

## Steps

1. **Target.** Pick one function and say its rule in one plain sentence. The source range covers the whole function, from its signature to its closing line; a helper it calls is inside the range or a target of its own. Refuse a target, and give the reason, when it is not pure (I/O, time, randomness, shared state), when the model could not be read beside the source branch by branch, or when its rule does not fit one sentence. Write the manifest entry's `rule` and `source`, then run `lean-check pin TARGET` (it needs only `source`). Done when `lean-check drift` names the target as unchanged.
2. **Model.** Write `Model.lean` as a second implementation that keeps the source's structure: the same branches in the same order, the same names ([Model.lean](references/example/lean-check/lean/Checks/Discount/Model.lean)). Use exact types where bugs hide: `Int` for money in cents, `Nat` for counts, the UTF-16 length for a JavaScript string's `length`, and the source's own rounding. Set up the package as the example does: [lakefile.toml](references/example/lean-check/lean/lakefile.toml) (the library and the runner as default targets, the runner with an explicit `root`), [lean-toolchain](references/example/lean-check/lean/lean-toolchain) and the root library file [Checks.lean](references/example/lean-check/lean/Checks.lean). Fill in `spec` and `model` (`function`, `runner`, `wrongModule`) in the manifest. Done when `lake build` in `lean-check/lean` passes.
3. **Compare.** Write three JSON-lines filters, one input or output per line:
   - the generator ([gen.mjs](references/example/lean-check/discount/gen.mjs)) prints inputs aimed at the boundaries: zero, negative, empty, at a cap and one off it, exactly half a rounding step, multi-byte and emoji text;
   - the real runner ([real.ts](references/example/lean-check/discount/real.ts)) calls the unchanged source function;
   - the model runner ([Main.lean](references/example/lean-check/lean/Checks/Discount/Main.lean)) is the `lean_exe` named in `model.runner`; its `main` calls the model function directly and uses no `partial` definition, so Lean can follow it to the model.

   Both sides print each output as compact JSON of the same shape: integers as JSON numbers, objects with the same keys (key order does not matter; array order does), no extra fields. Then write wrong versions of the real code, each one changed behaviour ([wrong.ts](references/example/lean-check/discount/wrong.ts)), and list them under `wrong`: for each boundary the generator aims at, one wrong version that only that boundary can catch (`>` to `>=` at the cap, floor for round-half-up at half a step). Write the same wrong versions in `Wrong.lean` ([Wrong.lean](references/example/lean-check/lean/Checks/Discount/Wrong.lean)), the module named in `model.wrongModule`. Run `lean-check compare TARGET`; it builds the runner itself. On a difference, decide which side is wrong; change the model only when the model is wrong. Done when compare shows no difference and every wrong version differs.
4. **Claims.** Write the claims the rule needs in `Spec.lean`, each a theorem about the model function with one plain sentence as its doc comment and `sorry` as its proof. Run `lean-check statements TARGET` and show each sentence and statement to the owner. **A person approves every statement.** An approval is a record that you write after the person said yes: run `lean-check approve TARGET THEOREM --by NAME` with the name of the person who said it. The tool cannot tell who ran it, so it is a record of trust, not a proof of review. Unattended, leave the claims awaiting approval, say so in the report, and go on with steps 5 to 7; `check` fails until a person approves. To drop a claim, the person also drops its approval from the manifest.
5. **Companions.** For each claim `T`, write two theorems whose statements Lean derives from `T` ([Spec.lean](references/example/lean-check/lean/Checks/Discount/Spec.lean)):
   - `T_witness`: there exist values for all of `T`'s variables that satisfy all of `T`'s hypotheses together, as `∃ x y z, H1 ∧ H2`. A claim without hypotheses needs none.
   - `T_rejects`: `¬` followed by `T`'s whole statement, with the model function replaced by one function of `Wrong.lean`.

   `check` prints the expected statement when a companion differs. A claim that no wrong version breaks is too weak: go back to step 4. Done when both companions build.
6. **Prove.** Replace each `sorry`. Keep every approved statement as it is, add no axiom, and use `decide`, `omega` or `simp` for concrete cases; `native_decide` stays out of every claim and companion. A stuck proof whose goal points at a bad input becomes a finding only after the real, unchanged code shows the same wrong output on that input, through the real runner; otherwise the model is wrong: back to step 2.
7. **Audit.** Run `lean-check audit TARGET`. It runs statechart's Lean mode on every theorem Lean lists in the spec module and keeps `lemmas.mmd`, `proof.mmd` and `report.md` under `lean-check/audit/TARGET/<theorem>/`. Done when every verdict is clean.
8. **Leave the check.** Run `lean-check check` until it exits 0, and add this line to the project's `AGENTS.md`: `Before you change a file named in lean-check/manifest.json, run <skills>/lean-check/scripts/lean-check check from the project root; on drift, update the model and redo the lean-check steps.` (with the real path to the skill).

## Exit codes

| Command | 0 | 1 | 2 |
| --- | --- | --- | --- |
| `pin TARGET`, `approve TARGET THEOREM --by NAME`, `statements TARGET [--json]` | done | (never) | usage, setup or file error, Lean build failed |
| `drift` | every target unchanged | a target's lines changed, or it is not pinned | setup error |
| `compare TARGET` | no difference, every wrong version differs | a difference, a wrong version survived, the runner does not build | missing command, non-JSON line, wrong line count, failing command |
| `audit TARGET` | every theorem clean | a theorem not clean | Lean missing, statechart failed |
| `check` | everything holds | each finding named | usage, setup or file error |

`check` findings: build failed, drift, difference, survivor, claim awaiting approval or changed after approval, approved claim gone, missing sentence, claim without the model function, missing or different companion, runner that does not reach the model, an `unsafe`, `implemented_by`, `partial` or `extern` declaration that the runner or a claim reaches, audit not clean.

## Hand to the owner

- The rule sentence and each claim's sentence, with who approved it and when.
- For each claim: `lemmas.mmd` first, `proof.mmd` as a drill-down (as `mermaid` blocks), and the verdict line of `report.md`.
- The case count of `compare` and the wrong versions it caught.
- Each confirmed finding: input, real output, expected output, and the claim it breaks.
- What the check does not cover: the comparison is evidence, not proof; Lean integers do not overflow; I/O and concurrency are outside the model; an approval records that the agent was told yes.
