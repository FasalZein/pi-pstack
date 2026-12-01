import Lean.Data.Json
import Checks.Discount.Model

/-! Model runner: one JSON input [priceCents, percent, capCents] per line on standard input, one JSON output per line.
No `partial`: lean-check follows `main` to the model function, and a partial definition hides its body. -/
open Lean

def runLine (line : String) : Except String Json := do
  let j ← Json.parse line
  let arr ← j.getArr?
  if arr.size != 3 then throw s!"expected 3 numbers, got {line}"
  let p ← arr[0]!.getInt?
  let q ← arr[1]!.getInt?
  let c ← arr[2]!.getInt?
  return toJson (Checks.Discount.discountCents p q c)

def main : IO UInt32 := do
  let stdin ← IO.getStdin
  let stdout ← IO.getStdout
  repeat
    let line ← stdin.getLine
    if line.isEmpty then break
    let line := line.trimAsciiEnd.toString
    if line.isEmpty then continue
    match runLine line with
    | .ok out => stdout.putStrLn out.compress
    | .error e => IO.eprintln s!"discount-model: {e}"; return 1
  return 0
