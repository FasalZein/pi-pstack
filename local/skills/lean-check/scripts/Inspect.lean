import Lean

/-! lean-check's view of a target, from what Lean elaborated. Run in the target's Lean package with
`lake env lean --run Inspect.lean SPEC-MODULE RUNNER-MODULE WRONG-MODULE MODEL-FUNCTION [WRONG-FUNCTION...]`; prints one JSON
object. The wrong functions are the Lean functions that the manifest's `wrong` entries name. -/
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
    if body.hasFVar then throwError "a hypothesis names another hypothesis, so no witness ∃ vars, H1 ∧ H2 … can be derived"
    return some body

/-- Modules of the Lean toolchain. Every other constant (the package's libraries, its dependencies) is walked. -/
def toolchainRoots : List Name := [`Init, `Std, `Lean, `Lake]

def notToolchain (env : Environment) (n : Name) : Bool :=
  match moduleOf env n with
  | some m => !toolchainRoots.contains m.getRoot
  | none => false

/-- Constants the type or value of a constant names, plus an inductive type's constructors. -/
def usedBy (ci : ConstantInfo) : Array Name :=
  let used := ci.type.getUsedConstants ++ (ci.value?.map (·.getUsedConstants) |>.getD #[])
  match ci with
  | .inductInfo v => used ++ v.ctors.toArray
  | _ => used

/-- Every non-toolchain constant reached from `starts`, never entering `stop` and never a theorem's proof. -/
def reach (env : Environment) (starts : Array Name) (stop : Name → Bool := fun _ => false) : NameSet := Id.run do
  let mut seen : NameSet := {}
  let mut todo := starts.toList
  while !todo.isEmpty do
    match todo with
    | [] => break
    | n :: rest =>
      todo := rest
      if seen.contains n || !notToolchain env n then continue
      seen := seen.insert n
      if stop n then continue
      if let some ci := env.find? n then
        let used := match ci with
          | .thmInfo _ => ci.type.getUsedConstants
          | _ => usedBy ci
        todo := used.toList ++ todo
  return seen

/-- The definitions a claim's statement reaches (not the model function, which compare ties to the real code), as
text for the approval hash: a changed helper, abbrev or instance changes what an approved claim means. -/
def definitionsText (env : Environment) (model : Name) (ty : Expr) : String := Id.run do
  let names := (reach env ty.getUsedConstants (· == model)).toList.filter (· != model)
  let names := names.toArray.qsort (fun a b => a.toString < b.toString)
  let mut parts : Array String := #[]
  for n in names do
    if let some ci := env.find? n then
      let value := match ci with
        | .thmInfo _ => ""
        | _ => (ci.value?.map fun v => s!" := {v}").getD ""
      parts := parts.push s!"{n} : {ci.type}{value}"
  return "\n".intercalate parts.toList

def badKind (env : Environment) (n : Name) : Option String :=
  match env.find? n with
  | none => none
  | some ci =>
    if ci.isUnsafe then some "unsafe"
    else if (Compiler.getImplementedBy? env n).isSome then some "implemented_by (or partial)"
    else if isExtern env n then some "extern"
    else if ci matches .opaqueInfo _ then some "opaque (or partial)"
    else none

/-- The name a reader wrote: a private theorem without its `_private` prefix. -/
def userName (n : Name) : Name := (privateToUserName? n).getD n

unsafe def main (args : List String) : IO UInt32 := do
  let specS :: runnerS :: wrongS :: modelS :: mapped := args
    | IO.eprintln "usage: Inspect SPEC-MODULE RUNNER-MODULE WRONG-MODULE MODEL-FUNCTION [WRONG-FUNCTION...]"; return 2
  let spec := specS.toName
  let runner := runnerS.toName
  let wrong := wrongS.toName
  let model := modelS.toName
  let mappedNames := mapped.map String.toName
  initSearchPath (← findSysroot)
  -- Notation and pretty-printer extensions load only with initializers on.
  enableInitializersExecution
  let env ← importModules #[{ module := spec }, { module := runner }, { module := wrong }] {} (loadExts := true)
  if !env.contains model then
    IO.eprintln s!"Inspect: model function {model} not found"; return 2
  let ctx : Core.Context := { fileName := "<lean-check>", fileMap := default }
  let run {α} (x : MetaM α) : IO α := do
    let (a, _) ← (x.run' {} {}).toIO ctx { env }
    return a
  -- Theorems declared in the spec module, private and `_`-named ones too, in declaration order. A theorem Lean made
  -- itself (an equation lemma, an abstracted proof) has no declaration range of its own and is left out.
  let mut thms : Array (Name × ConstantInfo × Nat) := #[]
  for (n, ci) in env.constants.map₁.toList do
    if moduleOf env n == some spec && ci matches .thmInfo _ then
      if let some r ← run (findDeclarationRangesCore? n) then
        thms := thms.push (n, ci, r.range.pos.line)
  thms := thms.qsort fun a b => a.2.2 < b.2.2
  -- The wrong versions T_rejects may use: the functions the manifest maps, when the wrong module defines them.
  let wrongFns := mappedNames.filter fun f => moduleOf env f == some wrong && (env.find? f matches some (.defnInfo _))
  let wrongMissing := mappedNames.filter fun f => !wrongFns.contains f
  let byName : Std.HashMap Name ConstantInfo := thms.foldl (fun m (n, ci, _) => m.insert (userName n) ci) {}
  let mut out : Array Json := #[]
  let mut reachStarts : Array Name := #[]
  for (n0, ci, line) in thms do
    let n := userName n0
    let doc ← findDocString? env n0 (includeBuiltin := false)
    let statement ← run (ppWith readerOpts ci.type)
    let explicitS ← run (ppWith explicitOpts ci.type)
    let isClaim := !isCompanionName n
    let explicitS := if isClaim then
        match definitionsText env model ci.type with
        | "" => explicitS
        | defs => explicitS ++ "\n" ++ defs
      else explicitS
    let mut fields : List (String × Json) :=
      [("name", toJson n.toString), ("line", toJson line), ("doc", toJson (doc.map fun d => d.trimAscii.toString)),
       ("statement", toJson statement), ("explicit", toJson explicitS), ("claim", toJson isClaim)]
    if isClaim then
      reachStarts := reachStarts.push n0
      fields := fields ++ [("mentionsModel", toJson (ci.type.getUsedConstants.contains model))]
      -- Witness: derived, compared exactly with the companion.
      let w ← try
          run (do
            match ← expectedWitness ci.type with
            | none => return Json.mkObj [("needed", false)]
            | some e =>
              let shown ← ppWith readerOpts e
              let wn := n.appendAfter "_witness"
              let found := byName.get? wn
              let ok := match found with | some c => c.type.consumeMData == e | none => false
              return Json.mkObj [("needed", true), ("name", toJson wn.toString), ("expected", toJson shown),
                ("present", toJson found.isSome), ("matches", toJson ok)])
        catch e =>
          IO.eprintln s!"Inspect: derive the witness statement of claim {n}: {e}"; return 2
      fields := fields ++ [("witness", w)]
      -- Rejects: not the claim, with the model function replaced by one mapped function of the wrong module.
      let rn := n.appendAfter "_rejects"
      let found := byName.get? rn
      let hits := wrongFns.filter fun f =>
        let replaced := ci.type.replace fun e => if e.isConstOf model then some (mkConst f) else none
        match found with | some c => c.type.consumeMData == mkNot replaced | none => false
      let expected ← run (ppWith readerOpts (mkNot (ci.type.replace fun e => if e.isConstOf model then some (mkConst (wrongFns.headD `Wrong.fn)) else none)))
      fields := fields ++ [("rejects", Json.mkObj [("name", toJson rn.toString), ("expected", toJson expected),
        ("present", toJson found.isSome), ("matches", toJson !hits.isEmpty), ("wrong", toJson (hits.map (·.toString)))])]
    out := out.push (Json.mkObj fields)
  let fromMain := reach env #[`main]
  let fromClaims := reach env reachStarts
  let bad := (fromMain.toList ++ fromClaims.toList).eraseDups.filterMap fun n =>
    (badKind env n).map fun k => Json.mkObj [("name", toJson (userName n).toString), ("kind", toJson k)]
  IO.println (Json.mkObj [
    ("format", toJson "lean-check-inspect"), ("version", toJson 2),
    ("theorems", Json.arr out), ("wrongFunctions", toJson (wrongFns.map (·.toString))),
    ("wrongMissing", toJson (wrongMissing.map (·.toString))),
    ("unsafe", Json.arr bad.toArray)]).compress
  return 0
