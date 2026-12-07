import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// test/lean-check.test.ts is a hand copy of the suite's test/lean-check/unit.test.ts at the pin. This check applies the
// known edits (paths moved to this repository, and pi-pstack's lean-toolchain change) to the vendored file and wants
// the copy exactly. A suite bump that changes his test fails here until the copy is redone. Each edit's find must
// occur exactly once. Tests that pi-pstack adds sit between "// pi-pstack: added begin" and "// pi-pstack: added end".
const root = resolve(import.meta.dir, "..");
const vendored = readFileSync(join(root, "vendor/formal-verification-suite/test/lean-check/unit.test.ts"), "utf8");
const copy = readFileSync(join(root, "test/lean-check.test.ts"), "utf8");

const ADDED = /  \/\/ pi-pstack: added begin\n[\s\S]*?  \/\/ pi-pstack: added end\n/g;
const added = copy.match(ADDED) ?? [];

const HEADER = "// The unit and stand-in tests of lean-check, taken from edxeth/formal-verification-suite at the pin\n// (test/lean-check/unit.test.ts, vendored), with paths moved to this repository. They test the shipped\n// skills/lean-check/scripts, which come from the suite with this repository's transforms.\n";
const FIX = "../vendor/formal-verification-suite/test/lean-check/fixtures/exact-json";
const EDITS: [find: string, replace: string][] = [
  ['import { generated, printed } from "./fixtures/exact-json/input.mjs";', `import { generated, printed } from "${FIX}/input.mjs";`],
  ['import { deep, quadratic, surrogates } from "./fixtures/exact-json/cases.mjs";', `import { deep, quadratic, surrogates } from "${FIX}/cases.mjs";`],
  ['} from "../../skills/lean-check/scripts/core.ts";', '} from "../skills/lean-check/scripts/core.ts";'],
  ['const repo = resolve(import.meta.dir, "../..");', 'const repo = resolve(import.meta.dir, "..");'],
  ['const fixtures = join(import.meta.dir, "fixtures/exact-json");', 'const fixtures = join(repo, "vendor/formal-verification-suite/test/lean-check/fixtures/exact-json");'],
  [
    "  const tcVersion = \"v=$(sed -n 's/^leanprover\\\\/lean4:v//p' lean-toolchain 2>/dev/null); v=${v:-4.30.0}\";",
    "  // pi-pstack: bin/default-version, when present, is the version of the Lean on PATH where no lean-toolchain names one.\n  const tcVersion = \"v=$(sed -n 's/^leanprover\\\\/lean4:v//p' lean-toolchain 2>/dev/null); v=${v:-$(cat \\\"$(dirname \\\"$0\\\")/default-version\\\" 2>/dev/null || echo 4.30.0)}\";",
  ],
  ['test("an unsupported or missing lean-toolchain, or a Lean', 'test("an unsupported lean-toolchain, or a Lean'],
  [
    '    rmSync(join(p.dir, "lean-check/lean/lean-toolchain"));\n    expect(p.run("check")).toMatchObject({ code: 2, out: expect.stringContaining("lean-check/lean/lean-toolchain is missing") });\n',
    "",
  ],
  ["  // Fable review F3: two theorems", `${added.join("")}\n  // Fable review F3: two theorems`],
];

test("the lean-check unit test is the vendored one with exactly the known edits", () => {
  expect(added.length).toBe(1);
  let want = HEADER + vendored;
  for (const [find, replace] of EDITS) {
    expect(want.split(find).length - 1, find.slice(0, 60)).toBe(1);
    want = want.replace(find, () => replace);
  }
  expect(copy).toBe(want);
});
