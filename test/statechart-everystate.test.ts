import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Differential test: the shipped statechart, run with everystate (no TLA2TOOLS, no JAVA, no EVERYSTATE_BINARY), against
// the reports, charts and exit codes that upstream recorded from Java TLC in its vendored corpus.
const root = resolve(import.meta.dir, "..");
const launcher = join(root, "skills/statechart/scripts/statechart");
const corpus = join(root, "vendor/pstack/skills/statechart/scripts/test/corpus");
// Measured: the slowest case (MediaPlayerProps) takes about 6 s with everystate in the npx cache;
// the first case can also pay the npx download.
const CASE_TIMEOUT_MS = 60_000;

const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : null);

// Upstream's exit classes: TLC exit 0 -> 0; 11, 12, 13 (a rule broke) -> 1; anything else -> 2.
const expectedExit = (dir: string) => {
  const plain = Number(read(join(dir, "verdict-1.exit")) ?? 0);
  return plain === 0 ? 0 : [11, 12, 13].includes(plain) ? 1 : 2;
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
  const { TLA2TOOLS: _jar, JAVA: _java, EVERYSTATE_BINARY: _binary, ...env } = process.env;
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
