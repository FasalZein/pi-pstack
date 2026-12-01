// lean-check: tie a Lean model and its claims to one pure function of a project. Layout: ../references/layout.md
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  approvalOf, checkManifest, compareOutputs, type Command, type Difference, exitCode, hashLines, isCompanion,
  type Manifest, type Outcome, outputLines, SetupError, shortName, statementHash, type Target, type Theorem, readTheorems,
} from "./core.ts";

const LEAN_VERSION = "4.34.1";
const SHOWN_DIFFERENCES = 5;
const root = process.cwd();
const manifestPath = join(root, "lean-check", "manifest.json");
const statechart = resolve(dirname(fileURLToPath(import.meta.url)), "../../statechart/scripts/statechart");

type Item = { outcome: Outcome; text: string };
const ok = (text: string): Item => ({ outcome: "ok", text });
const finding = (text: string): Item => ({ outcome: "finding", text });

function loadManifest(): Manifest {
  if (!existsSync(manifestPath)) throw new SetupError(`read manifest: no lean-check/manifest.json in ${root}`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (e) {
    throw new SetupError(`read lean-check/manifest.json: not JSON: ${(e as Error).message}`);
  }
  return checkManifest(raw);
}
const saveManifest = (m: Manifest) => writeFileSync(manifestPath, `${JSON.stringify(m, null, 2)}\n`);

function targetOf(m: Manifest, name: string | undefined, op: string): Target {
  if (!name) throw new SetupError(`${op}: missing TARGET`);
  const t = m.targets[name];
  if (!t) throw new SetupError(`${op}: unknown target ${JSON.stringify(name)} (known: ${Object.keys(m.targets).join(", ") || "none"})`);
  return t;
}

function readFile(rel: string, op: string): string {
  const p = join(root, rel);
  if (!existsSync(p)) throw new SetupError(`${op}: file not found: ${rel}`);
  return readFileSync(p, "utf8");
}

/** Runs a project command; a missing command, a signal or a non-zero exit stops the tool. */
function run(cmd: Command, who: string, input?: string, cwd = root): string {
  const res = spawnSync(cmd[0], cmd.slice(1), { cwd, input: input ?? "", encoding: "utf8", maxBuffer: 1 << 30 });
  if (res.error) {
    const code = (res.error as NodeJS.ErrnoException).code;
    throw new SetupError(code === "ENOENT" ? `run ${who}: command not found: ${cmd[0]}` : `run ${who}: ${res.error.message}`);
  }
  if (res.status !== 0) {
    const tail = (res.stderr || res.stdout || "").trim().split("\n").slice(-20).join("\n");
    throw new SetupError(`run ${who}: ${JSON.stringify(cmd)} ${res.signal ? `killed by ${res.signal}` : `exited ${res.status}`}${tail ? `:\n${tail}` : ""}`);
  }
  return res.stdout;
}

// ---- drift and pin

function drift(name: string, t: Target): Item {
  const where = `${t.source.file}:${t.source.from}-${t.source.to}`;
  if (!t.source.sha256) return finding(`${name}: source lines ${where} are not pinned (run pin ${name})`);
  const p = join(root, t.source.file);
  if (!existsSync(p)) return finding(`${name}: source file ${t.source.file} is gone`);
  const now = hashLines(readFileSync(p, "utf8"), t.source.from, t.source.to);
  if (now !== t.source.sha256) return finding(`${name}: source lines ${where} changed since pin`);
  return ok(`source lines ${where} unchanged`);
}

function pin(m: Manifest, name: string) {
  const t = m.targets[name];
  const h = hashLines(readFile(t.source.file, "pin"), t.source.from, t.source.to);
  if (!h) throw new SetupError(`pin: lines ${t.source.from}-${t.source.to} are not inside ${t.source.file}`);
  t.source.sha256 = h;
  saveManifest(m);
  console.log(`pinned ${name}: ${t.source.file}:${t.source.from}-${t.source.to} sha256 ${h}`);
}

// ---- compare

function showDiffs(diffs: Difference[], realLabel: string): string {
  return diffs.slice(0, SHOWN_DIFFERENCES)
    .map((d) => `    case ${d.index + 1}: input ${d.input}\n      ${realLabel}: ${d.real}\n      model: ${d.model}`).join("\n");
}

function compare(name: string, t: Target): Item[] {
  const inputs = outputLines(run(t.generator, `${name} generator`));
  if (inputs.length === 0) throw new SetupError(`run ${name} generator: printed no inputs`);
  for (const [i, line] of inputs.entries()) {
    try { JSON.parse(line); } catch { throw new SetupError(`${name} generator: line ${i + 1} is not JSON: ${JSON.stringify(line.slice(0, 200))}`); }
  }
  const stdin = `${inputs.join("\n")}\n`;
  const modelLines = outputLines(run(t.model, `${name} model`, stdin));
  const realLines = outputLines(run(t.real, `${name} real code`, stdin));
  const items: Item[] = [];
  const diffs = compareOutputs(inputs, realLines, modelLines, `${name} real code`, `${name} model`);
  items.push(diffs.length === 0
    ? ok(`compare: ${inputs.length} cases, no difference`)
    : finding(`${name}: model and real code differ on ${diffs.length} of ${inputs.length} cases\n${showDiffs(diffs, "real")}`));
  for (const [wname, cmd] of Object.entries(t.wrong)) {
    const wrongLines = outputLines(run(cmd, `${name} wrong version ${wname}`, stdin));
    const wd = compareOutputs(inputs, wrongLines, modelLines, `${name} wrong version ${wname}`, `${name} model`);
    items.push(wd.length > 0
      ? ok(`wrong version ${wname}: ${wd.length} of ${inputs.length} cases differ`)
      : finding(`${name}: wrong version ${wname} survived: no case tells it from the model`));
  }
  return items;
}

// ---- statements

function theoremsOf(t: Target, op: string): Theorem[] {
  return readTheorems(readFile(t.spec, op));
}
const claimsOf = (ths: Theorem[]) => ths.filter((x) => !isCompanion(shortName(x.name)));

function statementItems(name: string, t: Target): Item[] {
  const ths = theoremsOf(t, "statements");
  const claims = claimsOf(ths);
  if (claims.length === 0) return [finding(`${name}: ${t.spec} holds no claim`)];
  const names = new Set(ths.map((x) => shortName(x.name)));
  const items: Item[] = [];
  for (const c of claims) {
    const s = shortName(c.name);
    const a = approvalOf(c, t.approved);
    if (!c.sentence) items.push(finding(`${name}: claim ${s} has no sentence (doc comment)`));
    if (a === "approved") items.push(ok(`claim ${s}: approved`));
    else if (a === "changed") items.push(finding(`${name}: claim ${s} changed after approval`));
    else items.push(finding(`${name}: claim ${s} is awaiting approval`));
    for (const k of ["witness", "rejects"]) {
      if (!names.has(`${s}_${k}`)) items.push(finding(`${name}: claim ${s} has no companion ${s}_${k}`));
    }
  }
  return items;
}

// ---- audit

function requireLean() {
  for (const tool of ["lean", "lake"]) {
    const res = spawnSync(tool, ["--version"], { encoding: "utf8" });
    if (res.error) throw new SetupError(`find Lean: ${tool} is not on PATH (lean-check needs Lean v${LEAN_VERSION})`);
    if (!res.stdout.includes(LEAN_VERSION)) throw new SetupError(`find Lean: ${tool} --version says ${JSON.stringify(res.stdout.trim())}, lean-check needs v${LEAN_VERSION}`);
  }
}

function audit(name: string, t: Target): Item[] {
  if (!existsSync(statechart)) throw new SetupError(`audit: statechart not found at ${statechart}`);
  const ths = theoremsOf(t, "audit");
  const outDir = join(root, "lean-check", "audit", name);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const verdicts: Record<string, { verdict: string; detail: string }> = {};
  const items: Item[] = [];
  for (const th of ths) {
    const s = shortName(th.name);
    const tmp = mkdtempSync(join(tmpdir(), "lean-check-audit-"));
    try {
      const res = spawnSync(statechart, [join(root, t.spec), th.name, "--out", tmp], { cwd: root, encoding: "utf8", maxBuffer: 1 << 30 });
      const keep = join(outDir, s);
      mkdirSync(keep, { recursive: true });
      for (const f of ["lemmas.mmd", "proof.mmd", "report.md"]) if (existsSync(join(tmp, f))) copyFileSync(join(tmp, f), join(keep, f));
      const report = existsSync(join(tmp, "report.md")) ? readFileSync(join(tmp, "report.md"), "utf8") : "";
      // statechart's report.md: a "# theorem" heading, then the verdict sentence.
      const verdictLine = report.split("\n").map((l) => l.trim()).find((l) => l !== "" && !l.startsWith("#")) ?? "";
      if (res.status === 0) {
        verdicts[s] = { verdict: "clean", detail: verdictLine };
        items.push(ok(`audit ${s}: clean`));
      } else if (res.status === 1) {
        verdicts[s] = { verdict: "finding", detail: verdictLine };
        items.push(finding(`${name}: audit of ${s} is not clean: ${verdictLine || "see report.md"} (lean-check/audit/${name}/${s}/report.md)`));
      } else {
        const detail = (res.error?.message ?? (res.stderr || res.stdout)).trim().split("\n").slice(-10).join("\n");
        verdicts[s] = { verdict: "error", detail };
        items.push({ outcome: "error", text: `${name}: audit of ${s} failed (statechart exit ${res.status}): ${detail}` });
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  writeFileSync(join(outDir, "verdicts.json"), `${JSON.stringify({ format: "lean-check-audit", version: 1, theorems: verdicts }, null, 2)}\n`);
  return items;
}

// ---- check

function build(): Item {
  const res = spawnSync("lake", ["build"], { cwd: join(root, "lean-check", "lean"), encoding: "utf8", maxBuffer: 1 << 30 });
  if (res.error) throw new SetupError(`build: cannot run lake in lean-check/lean: ${res.error.message}`);
  if (res.status !== 0) {
    const tail = `${res.stdout}\n${res.stderr}`.trim().split("\n").filter((l) => /error/i.test(l)).slice(0, 15).join("\n    ");
    return finding(`Lean build failed (lake build in lean-check/lean exited ${res.status})\n    ${tail}`);
  }
  return ok("Lean package builds");
}

function printItems(items: Item[]) {
  for (const it of items) console.log(`  ${it.outcome === "ok" ? "ok     " : it.outcome === "finding" ? "FINDING" : "ERROR  "}  ${it.text.split("\n").join("\n  ")}`);
}

function finish(items: Item[], label: string): number {
  const code = exitCode(items.map((i) => i.outcome));
  const bad = items.filter((i) => i.outcome !== "ok");
  console.log(code === 0 ? `${label}: everything holds` : `${label}: ${bad.length} ${bad.length === 1 ? "problem" : "problems"}`);
  for (const b of bad) console.log(`- ${b.text.split("\n")[0]}`);
  return code;
}

function check(m: Manifest): number {
  requireLean();
  const all: Item[] = [];
  console.log("lean-check");
  const b = build();
  printItems([b]);
  all.push(b);
  for (const [name, t] of Object.entries(m.targets)) {
    console.log(`${name}: ${t.rule}`);
    const items: Item[] = [drift(name, t)];
    if (b.outcome === "ok") items.push(...compare(name, t));
    items.push(...statementItems(name, t));
    if (b.outcome === "ok") items.push(...audit(name, t));
    printItems(items);
    all.push(...items);
  }
  if (b.outcome !== "ok") console.log("The Lean package does not build: compare and audit did not run.");
  return finish(all, "check");
}

const USAGE = `usage: lean-check pin TARGET | drift | compare TARGET | statements TARGET [--json] | approve TARGET THEOREM | audit TARGET | check
Run from the project root, which holds lean-check/manifest.json.`;

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  const expect = (n: number, extra: string[] = []) => {
    const args = rest.filter((a) => !extra.includes(a));
    const unknown = args.find((a) => a.startsWith("-"));
    if (unknown) throw new SetupError(`${cmd}: unknown option ${unknown}\n${USAGE}`);
    if (args.length !== n) throw new SetupError(`${cmd}: expected ${n} argument(s), got ${JSON.stringify(args)}\n${USAGE}`);
    return args;
  };
  switch (cmd) {
    case "pin": {
      const [name] = expect(1);
      const m = loadManifest();
      targetOf(m, name, "pin");
      pin(m, name);
      return 0;
    }
    case "drift": {
      expect(0);
      const m = loadManifest();
      const items = Object.entries(m.targets).map(([n, t]) => drift(n, t));
      printItems(items);
      return finish(items, "drift");
    }
    case "compare": {
      const [name] = expect(1);
      const items = compare(name, targetOf(loadManifest(), name, "compare"));
      printItems(items);
      return finish(items, "compare");
    }
    case "statements": {
      const [name] = expect(1, ["--json"]);
      const t = targetOf(loadManifest(), name, "statements");
      const rows = claimsOf(theoremsOf(t, "statements")).map((c) => ({
        theorem: shortName(c.name), sentence: c.sentence ?? null, statement: c.statement, line: c.line, approval: approvalOf(c, t.approved),
      }));
      if (rest.includes("--json")) console.log(JSON.stringify(rows, null, 2));
      else for (const r of rows) console.log(`${r.theorem} (line ${r.line}) [${r.approval}]\n  ${r.sentence ?? "(no sentence)"}\n  ${r.statement}\n`);
      return 0;
    }
    case "approve": {
      const [name, theorem] = expect(2);
      const m = loadManifest();
      const t = targetOf(m, name, "approve");
      const th = claimsOf(theoremsOf(t, "approve")).find((x) => shortName(x.name) === theorem || x.name === theorem);
      if (!th) throw new SetupError(`approve: no claim ${JSON.stringify(theorem)} in ${t.spec}`);
      if (!th.sentence) throw new SetupError(`approve: claim ${theorem} has no sentence (doc comment) to approve`);
      t.approved[shortName(th.name)] = statementHash(th);
      saveManifest(m);
      console.log(`approved ${name} ${shortName(th.name)}: ${th.sentence}`);
      return 0;
    }
    case "audit": {
      const [name] = expect(1);
      const t = targetOf(loadManifest(), name, "audit");
      requireLean();
      const items = audit(name, t);
      printItems(items);
      console.log(`charts and reports: lean-check/audit/${name}/`);
      return finish(items, "audit");
    }
    case "check":
      expect(0);
      return check(loadManifest());
    default:
      throw new SetupError(cmd ? `unknown command ${JSON.stringify(cmd)}\n${USAGE}` : USAGE);
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  if (e instanceof SetupError) {
    console.error(`lean-check: ${e.message}`);
    process.exitCode = 2;
  } else throw e;
}
