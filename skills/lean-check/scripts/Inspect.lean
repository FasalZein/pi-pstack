import Lean

/-! lean-check's view of a target, from what Lean elaborated. Run in the target's Lean package with
`lake env lean --run Inspect.lean SPEC-MODULE RUNNER-MODULE WRONG-MODULE MODEL-FUNCTION`; prints one JSON object. -/
open Lean Meta

def isCompanionName (n : Name) : Bool :=
  match n with
  | .str _ s => s.endsWith "_witness" || s.endsWith "_rejects"
  | _ => false

def moduleOf (env : Environment) (n : Name) : Option Name :=
  (env.getModuleIdxFor? n).map fun i => env.header.moduleNames[i.toNat]!

def ppWith (opts : Options) (e : Expr) : MetaM String := do
  let fmt ← withOptions (fun _ => opts) (PrettyPrinter.ppExpr (← instantiateMVars e))
  return fmt.pretty 1000000

def readerOpts : Options := Std.Format.format.width.set {} 1000000
/-- Every instance, implicit argument, universe and full name shown, no notation: what the claim means. -/
def explicitOpts : Options :=
  let o := pp.explicit.set readerOpts true
  let o := pp.fullNames.set o true
  let o := pp.universes.set o true
  let o := pp.notation.set o false
  let o := pp.funBinderTypes.set o true
  pp.proofs.set o true

/-- The witness statement Lean derives from a claim: values for its variables that satisfy all its hypotheses. -/
def expectedWitness (ty : Expr) : MetaM (Option Expr) :=
  forallTelescope ty fun xs _ => do
    let mut vars := #[]
    let mut hyps := #[]
    for x in xs do
      if ← isProp (← inferType x) then hyps := hyps.push x else vars := vars.push x
    if hyps.isEmpty then return none
    let mut body := mkAndN (← hyps.toList.mapM inferType)
    for v in vars.reverse do
      body ← mkAppM ``Exists #[← mkLambdaFVars #[v] body]
    -- A hypothesis that names another hypothesis cannot be stated this way.
    if body.hasFVar then throwError "a hypothesis depends on another hypothesis"
    return some body

def reach (env : Environment) (inPkg : Name → Bool) (starts : Array Name) : NameSet := Id.run do
  let mut seen : NameSet := {}
  let mut todo := starts.toList
  while !todo.isEmpty do
    match todo with
    | [] => break
    | n :: rest =>
      todo := rest
      if seen.contains n || !inPkg n then continue
      seen := seen.insert n
      if let some ci := env.find? n then
        let used := ci.type.getUsedConstants ++ (ci.value?.map (·.getUsedConstants) |>.getD #[])
        todo := used.toList ++ todo
  return seen

def badKind (env : Environment) (n : Name) : Option String :=
  match env.find? n with
  | none => none
  | some ci =>
    if ci.isUnsafe then some "unsafe"
    else if (Compiler.getImplementedBy? env n).isSome then some "implemented_by (or partial)"
    else if isExtern env n then some "extern"
    else if ci matches .opaqueInfo _ then some "opaque (or partial)"
    else none

unsafe def main (args : List String) : IO UInt32 := do
  let [specS, runnerS, wrongS, modelS] := args
    | IO.eprintln "usage: Inspect SPEC-MODULE RUNNER-MODULE WRONG-MODULE MODEL-FUNCTION"; return 2
  let spec := specS.toName
  let runner := runnerS.toName
  let wrong := wrongS.toName
  let model := modelS.toName
  initSearchPath (← findSysroot)
  -- Notation and pretty-printer extensions load only with initializers on.
  enableInitializersExecution
  let env ← importModules #[{ module := spec }, { module := runner }, { module := wrong }] {} (loadExts := true)
  if !env.contains model then
    IO.eprintln s!"Inspect: model function {model} not found"; return 2
  let roots : List Name := [spec.getRoot, runner.getRoot, wrong.getRoot]
  let inPkg := fun n => match moduleOf env n with | some m => roots.contains m.getRoot | none => false
  let ctx : Core.Context := { fileName := "<lean-check>", fileMap := default }
  let run {α} (x : MetaM α) : IO α := do
    let (a, _) ← (x.run' {} {}).toIO ctx { env }
    return a
  -- Theorems of the spec module, in declaration order.
  let mut thms : Array (Name × ConstantInfo) := #[]
  for (n, ci) in env.constants.map₁.toList do
    if moduleOf env n == some spec && ci matches .thmInfo _ && !n.isInternal then
      thms := thms.push (n, ci)
  let pos ← thms.mapM fun (n, _) => do
    let r ← run (findDeclarationRanges? n)
    return r.map (·.range.pos.line) |>.getD 0
  let order := (List.range thms.size).toArray.qsort fun i j => pos[i]! < pos[j]!
  let wrongFns := env.constants.map₁.toList.filterMap fun (n, ci) =>
    if moduleOf env n == some wrong && ci matches .defnInfo _ && !n.isInternal then some n else none
  let byName : Std.HashMap Name ConstantInfo := thms.foldl (fun m (n, ci) => m.insert n ci) {}
  let mut out : Array Json := #[]
  let mut reachStarts : Array Name := #[]
  for i in order do
    let (n, ci) := thms[i]!
    let doc ← findDocString? env n (includeBuiltin := false)
    let statement ← run (ppWith readerOpts ci.type)
    let explicitS ← run (ppWith explicitOpts ci.type)
    let mut fields : List (String × Json) :=
      [("name", toJson n.toString), ("line", toJson pos[i]!), ("doc", toJson (doc.map fun d => d.trimAscii.toString)),
       ("statement", toJson statement), ("explicit", toJson explicitS), ("claim", toJson !isCompanionName n)]
    if !isCompanionName n then
      reachStarts := reachStarts.push n
      fields := fields ++ [("mentionsModel", toJson (ci.type.getUsedConstants.contains model))]
      -- Witness: derived, compared exactly with the companion.
      let w ← run (do
        match ← expectedWitness ci.type with
        | none => return Json.mkObj [("needed", false)]
        | some e =>
          let shown ← ppWith readerOpts e
          let wn := n.appendAfter "_witness"
          let found := byName.get? wn
          let ok := match found with | some c => c.type.consumeMData == e | none => false
          return Json.mkObj [("needed", true), ("name", toJson wn.toString), ("expected", toJson shown),
            ("present", toJson found.isSome), ("matches", toJson ok)])
      fields := fields ++ [("witness", w)]
      -- Rejects: not the claim, with the model function replaced by one function of the Wrong module.
      let rn := n.appendAfter "_rejects"
      let found := byName.get? rn
      let hits := wrongFns.filter fun f =>
        let replaced := ci.type.replace fun e => if e.isConstOf model then some (mkConst f) else none
        match found with | some c => c.type.consumeMData == mkNot replaced | none => false
      let expected ← run (ppWith readerOpts (mkNot (ci.type.replace fun e => if e.isConstOf model then some (mkConst (wrongFns.headD `Wrong.fn)) else none)))
      fields := fields ++ [("rejects", Json.mkObj [("name", toJson rn.toString), ("expected", toJson expected),
        ("present", toJson found.isSome), ("matches", toJson !hits.isEmpty), ("wrong", toJson (hits.map (·.toString)))])]
    out := out.push (Json.mkObj fields)
  let mainName := `main
  let mainInRunner := moduleOf env mainName == some runner
  let fromMain := reach env inPkg #[mainName]
  let fromClaims := reach env inPkg reachStarts
  let bad := (fromMain.toList ++ fromClaims.toList).eraseDups.filterMap fun n =>
    (badKind env n).map fun k => Json.mkObj [("name", toJson n.toString), ("kind", toJson k)]
  IO.println (Json.mkObj [
    ("format", toJson "lean-check-inspect"), ("version", toJson 1),
    ("theorems", Json.arr out), ("wrongFunctions", toJson (wrongFns.map (·.toString))),
    ("runner", Json.mkObj [("mainInModule", toJson mainInRunner), ("reachesModel", toJson (fromMain.contains model))]),
    ("unsafe", Json.arr bad.toArray)]).compress
  return 0
