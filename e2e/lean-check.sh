#!/usr/bin/env bash
# End to end on a tiny project (e2e/lean-check-fixture: one TypeScript discount function, its Lean model, runners,
# generator and two claims) with the real Lean v4.34.1 and the shipped statechart: check exits 0 once the person's
# approvals are in; then a changed source line (drift), a changed model (a difference), a sorry (the audit), a statement
# edited after approval, and a wrong version that the comparison cannot tell apart each give exit 1. Prints PASS.
# Needs lean and lake v4.34.1 on PATH, and node. Usage: e2e/lean-check.sh
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
tool=$repo/skills/lean-check/scripts/lean-check
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fresh() { rm -rf "$work/p"; cp -R "$repo/e2e/lean-check-fixture" "$work/p"; cd "$work/p"; }
expect() { # expect CODE PATTERN LABEL
  local out code=0
  out=$("$tool" check 2>&1) || code=$?
  if [ "$code" -ne "$1" ] || ! grep -q -- "$2" <<<"$out"; then
    printf '%s\n' "$out" >&2; echo "FAIL $3: wanted exit $1 and /$2/, got exit $code" >&2; exit 1
  fi
  echo "ok $3 (exit $code)"
}
fresh
"$tool" pin discount >/dev/null
expect 1 "awaiting approval" "claims await approval before a person approves"
"$tool" approve discount discount_le_cap >/dev/null
"$tool" approve discount discount_rounds_half_up >/dev/null
expect 0 "check: everything holds" "everything holds"
test -f lean-check/audit/discount/discount_le_cap/lemmas.mmd
test -f lean-check/audit/discount/discount_le_cap/report.md
cp lean-check/manifest.json "$work/approved.json"
again() { fresh; cp "$work/approved.json" lean-check/manifest.json; }

again; sed -i.bak 's/raw > capCents ? capCents : raw/raw >= capCents ? capCents : raw/' src/discount.ts
expect 1 "source lines src/discount.ts:4-10 changed since pin" "changed source line"

# A change that both claims still allow (they say nothing about the value above the cap), so only the comparison sees it.
again; sed -i.bak 's/if raw > capCents then capCents else raw/if raw > capCents then capCents - 1 else raw/' lean-check/lean/Checks/Discount/Model.lean
grep -q 'capCents - 1 else' lean-check/lean/Checks/Discount/Model.lean
expect 1 "model and real code differ" "changed model"

again; perl -0pi -e 's/(theorem discount_le_cap \(.*?:= by\n).*?\n\n/$1  sorry\n\n/s' lean-check/lean/Checks/Discount/Spec.lean
grep -q sorry lean-check/lean/Checks/Discount/Spec.lean
expect 1 "audit of discount_le_cap is not clean" "sorry"

again; sed -i.bak 's/(hCap : 0 ≤ capCents)/(hCap : 1 ≤ capCents)/' lean-check/lean/Checks/Discount/Spec.lean
expect 1 "claim discount_le_cap changed after approval" "statement edited after approval"

again; node -e '
const fs = require("fs"); const p = "lean-check/manifest.json"; const m = JSON.parse(fs.readFileSync(p, "utf8"));
m.targets.discount.wrong["same-cap"] = ["node", "lean-check/discount/real.ts", "same-cap"]; fs.writeFileSync(p, JSON.stringify(m));'
perl -0pi -e 's/\n\};\n$/\n  "same-cap": (priceCents, percent, capCents) => {\n    if (priceCents <= 0 || percent <= 0) return 0;\n    const raw = Math.floor((priceCents * percent + 50) \/ 100);\n    return raw >= capCents ? capCents : raw;\n  },\n};\n/' lean-check/discount/wrong.ts
grep -q same-cap lean-check/discount/wrong.ts
expect 1 "wrong version same-cap survived" "wrong version the comparison cannot tell apart"
echo PASS
