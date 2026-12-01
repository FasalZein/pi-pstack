// Pure parts of lean-check: hashing, reading Lean claims, comparing JSON outputs, the manifest and the exit rules.
import { createHash } from "node:crypto";

export const FORMAT = { format: "lean-check", version: 1 } as const;

/** A usage or setup error: exit 2. The message names the operation and the bad value. */
export class SetupError extends Error {}

export const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** Lines from..to (1-based, inclusive) without line endings, or undefined when the range is not inside the text. */
export function sliceLines(text: string, from: number, to: number): string | undefined {
  const lines = text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  if (text.endsWith("\n")) lines.pop();
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > lines.length) return undefined;
  return lines.slice(from - 1, to).join("\n");
}

export function hashLines(text: string, from: number, to: number): string | undefined {
  const slice = sliceLines(text, from, to);
  return slice === undefined ? undefined : sha256(slice);
}

const fold = (s: string) => s.replace(/\s+/g, " ").trim();

export type Theorem = { name: string; sentence: string | undefined; statement: string; line: number };

/** Replaces comments and string literals with spaces (keeping line breaks), so that brackets and keywords inside them are not read. */
function blank(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    if (src.startsWith("--", i)) {
      while (i < src.length && src[i] !== "\n") { out += " "; i++; }
    } else if (src.startsWith("/-", i)) {
      let depth = 0;
      do {
        if (src.startsWith("/-", i)) { depth++; out += "  "; i += 2; }
        else if (src.startsWith("-/", i)) { depth--; out += "  "; i += 2; }
        else { out += src[i] === "\n" ? "\n" : " "; i++; }
      } while (depth > 0 && i < src.length);
    } else if (src[i] === '"') {
      out += " "; i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\") { out += " "; i++; }
        out += src[i] === "\n" ? "\n" : " "; i++;
      }
      out += " "; i++;
    } else { out += src[i]; i++; }
  }
  return out;
}

/** Reads every `theorem` in a Lean file: its name, the doc comment just above it, and its statement up to the first `:=` outside brackets. */
export function readTheorems(src: string): Theorem[] {
  const clean = blank(src);
  const found: Theorem[] = [];
  const head = /(^|[\s\]])theorem\s+([^\s:({\[⦃]+)/g;
  for (let m = head.exec(clean); m; m = head.exec(clean)) {
    const name = m[2];
    const start = m.index + m[0].length;
    let depth = 0;
    let end = -1;
    for (let i = start; i < clean.length; i++) {
      const c = clean[i];
      if ("([{⦃⟨".includes(c)) depth++;
      else if (")]}⦄⟩".includes(c)) depth--;
      else if (depth === 0 && c === ":" && clean[i + 1] === "=") { end = i; break; }
    }
    if (end < 0) throw new SetupError(`read theorem ${name}: no ":=" after its statement`);
    const statement = fold(src.slice(start, end));
    // The doc comment: the last /-- ... -/ that ends right before the keyword and its modifiers.
    const before = src.slice(0, m.index + m[1].length);
    const open = before.lastIndexOf("/--");
    const doc = open < 0 ? null : before.slice(open).match(/^\/--([\s\S]*?)-\/\s*(?:@\[[^\]]*\]\s*)?(?:(?:private|protected|noncomputable)\s+)*$/);
    const line = src.slice(0, m.index + m[1].length).split("\n").length;
    found.push({ name, sentence: doc ? fold(doc[1]) : undefined, statement, line });
    head.lastIndex = end;
  }
  return found;
}

export const isCompanion = (name: string) => /_(witness|rejects)$/.test(name);
export const shortName = (name: string) => name.split(".").pop() as string;

export const statementHash = (t: Theorem) => sha256(`${fold(t.sentence ?? "")}\n${fold(t.statement)}`);

export type Approval = "approved" | "changed" | "awaiting";
export function approvalOf(t: Theorem, approved: Record<string, string>): Approval {
  const recorded = approved[shortName(t.name)];
  if (recorded === undefined) return "awaiting";
  return recorded === statementHash(t) ? "approved" : "changed";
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
export type Target = {
  rule: string;
  source: { file: string; from: number; to: number; sha256?: string };
  spec: string;
  generator: Command;
  real: Command;
  model: Command;
  wrong: Record<string, Command>;
  approved: Record<string, string>;
};
export type Manifest = { format: "lean-check"; version: 1; targets: Record<string, Target> };

const isCommand = (v: unknown): v is Command => Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "string" && s !== "");

/** Validates a parsed manifest. Every problem is a setup error naming the field and its value. */
export function checkManifest(raw: unknown): Manifest {
  const bad = (field: string, value: unknown): never => {
    throw new SetupError(`read lean-check/manifest.json: bad ${field}: ${JSON.stringify(value)}`);
  };
  if (!raw || typeof raw !== "object") bad("manifest", raw);
  const m = raw as Record<string, unknown>;
  if (m.format !== FORMAT.format) bad("format", m.format);
  if (m.version !== FORMAT.version) bad("version", m.version);
  if (!m.targets || typeof m.targets !== "object" || Array.isArray(m.targets)) bad("targets", m.targets);
  for (const [name, t] of Object.entries(m.targets as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) bad("target name", name);
    if (!t || typeof t !== "object") bad(`targets.${name}`, t);
    const x = t as Record<string, unknown>;
    if (typeof x.rule !== "string" || x.rule.trim() === "") bad(`targets.${name}.rule`, x.rule);
    const s = x.source as Record<string, unknown> | undefined;
    if (!s || typeof s.file !== "string" || !Number.isInteger(s.from) || !Number.isInteger(s.to) || (s.from as number) < 1 || (s.to as number) < (s.from as number))
      bad(`targets.${name}.source`, s);
    if (s!.sha256 !== undefined && (typeof s!.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(s!.sha256))) bad(`targets.${name}.source.sha256`, s!.sha256);
    if (typeof x.spec !== "string" || !x.spec.endsWith(".lean")) bad(`targets.${name}.spec`, x.spec);
    for (const f of ["generator", "real", "model"]) if (!isCommand(x[f])) bad(`targets.${name}.${f}`, x[f]);
    const w = x.wrong as Record<string, unknown> | undefined;
    if (!w || typeof w !== "object" || Array.isArray(w) || Object.keys(w).length === 0) bad(`targets.${name}.wrong`, w);
    for (const [k, c] of Object.entries(w!)) if (!isCommand(c)) bad(`targets.${name}.wrong.${k}`, c);
    if (x.approved === undefined) x.approved = {};
    const a = x.approved as Record<string, unknown>;
    if (typeof a !== "object" || Array.isArray(a)) bad(`targets.${name}.approved`, a);
    for (const [k, h] of Object.entries(a)) if (typeof h !== "string" || !/^[0-9a-f]{64}$/.test(h)) bad(`targets.${name}.approved.${k}`, h);
  }
  return raw as Manifest;
}
