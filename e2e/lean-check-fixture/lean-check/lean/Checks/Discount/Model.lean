/-! Model of `discountCents` in src/discount.ts, lines 4 to 10. Integers, because cents are whole numbers. -/
namespace Checks.Discount

def discountCents (priceCents percent capCents : Int) : Int :=
  if priceCents ≤ 0 ∨ percent ≤ 0 then
    0
  else
    let raw := (priceCents * percent + 50) / 100
    if raw > capCents then capCents else raw

end Checks.Discount
