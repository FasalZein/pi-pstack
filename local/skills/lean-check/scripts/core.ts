// Pure parts of lean-check: hashing, reading Lean claims, comparing JSON outputs, the manifest and the exit rules.
import { createHash } from "node:crypto";

export const FORMAT = { format: "lean-check", version: 1 } as const;

/** A usage or setup error: exit 2. The message names the operation and the bad value. */
export class SetupError extends Error {}

export const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** Lines from..to (1-based, inclusive) without line endings, or undefined when the range is not inside the text. */
export function sliceLines(text: string, from: number, to: number): string | undefined {
  const lines = outputLines(text);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > lines.length) return undefined;
  return lines.slice(from - 1, to).join("\n");
}

export function hashLines(text: string, from: number, to: number): string | undefined {
  const slice = sliceLines(text, from, to);
  return slice === undefined ? undefined : sha256(slice);
}

export const fold = (s: string) => s.replace(/\s+/g, " ").trim();

export const isCompanion = (name: string) => /_(witness|rejects)$/.test(name);
export const shortName = (name: string) => name.split(".").pop() as string;

/** Statement hash (layout.md): sha256 of the folded sentence, a newline, and the folded fully explicit statement Lean printed. */
export const statementHash = (sentence: string, explicit: string) => sha256(`${fold(sentence)}\n${fold(explicit)}`);

export type ApprovalRecord = { hash: string; by: string; date: string };
export type Approval = "approved" | "changed" | "awaiting";
export function approvalOf(name: string, sentence: string, explicit: string, approved: Record<string, ApprovalRecord>): Approval {
  const recorded = approved[shortName(name)];
  if (recorded === undefined) return "awaiting";
  return recorded.hash === statementHash(sentence, explicit) ? "approved" : "changed";
}

/** Structural equality of parsed JSON: object key order does not matter, array order does. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => jsonEqual(x, b[i]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && jsonEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

/** Splits a command's output into lines; a trailing newline ends the last line rather than starting an empty one. */
export function outputLines(out: string): string[] {
  if (out === "") return [];
  const lines = out.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  if (out.endsWith("\n")) lines.pop();
  return lines;
}

export function parseLines(lines: string[], who: string): unknown[] {
  return lines.map((line, i) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new SetupError(`${who}: line ${i + 1} is not JSON: ${JSON.stringify(line.slice(0, 200))}`);
    }
  });
}

export type Difference = { index: number; input: string; real: string; model: string };

/** Compares two output streams case by case. A different number of lines is a setup error, not a difference. */
export function compareOutputs(inputs: string[], realLines: string[], modelLines: string[], realName: string, modelName: string): Difference[] {
  if (realLines.length !== inputs.length) throw new SetupError(`${realName}: printed ${realLines.length} lines for ${inputs.length} inputs`);
  if (modelLines.length !== inputs.length) throw new SetupError(`${modelName}: printed ${modelLines.length} lines for ${inputs.length} inputs`);
  const real = parseLines(realLines, realName);
  const model = parseLines(modelLines, modelName);
  const diffs: Difference[] = [];
  for (let i = 0; i < inputs.length; i++) {
    if (!jsonEqual(real[i], model[i])) diffs.push({ index: i, input: inputs[i], real: realLines[i], model: modelLines[i] });
  }
  return diffs;
}

export type Outcome = "ok" | "finding" | "error";
/** Exit rule: any error gives 2, else any finding gives 1, else 0. */
export const exitCode = (outcomes: Outcome[]): 0 | 1 | 2 =>
  outcomes.includes("error") ? 2 : outcomes.includes("finding") ? 1 : 0;

export type Command = string[];
/** A wrong version: the real-code command and the Lean function of the wrong module that must print the same. */
export type WrongVersion = { real: Command; lean: string };
export type Source = { file: string; from: number; to: number; sha256?: string };
export type Target = {
  rule: string;
  source: Source;
  spec: string;
  model: { function: string; runner: string; wrongModule: string };
  generator: Command;
  real: Command;
  wrong: Record<string, WrongVersion>;
  approved: Record<string, ApprovalRecord>;
};
export type Manifest = { format: "lean-check"; version: 1; targets: Record<string, Target> };

const isCommand = (v: unknown): v is Command => Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "string" && s !== "");
const isLeanName = (v: unknown): v is string => typeof v === "string" && /^[^\s.]+(\.[^\s.]+)*$/.test(v);
const bad = (field: string, value: unknown): never => {
  throw new SetupError(`read lean-check/manifest.json: bad ${field}: ${JSON.stringify(value)}`);
};

/** Checks the format, the version and that the target exists; returns the raw targets. */
function checkHead(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) bad("manifest", raw);
  const m = raw as Record<string, unknown>;
  if (m.format !== FORMAT.format) bad("format", m.format);
  if (m.version !== FORMAT.version) bad("version", m.version);
  if (!m.targets || typeof m.targets !== "object" || Array.isArray(m.targets)) bad("targets", m.targets);
  for (const name of Object.keys(m.targets as object)) if (!/^[A-Za-z0-9_-]+$/.test(name)) bad("target name", name);
  return m.targets as Record<string, unknown>;
}

/** Validates only a target's source: all that pin needs. */
export function checkSource(raw: unknown, name: string): Source {
  const t = checkHead(raw)[name];
  if (!t || typeof t !== "object") bad(`targets.${name}`, t);
  const s = (t as Record<string, unknown>).source as Record<string, unknown> | undefined;
  if (!s || typeof s !== "object" || typeof s.file !== "string" || s.file === "" || !Number.isInteger(s.from) || !Number.isInteger(s.to) || (s.from as number) < 1 || (s.to as number) < (s.from as number))
    bad(`targets.${name}.source`, s);
  if (s!.sha256 !== undefined && (typeof s!.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(s!.sha256))) bad(`targets.${name}.source.sha256`, s!.sha256);
  return s as unknown as Source;
}

/** Validates the format and every target's source only: all that drift needs, so it runs right after step 1. */
export function checkSources(raw: unknown): Record<string, Source> {
  const out: Record<string, Source> = {};
  for (const name of Object.keys(checkHead(raw))) out[name] = checkSource(raw, name);
  return out;
}

/** Validates a parsed manifest. Every problem is a setup error naming the field and its value. */
export function checkManifest(raw: unknown): Manifest {
  const targets = checkHead(raw);
  for (const [name, t] of Object.entries(targets)) {
    checkSource(raw, name);
    const x = t as Record<string, unknown>;
    if (typeof x.rule !== "string" || x.rule.trim() === "") bad(`targets.${name}.rule`, x.rule);
    if (typeof x.spec !== "string" || !x.spec.endsWith(".lean")) bad(`targets.${name}.spec`, x.spec);
    const mo = x.model as Record<string, unknown> | undefined;
    if (!mo || typeof mo !== "object" || Array.isArray(mo)) bad(`targets.${name}.model`, mo);
    if (!isLeanName(mo!.function)) bad(`targets.${name}.model.function`, mo!.function);
    if (typeof mo!.runner !== "string" || !/^[A-Za-z0-9_-]+$/.test(mo!.runner)) bad(`targets.${name}.model.runner`, mo!.runner);
    if (!isLeanName(mo!.wrongModule)) bad(`targets.${name}.model.wrongModule`, mo!.wrongModule);
    for (const f of ["generator", "real"]) if (!isCommand(x[f])) bad(`targets.${name}.${f}`, x[f]);
    const w = x.wrong as Record<string, unknown> | undefined;
    if (!w || typeof w !== "object" || Array.isArray(w) || Object.keys(w).length === 0) bad(`targets.${name}.wrong`, w);
    for (const [k, v] of Object.entries(w!)) {
      if (!/^[A-Za-z0-9_-]+$/.test(k)) bad(`targets.${name}.wrong name`, k);
      const e = v as Record<string, unknown> | undefined;
      if (!e || typeof e !== "object" || Array.isArray(e) || !isCommand(e.real) || !isLeanName(e.lean)) bad(`targets.${name}.wrong.${k} (want {"real": [command], "lean": "Lean.function"})`, v);
    }
    if (x.approved === undefined) x.approved = {};
    const a = x.approved as Record<string, unknown>;
    if (!a || typeof a !== "object" || Array.isArray(a)) bad(`targets.${name}.approved`, a);
    for (const [k, r] of Object.entries(a)) {
      const rec = r as Record<string, unknown>;
      if (!rec || typeof rec !== "object" || typeof rec.hash !== "string" || !/^[0-9a-f]{64}$/.test(rec.hash) || typeof rec.by !== "string" || rec.by.trim() === "" || typeof rec.date !== "string")
        bad(`targets.${name}.approved.${k}`, r);
    }
  }
  return raw as Manifest;
}

/** Lean module name of a file under lean-check/lean, e.g. lean-check/lean/Checks/A/Spec.lean -> Checks.A.Spec. */
export function moduleOfPath(rel: string): string | undefined {
  const prefix = "lean-check/lean/";
  if (!rel.startsWith(prefix) || !rel.endsWith(".lean")) return undefined;
  return rel.slice(prefix.length, -".lean".length).split("/").join(".");
}

/** The [[lean_exe]] entry of a lakefile.toml with this name: its root module and executable file name. */
export function leanExe(toml: string, name: string): { root: string; exeName: string } | undefined {
  const sections = toml.split(/^\s*\[\[?/m);
  for (const sec of sections) {
    if (!sec.startsWith("lean_exe]]")) continue;
    const get = (k: string) => sec.match(new RegExp(`^\\s*${k}\\s*=\\s*"([^"]*)"`, "m"))?.[1];
    if (get("name") !== name) continue;
    const root = get("root");
    if (!root) return undefined;
    return { root, exeName: get("exeName") ?? name };
  }
  return undefined;
}

/** Path, relative to the project root, of the Lean file of a module in lean-check/lean. */
export const pathOfModule = (mod: string) => `lean-check/lean/${mod.split(".").join("/")}.lean`;

/**
 * The model runner lean-check owns (layout.md): JSON lines in, JSON lines out, through the model function, or through the
 * Lean function of a wrong version when its name is the one argument. `check` fails when the file on disk differs.
 */
export function generateRunner(target: string, t: Pick<Target, "model" | "wrong">, specModule: string): string {
  const imports = [...new Set([specModule, t.model.wrongModule])].map((m) => `import ${m}`).join("\n");
  const arms = Object.entries(t.wrong).map(([k, w]) => `  | [${JSON.stringify(k)}] => leanCheckRun (leanCheckLine ${w.lean})`).join("\n");
  return `-- Generated by lean-check from lean-check/manifest.json (target ${target}). Do not edit: \`lean-check runner ${target}\`
-- writes this file, and \`lean-check check\` fails when it differs.
import Lean.Data.Json
${imports}

open Lean

/-- One JSON input line to one compact JSON output line, through \`f\`. -/
def leanCheckLine {α β : Type} [FromJson α] [ToJson β] (f : α → β) (line : String) : Except String String := do
  let a ← fromJson? (← Json.parse line)
  return (toJson (f a)).compress

def leanCheckRun (f : String → Except String String) : IO UInt32 := do
  let stdin ← IO.getStdin
  let stdout ← IO.getStdout
  repeat
    let line ← stdin.getLine
    if line.isEmpty then break
    let line := line.trimAsciiEnd.toString
    if line.isEmpty then continue
    match f line with
    | .ok out => stdout.putStrLn out
    | .error e => IO.eprintln s!"${t.model.runner}: {e}: {line}"; return 1
  return 0

def main (args : List String) : IO UInt32 :=
  match args with
  | [] => leanCheckRun (leanCheckLine ${t.model.function})
${arms}
  | _ => do IO.eprintln s!"${t.model.runner}: unknown wrong version {args}"; return 2
`;
}

/** Lean's version line names exactly 4.34.1 (not 4.34.10, not 4.34.1-rc1). */
export const isLeanVersion = (versionOutput: string) => /\bversion 4\.34\.1(?![0-9.\-])/.test(versionOutput);
