# lean-check layout and manifest

The tool works on one folder, `lean-check/`, at the root of the project under check. Run every command from the project root: the tool reads `lean-check/manifest.json` there, and runs every project command with the project root as its working directory. Every path in the manifest is relative to the project root.

## Files

```
lean-check/
  manifest.json                    targets, commands, pins and approvals (format below)
  lean/                            one Lean package for all targets
    lean-toolchain                 leanprover/lean4:v4.34.1
    lakefile.toml                  a lean_lib for the models and claims, one lean_exe per model runner
    <Lib>/<Target>/Model.lean      the model: a second implementation in the source's structure
    <Lib>/<Target>/Wrong.lean      the wrong versions that the companion proofs reject
    <Lib>/<Target>/Spec.lean       the claims and their companion proofs (the manifest's spec)
    <Lib>/<Target>/Main.lean       the model runner: JSON lines in, JSON lines out
  <target>/                        the project's own commands, any language
    gen.*                          the generator
    real.*                         the real-code runner (and the wrong versions of the real code)
  audit/<target>/<theorem>/        written by `audit`: lemmas.mmd, proof.mmd (when the proof has tactic steps), report.md
  audit/<target>/verdicts.json     written by `audit`: one verdict per theorem
```

`lake build` runs in `lean-check/lean/`, so the package's default targets must hold the library and every model runner. The names `<Lib>` and the runner file names are the project's choice; only `manifest.json`, `lean/` and `audit/` are fixed.

## manifest.json

```json
{
  "format": "lean-check",
  "version": 1,
  "targets": {
    "discount": {
      "rule": "The discount is the percent of the price, rounded half up, and never more than the cap.",
      "source": { "file": "src/discount.ts", "from": 3, "to": 9, "sha256": "<written by pin>" },
      "spec": "lean-check/lean/Checks/Discount/Spec.lean",
      "generator": ["node", "lean-check/discount/gen.mjs"],
      "real": ["node", "lean-check/discount/real.ts"],
      "model": ["lean-check/lean/.lake/build/bin/discount-model"],
      "wrong": { "no-cap": ["node", "lean-check/discount/real.ts", "no-cap"] },
      "approved": { "discount_le_cap": "<written by approve>" }
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `format`, `version` | Always `"lean-check"` and `1`. Any other value stops the tool with exit 2. |
| `targets` | One entry per checked function. The key is the target name used on the command line: letters, digits, `-` and `_`. |
| `rule` | The function's rule in one plain sentence. |
| `source` | The target's lines: `file`, `from` and `to` (1-based, inclusive). `sha256` is absent until `pin` writes it. |
| `spec` | The Lean file that holds the claims and their companion proofs. |
| `generator` | Command (an argument list, run without a shell) that prints one JSON input per line. |
| `real` | Command that reads JSON inputs on standard input, one per line, and prints one JSON output per line, from the real code. |
| `model` | The same contract, from the Lean model. |
| `wrong` | Name to command: wrong versions of the real code, with the contract of `real`. At least one. |
| `approved` | Theorem name to the hash of the statement a person approved. Written only by `approve`. |

Commands are argument lists, not shell lines, so a path with a space needs no quoting and nothing is expanded.

## Hashes

- Source hash: SHA-256 of lines `from` to `to` of `source.file`, each line without its line ending (`\n` or `\r\n`), joined by `\n`. A range past the end of the file counts as changed.
- Statement hash: SHA-256 of the theorem's sentence and its Lean statement, each with runs of white space folded to one space, joined by a newline. Reformatting does not change it; any change to a word, a binder or the sentence does.

## Claims and companions

A claim is a `theorem` in the spec file whose name does not end in `_witness` or `_rejects`. Its sentence is the doc comment (`/-- ... -/`) just above it. Its statement is the text from the end of its name up to the first `:=` outside brackets: the binders, the hypotheses and the conclusion.

For each claim `T`, the spec file holds two companion theorems:

- `T_witness`: one concrete input that fits every assumption of `T`, proved to fit. It shows the claim is not empty.
- `T_rejects`: the claim's property, stated for one wrong version of the function from `Wrong.lean`, proved false. It shows the claim is strong enough to tell that version from the real one.

## Audit verdicts

`audit/<target>/verdicts.json`:

```json
{ "format": "lean-check-audit", "version": 1, "theorems": { "discount_le_cap": { "verdict": "clean", "detail": "..." } } }
```

`verdict` is `clean` (statechart exit 0), `finding` (exit 1: `sorry`, a failing step, an open goal, native code or a custom axiom) or `error` (exit 2 or any other failure). `detail` is the verdict line of statechart's `report.md`, or its error output.
