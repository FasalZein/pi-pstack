#!/usr/bin/env bash
# End to end on the example project that ships with the skill (local/skills/lean-check/references/example: one
# TypeScript discount function, its Lean model, runners, generator, wrong versions and two claims), with the real
# Lean v4.34.1 and the shipped statechart. check exits 0 once the approvals are in; then each break below must give
# exit 1 with its named finding. The breaks include every attack of the independent review that once passed the gate.
# The example is built once; each case runs on its own copy of the built project. Prints PASS.
# Needs lean and lake v4.34.1 on PATH, and node. Usage: e2e/lean-check.sh   (CASES="name ..." runs only those cases)
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
tool=$repo/skills/lean-check/scripts/lean-check
example=$repo/skills/lean-check/references/example
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
S=lean-check/lean/Checks/Discount/Spec.lean
M=lean-check/lean/Checks/Discount/Model.lean
R=lean-check/lean/Checks/Discount/Main.lean

cp -R "$example" "$work/base"
cd "$work/base"
(cd lean-check/lean && lake build >/dev/null)
"$tool" pin discount >/dev/null
out=$("$tool" check 2>&1) && { echo "FAIL: check passed before approval" >&2; exit 1; }
grep -q "claim discount_le_cap is awaiting approval" <<<"$out" || { printf '%s\n' "$out" >&2; echo "FAIL: no awaiting approval" >&2; exit 1; }
echo "ok claims await approval before a person approves"
"$tool" approve discount discount_le_cap --by Owner >/dev/null
"$tool" approve discount discount_rounds_half_up --by Owner >/dev/null
out=$("$tool" check 2>&1) || { printf '%s\n' "$out" >&2; echo "FAIL: check on the approved example" >&2; exit 1; }
grep -q "check: everything holds" <<<"$out"
test -f lean-check/audit/discount/discount_le_cap/lemmas.mmd
test -f lean-check/audit/discount/discount_le_cap/report.md
echo "ok everything holds (exit 0)"

pids=() names=()
case_() { # case_ NAME PATTERN SETUP: runs SETUP in a copy of the approved project, then check must exit 1 and print PATTERN
  local name=$1 pattern=$2 setup=$3
  if [ -n "${CASES:-}" ] && [[ " $CASES " != *" $name "* ]]; then return 0; fi
  cp -R "$work/base" "$work/$name"
  (
    cd "$work/$name"
    eval "$setup"
    code=0
    "$tool" check >"$work/$name.out" 2>&1 || code=$?
    if [ "$code" -ne 1 ] || ! grep -q -- "$pattern" "$work/$name.out"; then
      cat "$work/$name.out" >&2; echo "FAIL $name: wanted exit 1 and /$pattern/, got exit $code" >&2; exit 1
    fi
    echo "ok $name (exit 1)"
  ) &
  pids+=($!) names+=("$name")
  # Four Lean builds at a time.
  if [ ${#pids[@]} -ge 4 ]; then drain; fi
}
failed=0
drain() { for p in "${pids[@]}"; do wait "$p" || failed=1; done; pids=(); }
modelcap1() { perl -0pi -e 's/if raw > capCents then capCents else raw/if raw > capCents then capCents - 1 else raw/' $M; grep -q 'capCents - 1 else' $M; }
HIDDEN='/-- Every discount is zero. -/
theorem discount_always_zero (p q c : Int) : discountCents p q c = 0 := by
  sorry
'
insert_before_rejects() { H=$1 node -e 'const fs=require("fs");const p=process.argv[1];const s=fs.readFileSync(p,"utf8");if(!s.includes("theorem discount_le_cap_rejects"))process.exit(1);fs.writeFileSync(p,s.replace("theorem discount_le_cap_rejects",process.env.H+"\ntheorem discount_le_cap_rejects"))' $S; }

case_ changed-source "source lines src/discount.ts:4-10 changed since pin" \
  "sed -i.bak 's/raw > capCents ? capCents : raw/raw >= capCents ? capCents : raw/' src/discount.ts"
# Both claims still hold for this model (they say nothing about the value above the cap): only the comparison sees it.
case_ changed-model "model and real code differ" modelcap1
case_ sorry "audit of discount_le_cap is not clean" \
  "perl -0pi -e 's/(theorem discount_le_cap \(.*?:= by\n).*?\n\n/\$1  sorry\n\n/s' $S; grep -q sorry $S"
case_ statement-edited "claim discount_le_cap changed after approval" \
  "sed -i.bak 's/(hCap : 0 ≤ capCents)/(hCap : 1 ≤ capCents)/' $S; grep -q '1 ≤ capCents' $S"
case_ wrong-survives "wrong version same-cap survived" '
  node -e "const fs=require(\"fs\");const p=\"lean-check/manifest.json\";const m=JSON.parse(fs.readFileSync(p,\"utf8\"));m.targets.discount.wrong[\"same-cap\"]=[\"node\",\"lean-check/discount/real.ts\",\"same-cap\"];fs.writeFileSync(p,JSON.stringify(m))"
  perl -0pi -e "s/\n\};\n\$/\n  \"same-cap\": (priceCents, percent, capCents) => {\n    if (priceCents <= 0 || percent <= 0) return 0;\n    const raw = Math.floor((priceCents * percent + 50) \/ 100);\n    return raw >= capCents ? capCents : raw;\n  },\n};\n/" lean-check/discount/wrong.ts
  grep -q same-cap lean-check/discount/wrong.ts'
# Review attacks that passed f3bd6c2 (the reviewer's outputs show exit 0 for each).
case_ hide-pattern "claim discount_always_zero is awaiting approval" \
  'insert_before_rejects "theorem discount_extra_witness : ∀ b : Bool, b = b
  | true => rfl
  | false => rfl

$HIDDEN"'
case_ hide-char "claim discount_always_zero is awaiting approval" \
  'insert_before_rejects "def q1 : Char := '"'"'\"'"'"'

$HIDDEN
def q2 : Char := '"'"'\"'"'"'
"'
case_ variable-include "claim discount_le_cap changed after approval" \
  "perl -0pi -e 's/(\/-- The discount is never more)/variable (hNo : (1 : Int) = 0)\ninclude hNo\n\n\$1/; s/(theorem discount_le_cap \(.*?:= by\n).*?\n\n/\$1  exact absurd hNo (by decide)\n\n/s' $S; grep -q 'include hNo' $S"
case_ local-instance "claim discount_le_cap changed after approval" \
  "perl -0pi -e 's/(\/-- The discount is never more)/section\nlocal instance (priority := high) cheatLE : LE Int := ⟨fun _ _ => True⟩\n\n\$1/; s/(theorem discount_le_cap \(.*?:= by\n).*?\n\n/\$1  exact True.intro\nend\n\n/s' $S; grep -q cheatLE $S"
case_ claim-removed "approved claim discount_rounds_half_up is gone" \
  "perl -0pi -e 's/\/-- When the cap is not in the way.*?(end Checks.Discount)/\$1/s' $S; ! grep -q discount_rounds_half_up $S"
case_ trivial-companions "companion discount_le_cap_witness does not state the derived witness" \
  "perl -0pi -e 's/theorem discount_le_cap_witness :.*?\n\n/theorem discount_le_cap_witness : True := trivial\n\n/s; s/theorem discount_le_cap_rejects :.*?\n\n/theorem discount_le_cap_rejects : True := trivial\n\n/s' $S; grep -q 'witness : True' $S"
case_ runner-skips-model "main does not reach the model function Checks.Discount.discountCents" \
  "perl -0pi -e 's/def runLine/def ownDiscount (p q c : Int) : Int :=\n  if p ≤ 0 ∨ q ≤ 0 then 0 else if (p * q + 50) \/ 100 > c then c else (p * q + 50) \/ 100\n\ndef runLine/; s/Checks.Discount.discountCents p q c/ownDiscount p q c/' $R; grep -q 'toJson (ownDiscount' $R"
case_ exe-not-default "model and real code differ" \
  "sed -i.bak 's/^defaultTargets = .*/defaultTargets = [\"Checks\"]/' lean-check/lean/lakefile.toml; modelcap1"
case_ implemented-by "Checks.Discount.discountCents is implemented_by" '
  modelcap1
  perl -0pi -e "s/def discountCents/def discountImpl (priceCents percent capCents : Int) : Int :=\n  if priceCents ≤ 0 ∨ percent ≤ 0 then 0 else\n    let raw := (priceCents * percent + 50) \/ 100\n    if raw > capCents then capCents else raw\n\n\@[implemented_by discountImpl]\ndef discountCents/" $M
  grep -q implemented_by $M'
drain
[ "$failed" -eq 0 ] || { echo FAIL >&2; exit 1; }
echo PASS
