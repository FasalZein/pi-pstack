import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// pi-pstack's edits to the Lean mode of statechart (scripts/lean/run.ts): Lean comes from LEAN_SYSROOT or PATH, a
// check never installs one (no mise call), a lean on PATH that fails stops with its own stderr, and a wrong version
// is exit 2. Each case runs the shipped launcher with a PATH that holds only node, bun, the stand-ins and /usr/bin:/bin.
const root = resolve(import.meta.dir, "..");
const launcher = join(root, "skills/statechart/scripts/statechart");

function setup(standIns: Record<string, string>, extra: string[] = []) {
  const tmp = mkdtempSync(join(tmpdir(), "statechart-lean-setup-"));
  const bin = join(tmp, "bin");
  mkdirSync(bin);
  for (const tool of ["node", "bun"]) {
    const at = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
    if (at) symlinkSync(at, join(bin, tool));
  }
  // A mise that records every call: the Lean mode must never ask it for Lean.
  const log = join(tmp, "mise.log");
  writeFileSync(join(bin, "mise"), `#!/bin/sh\necho "$@" >> "${log}"\nexit 1\n`, { mode: 0o755 });
  for (const [name, body] of Object.entries(standIns)) writeFileSync(join(bin, name), body, { mode: 0o755 });
  const src = join(tmp, "Proof.lean");
  writeFileSync(src, "theorem t : True := trivial\n");
  const { LEAN_SYSROOT: _sysroot, ...env } = process.env;
  const r = spawnSync(launcher, [src, "t", "--out", join(tmp, "out"), ...extra], {
    encoding: "utf8",
    env: { ...env, PATH: `${bin}:/usr/bin:/bin`, HOME: tmp, XDG_CACHE_HOME: join(tmp, "cache") },
  });
  return { status: r.status, stderr: r.stderr, miseCalls: existsSync(log) ? readFileSync(log, "utf8") : "", out: existsSync(join(tmp, "out")) };
}

describe("statechart Lean mode installs no Lean", () => {
  // The page hook --open (pi-pstack) is TLA+ only: on a .lean input it is a usage error before any Lean lookup.
  test("--open on a .lean input is exit 2 and names the flag", () => {
    const r = setup({}, ["--open"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--open applies only to TLA\+ specs\./);
    expect(r.miseCalls).toBe("");
    expect(r.out).toBe(false);
  });

  test("no lean on PATH: exit 2, no mise call, no output folder", () => {
    const r = setup({});
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/Cannot find Lean v4\.36\.0/);
    expect(r.stderr).toMatch(/installs no Lean/);
    expect(r.miseCalls).toBe("");
    expect(r.out).toBe(false);
  });

  test("a lean on PATH that fails stops with its own stderr, exit 2, no mise call", () => {
    const r = setup({ lean: "#!/bin/sh\necho 'dyld: Library not loaded: libleanshared' >&2\nexit 134\n" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/Lean on PATH failed `lean --version` \(exit 134\): dyld: Library not loaded: libleanshared/);
    expect(r.miseCalls).toBe("");
    expect(r.out).toBe(false);
  });

  test("a lean on PATH of another version is exit 2, no mise call", () => {
    const r = setup({
      lean: "#!/bin/sh\necho 'Lean (version 4.30.0, arm64-apple-darwin, commit 0, Release)'\n",
      lake: "#!/bin/sh\necho 'Lake version 5.0.0 (Lean version 4.30.0)'\n",
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/Lean on PATH is v4\.30\.0, but statechart requires v4\.36\.0/);
    expect(r.miseCalls).toBe("");
    expect(r.out).toBe(false);
  });
});
