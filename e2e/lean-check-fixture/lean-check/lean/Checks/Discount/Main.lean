import Lean.Data.Json
import Checks.Discount.Model

/-! Model runner: one JSON input [priceCents, percent, capCents] per line on standard input, one JSON output per line. -/
open Lean

def runLine (line : String) : Except String Json := do
  let j ← Json.parse line
  let arr ← j.getArr?
  if arr.size != 3 then throw s!"expected 3 numbers, got {line}"
  let p ← arr[0]!.getInt?
  let q ← arr[1]!.getInt?
  let c ← arr[2]!.getInt?
  return toJson (Checks.Discount.discountCents p q c)

partial def loop (stdin : IO.FS.Stream) (stdout : IO.FS.Stream) : IO UInt32 := do
  let line ← stdin.getLine
  if line.isEmpty then return 0
  let line := line.trimAsciiEnd.toString
  if line.isEmpty then loop stdin stdout
  else
    match runLine line with
    | .ok out => stdout.putStrLn out.compress; loop stdin stdout
    | .error e => IO.eprintln s!"discount-model: {e}"; return 1

def main : IO UInt32 := do
  loop (← IO.getStdin) (← IO.getStdout)
