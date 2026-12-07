import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Differential test: the shipped statechart, run with everystate through the JAVA and TLA2TOOLS of the setup (no EVERYSTATE_BINARY), against
// the reports, charts and exit codes that upstream recorded from Java TLC in its vendored corpus.
const root = resolve(import.meta.dir, "..");
const launcher = join(root, "skills/statechart/scripts/statechart");
const corpus = join(root, "vendor/pstack/skills/statechart/scripts/test/corpus");
// Measured: the slowest case (MediaPlayerProps) takes about 6 s.
const CASE_TIMEOUT_MS = 60_000;

const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : null);

// Upstream's exit classes: TLC exit 0 -> 0; 11, 12, 13 (a rule broke) -> 1; anything else -> 2.
const expectedExit = (dir: string) => {
  const plain = Number(read(join(dir, "verdict-1.exit")) ?? 0);
  return plain === 0 ? 0 : [11, 12, 13].includes(plain) ? 1 : 2;
};


// The model checker comes from the setup, never from a download: JAVA (an everystate-java, pinned by the repository or
// by Nix) and TLA2TOOLS must be set, as statechart itself requires.
const checkerEnv = (): NodeJS.ProcessEnv => {
  if (!process.env.JAVA || !process.env.TLA2TOOLS)
    throw new Error("Set JAVA (everystate-java, pinned by Nix) and TLA2TOOLS to run the checker tests.");
  return process.env;
};
const run = (args: string[], env: NodeJS.ProcessEnv) =>
  new Promise<{ status: number | null; stderr: string }>((done, fail) => {
    const child = spawn(launcher, args, { env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("error", fail);
    child.on("close", (status) => done({ status, stderr }));
  });

describe("statechart with everystate gives the reports and charts that Java TLC gave", () => {
  const { EVERYSTATE_BINARY: _binary, ...env } = checkerEnv();
  for (const name of readdirSync(corpus).sort()) {
    test(
      name,
      async () => {
        const dir = join(corpus, name);
        const tmp = mkdtempSync(join(tmpdir(), "statechart-everystate-"));
        const out = join(tmp, "out");
        try {
          const view = join(dir, "view.mjs");
          const r = await run(
            [join(dir, `${name}.tla`), ...(existsSync(view) ? ["--view", view] : []), "--out", out],
            env,
          );
          expect({ name, status: r.status, stderr: r.stderr }).toEqual({
            name,
            status: expectedExit(dir),
            stderr: "",
          });
          expect(read(join(out, "report.md"))).toBe(read(join(dir, "report.md")));
          expect(read(join(out, "chart.mmd"))).toBe(read(join(dir, "chart.mmd")));
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      },
      CASE_TIMEOUT_MS,
    );
  }
});

// Owner rule: a check downloads nothing, and a missing setup is exit 2.
describe("statechart without its checker setup", () => {
  for (const missing of [["JAVA"], ["TLA2TOOLS"], ["JAVA", "TLA2TOOLS"]])
    test("exits 2 without " + missing.join(" and "), async () => {
      const env: NodeJS.ProcessEnv = { ...process.env };
      for (const name of missing) delete env[name];
      const tmp = mkdtempSync(join(tmpdir(), "statechart-nosetup-"));
      try {
        const r = await run([join(corpus, "Counter", "Counter.tla"), "--out", join(tmp, "out")], env);
        expect(r.status).toBe(2);
        expect(r.stderr).toMatch(/^Cannot find TLC: set TLA2TOOLS and JAVA/);
        expect(existsSync(join(tmp, "out"))).toBe(false);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    });
});
