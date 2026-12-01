import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import fc from "fast-check";
import {
  approvalOf, checkManifest, compareOutputs, exitCode, hashLines, jsonEqual, type Outcome, readTheorems, SetupError, sha256, statementHash,
} from "../skills/lean-check/scripts/core.ts";

const repo = resolve(import.meta.dir, "..");
const scripts = join(repo, "skills/lean-check/scripts");
const temps: string[] = [];
afterAll(() => { for (const t of temps) rmSync(t, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(join(tmpdir(), "lean-check-test-")); temps.push(d); return d; };

const lineArb = fc.string({ unit: fc.constantFrom("a", "b", " ", "x", "=", "é", "😀"), maxLength: 8 });

describe("hashLines (source pin)", () => {
  test("hashes exactly lines from..to joined by newline, whatever the line endings", () => {
    fc.assert(fc.property(fc.array(lineArb, { minLength: 1, maxLength: 12 }), fc.nat(), fc.nat(), fc.boolean(), (lines, a, b, crlf) => {
      const from = (a % lines.length) + 1;
      const to = from + (b % (lines.length - from + 1));
      const text = lines.join(crlf ? "\r\n" : "\n") + "\n";
      expect(hashLines(text, from, to)).toBe(sha256(lines.slice(from - 1, to).join("\n")));
    }));
  });

  test("changes when a line inside the range changes, not when one outside changes", () => {
    fc.assert(fc.property(fc.array(lineArb, { minLength: 3, maxLength: 12 }), fc.nat(), (lines, k) => {
      const from = 2, to = lines.length - 1;
      const base = hashLines(lines.join("\n"), from, to);
      const inside = [...lines]; inside[from - 1 + (k % (to - from + 1))] += "!";
      const outside = [...lines]; outside[0] += "!"; outside[lines.length - 1] += "!";
      expect(hashLines(inside.join("\n"), from, to)).not.toBe(base);
      expect(hashLines(outside.join("\n"), from, to)).toBe(base);
    }));
  });

  test("is undefined for a range outside the file", () => {
    fc.assert(fc.property(fc.array(lineArb, { minLength: 1, maxLength: 6 }), fc.nat(5), (lines, extra) => {
      const text = lines.join("\n") + "\n";
      expect(hashLines(text, 1, lines.length + 1 + extra)).toBeUndefined();
      expect(hashLines(text, 0, 1)).toBeUndefined();
    }));
  });
});

// Generated Lean claims: names, sentences and statements with nested brackets, ":=" inside brackets and arrows.
const ident = fc.stringMatching(/^[a-z][a-z0-9_]{0,8}$/).filter((s) => !/_(witness|rejects)$/.test(s) && !["by", "fun", "theorem"].includes(s));
const word = fc.constantFrom("x", "y", "0", "≤", "→", "∀", "n", ",", "+", "=", "(x : Int)", "[a, b]", "(fun z => let w := z; w)", "{ v := 1 }");
const statementArb = fc.array(word, { minLength: 1, maxLength: 8 }).map((ws) => `: ${ws.join(" ")}`);
const sentenceArb = fc.array(fc.constantFrom("The", "cap", "holds", "never", "more", "than", "price."), { minLength: 1, maxLength: 6 }).map((w) => w.join(" "));
const claimsArb = fc.uniqueArray(fc.record({ name: ident, sentence: sentenceArb, statement: statementArb }), { selector: (c) => c.name, minLength: 1, maxLength: 4 });
const leanSource = (cs: { name: string; sentence: string; statement: string }[], sep: string) =>
  `import Foo\n-- a comment with theorem fake : x := y\nnamespace N\n\n` +
  cs.map((c) => `/-- ${c.sentence} -/${sep}theorem ${c.name}${sep}${c.statement.replace(/ /g, sep)} := by\n  simp -- := here\n\n`).join("") + "end N\n";

describe("readTheorems (claims from Lean source)", () => {
  test("reads back each name, sentence and statement", () => {
    fc.assert(fc.property(claimsArb, (cs) => {
      const got = readTheorems(leanSource(cs, " "));
      expect(got.map((t) => [t.name, t.sentence, t.statement])).toEqual(cs.map((c) => [c.name, c.sentence, c.statement]));
    }));
  });

  test("statement hash ignores reformatting and changes with any word of the sentence or statement", () => {
    fc.assert(fc.property(claimsArb, (cs) => {
      const a = readTheorems(leanSource(cs, " "));
      const b = readTheorems(leanSource(cs, "\n    "));
      expect(b.map(statementHash)).toEqual(a.map(statementHash));
      const edited = readTheorems(leanSource(cs.map((c, i) => (i === 0 ? { ...c, statement: c.statement + " ∧ True" } : c)), " "));
      expect(statementHash(edited[0])).not.toBe(statementHash(a[0]));
      const reworded = readTheorems(leanSource(cs.map((c, i) => (i === 0 ? { ...c, sentence: c.sentence + " Always" } : c)), " "));
      expect(statementHash(reworded[0])).not.toBe(statementHash(a[0]));
    }));
  });

  test("a claim without a doc comment has no sentence; a statement with no := is a setup error", () => {
    expect(readTheorems("/-- first -/\ntheorem a : True := trivial\ntheorem b : True := trivial")[1].sentence).toBeUndefined();
    expect(() => readTheorems("theorem broken : True")).toThrow(SetupError);
  });

  test("approval is approved for the recorded hash, changed for another, awaiting for none", () => {
    fc.assert(fc.property(claimsArb, (cs) => {
      const [t] = readTheorems(leanSource(cs, " "));
      expect(approvalOf(t, { [t.name]: statementHash(t) })).toBe("approved");
      expect(approvalOf(t, { [t.name]: sha256("other") })).toBe("changed");
      expect(approvalOf(t, {})).toBe("awaiting");
    }));
  });
});

describe("compareOutputs (JSON lines)", () => {
  const shuffleKeys = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(shuffleKeys) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, shuffleKeys(x)])) : v;

  test("equal JSON with keys in another order and other spacing is no difference", () => {
    fc.assert(fc.property(fc.array(fc.jsonValue(), { minLength: 1, maxLength: 10 }), (vals) => {
      const inputs = vals.map((_, i) => String(i));
      const real = vals.map((v) => JSON.stringify(v));
      const model = vals.map((v) => JSON.stringify(shuffleKeys(v), null, 1).replace(/\n/g, " "));
      expect(compareOutputs(inputs, real, model, "real", "model")).toEqual([]);
    }));
  });

  test("reports exactly the cases whose values differ, with input and both outputs", () => {
    fc.assert(fc.property(fc.array(fc.integer(), { minLength: 1, maxLength: 20 }), fc.array(fc.boolean(), { minLength: 20, maxLength: 20 }), (vals, flip) => {
      const inputs = vals.map((v) => JSON.stringify([v]));
      const real = vals.map((v) => JSON.stringify(v));
      const model = vals.map((v, i) => JSON.stringify(flip[i] ? { v } : v));
      const diffs = compareOutputs(inputs, real, model, "real", "model");
      expect(diffs.map((d) => d.index)).toEqual(vals.flatMap((_, i) => (flip[i] ? [i] : [])));
      for (const d of diffs) expect([d.input, d.real, d.model]).toEqual([inputs[d.index], real[d.index], model[d.index]]);
    }));
  });

  test("a different number of lines or a non-JSON line is a setup error naming the command", () => {
    fc.assert(fc.property(fc.array(fc.integer(), { minLength: 1, maxLength: 8 }), (vals) => {
      const lines = vals.map(String);
      expect(() => compareOutputs(lines, lines.slice(1), lines, "real code", "model")).toThrow(/real code: printed/);
      expect(() => compareOutputs(lines, lines, [...lines, "1"], "real code", "model")).toThrow(/model: printed/);
      expect(() => compareOutputs(lines, lines, [...lines.slice(1), "{nope"], "real code", "model")).toThrow(/model: line \d+ is not JSON/);
    }));
  });

  // Reference: equal exactly when the texts with keys sorted at every level are equal.
  const canonical = (v: unknown): string =>
    JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
  test("jsonEqual agrees with comparing key-sorted JSON text", () => {
    fc.assert(fc.property(fc.jsonValue(), fc.jsonValue(), (a, b) => {
      expect(jsonEqual(a, b)).toBe(canonical(a) === canonical(b));
      expect(jsonEqual(a, shuffleKeys(a))).toBe(true);
      expect(jsonEqual(a, [a])).toBe(false);
    }));
  });
});

describe("exitCode", () => {
  test("2 when any error, else 1 when any finding, else 0", () => {
    fc.assert(fc.property(fc.array(fc.constantFrom<Outcome>("ok", "finding", "error")), (os) => {
      expect(exitCode(os)).toBe(os.includes("error") ? 2 : os.includes("finding") ? 1 : 0);
    }));
  });
});

describe("checkManifest", () => {
  const good = () => ({ format: "lean-check", version: 1, targets: { t: { rule: "r", source: { file: "a.ts", from: 1, to: 2 }, spec: "S.lean", generator: ["g"], real: ["r"], model: ["m"], wrong: { w: ["w"] }, approved: {} } } });
  test("accepts the documented shape and names the bad field otherwise", () => {
    expect(() => checkManifest(good())).not.toThrow();
    const cases: [(m: any) => void, RegExp][] = [
      [(m) => (m.version = 2), /bad version: 2/],
      [(m) => (m.format = "x"), /bad format/],
      [(m) => (m.targets.t.wrong = {}), /bad targets.t.wrong/],
      [(m) => (m.targets.t.real = []), /bad targets.t.real/],
      [(m) => (m.targets.t.source.to = 0), /bad targets.t.source/],
      [(m) => (m.targets.t.approved.x = "nothex"), /bad targets.t.approved.x/],
    ];
    for (const [edit, msg] of cases) {
      const m = good(); edit(m);
      expect(() => checkManifest(m)).toThrow(msg);
    }
  });
});

// ---- end to end, with stand-in project commands, a stand-in lean and lake, and a stand-in statechart

type Run = { code: number; out: string };
function project(): { dir: string; run: (...args: string[]) => Run; write: (p: string, s: string) => void } {
  const base = temp();
  // The tool finds statechart beside its own folder: copy it and put a stand-in statechart next to it.
  cpSync(scripts, join(base, "skills/lean-check/scripts"), { recursive: true });
  const write = (p: string, s: string, mode = 0o644) => { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, s); chmodSync(p, mode); };
  // Stand-in statechart: exit 1 when the spec holds sorry, else 0; writes the three files the owner reads.
  write(join(base, "skills/statechart/scripts/statechart"), `#!/bin/sh
out=$4
printf 'flowchart TD\\n' > "$out/lemmas.mmd"; printf 'flowchart TD\\n' > "$out/proof.mmd"
if grep -q sorry "$1"; then printf '# %s\\n\\nUnproven gap (sorry).\\n' "$2" > "$out/report.md"; exit 1; fi
printf '# %s\\n\\nClean.\\n' "$2" > "$out/report.md"
`, 0o755);
  const bin = join(base, "bin");
  write(join(bin, "lean"), "#!/bin/sh\necho 'Lean (version 4.34.1, stand-in)'\n", 0o755);
  write(join(bin, "lake"), "#!/bin/sh\nif [ \"$1\" = --version ]; then echo 'Lake version 5.0.0 (Lean version 4.34.1)'; exit 0; fi\nif [ -f BUILD_FAIL ]; then echo 'error: Spec.lean:3:2: type mismatch'; exit 1; fi\n", 0o755);
  const dir = join(base, "proj");
  const w = (p: string, s: string) => write(join(dir, p), s);
  w("src/f.ts", "// header\nexport const f = (x: number) => x * 2;\n// footer\n");
  w("gen.mjs", "for (let i = -3; i <= 3; i++) console.log(JSON.stringify({ x: i }));\n");
  // Runner: node runner.mjs FACTOR reads {x} lines and prints {y: x*FACTOR}.
  w("runner.mjs", "import { readFileSync } from 'node:fs';\nconst k = Number(process.argv[2]);\nfor (const l of readFileSync(0, 'utf8').split('\\n')) if (l) console.log(JSON.stringify({ y: JSON.parse(l).x * k }));\n");
  w("lean-check/lean/lakefile.toml", "name = \"x\"\n");
  w("lean-check/lean/S.lean", "/-- f doubles. -/\ntheorem f_doubles (x : Int) : 2 * x = x + x := by omega\ntheorem f_doubles_witness : True := trivial\ntheorem f_doubles_rejects : True := trivial\n");
  w("lean-check/manifest.json", JSON.stringify({ format: "lean-check", version: 1, targets: { f: {
    rule: "f doubles its input.", source: { file: "src/f.ts", from: 2, to: 2 }, spec: "lean-check/lean/S.lean",
    generator: ["node", "gen.mjs"], real: ["node", "runner.mjs", "2"], model: ["node", "runner.mjs", "2"], wrong: { triple: ["node", "runner.mjs", "3"] }, approved: {},
  } } }, null, 2));
  const run = (...args: string[]): Run => {
    const r = spawnSync(join(base, "skills/lean-check/scripts/lean-check"), args, { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    return { code: r.status ?? -1, out: r.stdout + r.stderr };
  };
  return { dir, run, write: w };
}
const editManifest = (dir: string, f: (t: any) => void) => {
  const p = join(dir, "lean-check/manifest.json");
  const m = JSON.parse(readFileSync(p, "utf8")); f(m.targets.f); writeFileSync(p, JSON.stringify(m));
};

describe("compare (end to end with stand-in commands)", () => {
  test("holds when model and real agree and every wrong version differs", () => {
    const p = project();
    const r = p.run("compare", "f");
    expect(r.out).toContain("compare: 7 cases, no difference");
    expect(r.out).toContain("wrong version triple: 6 of 7 cases differ");
    expect(r.code).toBe(0);
  });

  test("a model that differs gives exit 1 with input, real output and model output", () => {
    const p = project();
    editManifest(p.dir, (t) => (t.model = ["node", "runner.mjs", "-2"]));
    const r = p.run("compare", "f");
    expect(r.code).toBe(1);
    expect(r.out).toContain('input {"x":-3}');
    expect(r.out).toContain('real: {"y":-6}');
    expect(r.out).toContain('model: {"y":6}');
  });

  test("a wrong version that no case tells apart gives exit 1 and names it", () => {
    const p = project();
    editManifest(p.dir, (t) => (t.wrong.same = ["node", "runner.mjs", "2"]));
    const r = p.run("compare", "f");
    expect(r.code).toBe(1);
    expect(r.out).toContain("wrong version same survived");
  });

  test("a missing command, a non-JSON line, a wrong line count and a failing command each stop with exit 2", { timeout: 20000 }, () => {
    const cases: [(t: any) => void, RegExp][] = [
      [(t) => (t.model = ["no-such-command-xyz"]), /command not found: no-such-command-xyz/],
      [(t) => (t.real = ["node", "-e", "console.log('hello')"]), /real code: printed 1 lines for 7 inputs/],
      [(t) => (t.model = ["node", "-e", "require('fs').readFileSync(0,'utf8').trim().split('\\n').forEach(() => console.log('{nope'))"]), /model: line 1 is not JSON/],
      [(t) => (t.generator = ["node", "-e", "console.log('not json')"]), /generator: line 1 is not JSON/],
      [(t) => (t.real = ["node", "-e", "process.exit(3)"]), /real code: .* exited 3/],
    ];
    for (const [edit, msg] of cases) {
      const p = project();
      editManifest(p.dir, edit);
      const r = p.run("compare", "f");
      expect(r.out).toMatch(msg);
      expect(r.code).toBe(2);
    }
  });
});

describe("check (end to end with stand-ins)", () => {
  const ready = () => {
    const p = project();
    expect(p.run("pin", "f").code).toBe(0);
    expect(p.run("approve", "f", "f_doubles").code).toBe(0);
    return p;
  };

  test("exits 0 when everything holds and keeps the owner's files", () => {
    const p = ready();
    const r = p.run("check");
    expect(r.out).toContain("check: everything holds");
    expect(r.code).toBe(0);
    for (const f of ["lemmas.mmd", "proof.mmd", "report.md"]) expect(existsSync(join(p.dir, "lean-check/audit/f/f_doubles", f))).toBe(true);
    expect(JSON.parse(readFileSync(join(p.dir, "lean-check/audit/f/verdicts.json"), "utf8")).theorems.f_doubles.verdict).toBe("clean");
  });

  const findings: [string, (p: ReturnType<typeof project>) => void, RegExp][] = [
      ["drift", (p) => p.write("src/f.ts", "// header\nexport const f = (x: number) => x * 3;\n// footer\n"), /f: source lines src\/f.ts:2-2 changed since pin/],
      ["changed statement", (p) => p.write("lean-check/lean/S.lean", readFileSync(join(p.dir, "lean-check/lean/S.lean"), "utf8").replace("2 * x", "x * 2")), /claim f_doubles changed after approval/],
      ["sorry", (p) => p.write("lean-check/lean/S.lean", readFileSync(join(p.dir, "lean-check/lean/S.lean"), "utf8").replace("by omega", "by sorry")), /audit of f_doubles is not clean: Unproven gap/],
      ["missing companion", (p) => p.write("lean-check/lean/S.lean", readFileSync(join(p.dir, "lean-check/lean/S.lean"), "utf8").replace(/theorem f_doubles_rejects.*\n/, "")), /has no companion f_doubles_rejects/],
      ["failed build", (p) => p.write("lean-check/lean/BUILD_FAIL", ""), /Lean build failed/],
      ["model differs", (p) => editManifest(p.dir, (t) => (t.model = ["node", "runner.mjs", "-2"])), /model and real code differ on 6 of 7 cases/],
      ["survivor", (p) => editManifest(p.dir, (t) => (t.wrong.same = ["node", "runner.mjs", "2"])), /wrong version same survived/],
  ];
  test.each(findings)("a finding gives exit 1 and is named: %s", (label, breakIt, msg) => {
    const p = ready();
    breakIt(p);
    const r = p.run("check");
    expect(r.out, label).toMatch(msg);
    expect(r.code, label).toBe(1);
  }, 20000);

  test("an unapproved claim is awaiting approval and fails the check", () => {
    const p = project();
    p.run("pin", "f");
    const r = p.run("check");
    expect(r.out).toContain("claim f_doubles is awaiting approval");
    expect(r.code).toBe(1);
    expect(JSON.parse(p.run("statements", "f", "--json").out)[0]).toMatchObject({ theorem: "f_doubles", sentence: "f doubles.", approval: "awaiting" });
  });

  test("usage and setup errors exit 2 and name the operation and the bad value", () => {
    const p = ready();
    expect(p.run("compare", "nope")).toMatchObject({ code: 2, out: expect.stringContaining('compare: unknown target "nope"') });
    expect(p.run("approve", "f", "missing")).toMatchObject({ code: 2, out: expect.stringContaining('approve: no claim "missing"') });
    expect(p.run("frobnicate")).toMatchObject({ code: 2, out: expect.stringContaining('unknown command "frobnicate"') });
    editManifest(p.dir, (t) => (t.source.from = 0));
    expect(p.run("check")).toMatchObject({ code: 2, out: expect.stringContaining("bad targets.f.source") });
  });
});
