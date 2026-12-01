/-! Wrong versions of `discountCents` (the same as lean-check/discount/wrong.ts). The companion proofs reject them. -/
namespace Checks.Discount.Wrong

/-- "no-cap": forgets the cap. -/
def noCap (priceCents percent _capCents : Int) : Int :=
  if priceCents ≤ 0 ∨ percent ≤ 0 then 0 else (priceCents * percent + 50) / 100

/-- "cap-off-by-one": hands out one cent less than the cap. -/
def capOffByOne (priceCents percent capCents : Int) : Int :=
  if priceCents ≤ 0 ∨ percent ≤ 0 then
    0
  else
    let raw := (priceCents * percent + 50) / 100
    if raw ≥ capCents then capCents - 1 else raw

end Checks.Discount.Wrong
