import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gitBlobSha, runSync, type Manifest } from "../scripts/sync.ts";

// Known value: `printf 'hello\n' | git hash-object --stdin`.
const HELLO_BLOB = "ce013625030ba8dba906f756967f9e9ca394464a";

type Fixture = { root: string; vendorDir: string; outDir: string };

function fixture(files: Record<string, string>): Fixture {
  const root = mkdtempSync(join(tmpdir(), "pstack-sync-"));
  const vendorDir = join(root, "vendor");
  for (const [path, body] of Object.entries(files)) {
    const full = join(vendorDir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, body);
  }
  return { root, vendorDir, outDir: join(root, "skills") };
}

function manifest(files: Manifest["files"]): Manifest {
  return {
    upstream: { repo: "https://example.invalid/plugins", path: "pstack", commit: "0".repeat(40) },
    files,
  };
}

const blob = (s: string) => gitBlobSha(Buffer.from(s));

describe("gitBlobSha", () => {
  test("matches git hash-object", () => {
    expect(gitBlobSha(Buffer.from("hello\n"))).toBe(HELLO_BLOB);
  });
});

describe("runSync write", () => {
  test("copies a copy entry byte for byte and applies an exact transform", () => {
    const a = "---\nname: a\n---\nKeep me.\n";
    const b = "Use the Task tool. Then use the Task tool again.\n";
    const fx = fixture({ "skills/a/SKILL.md": a, "skills/b/SKILL.md": b, "README.md": "top\n" });
    runSync({
      vendorDir: fx.vendorDir,
      outDir: fx.outDir,
      mode: "write",
      manifest: manifest({
        "skills/a/SKILL.md": { action: "copy", blob: blob(a) },
        "skills/b/SKILL.md": {
          action: "transform",
          blob: blob(b),
          edits: [{ find: "the Task tool", replace: "one `subagent` call", count: 2 }],
        },
        "README.md": { action: "omit", blob: blob("top\n"), reason: "not a skill" },
      }),
    });
    expect(readFileSync(join(fx.outDir, "a/SKILL.md"), "utf8")).toBe(a);
    expect(readFileSync(join(fx.outDir, "b/SKILL.md"), "utf8")).toBe(
      "Use one `subagent` call. Then use one `subagent` call again.\n",
    );
    expect(existsSync(join(fx.outDir, "README.md"))).toBe(false);
  });

  test("removes stale files from a previous import", () => {
    const a = "a\n";
    const fx = fixture({ "skills/a/SKILL.md": a });
    mkdirSync(join(fx.outDir, "old"), { recursive: true });
    writeFileSync(join(fx.outDir, "old/SKILL.md"), "stale\n");
    runSync({
      vendorDir: fx.vendorDir,
      outDir: fx.outDir,
      mode: "write",
      manifest: manifest({ "skills/a/SKILL.md": { action: "copy", blob: blob(a) } }),
    });
    expect(existsSync(join(fx.outDir, "old/SKILL.md"))).toBe(false);
    expect(existsSync(join(fx.outDir, "a/SKILL.md"))).toBe(true);
  });
});

describe("runSync fails closed", () => {
  const body = "one anchor here\n";

  function expectFailure(files: Record<string, string>, m: Manifest, message: RegExp) {
    const fx = fixture(files);
    expect(() => runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "write", manifest: m })).toThrow(message);
    // A failed import must not leave partial output behind.
    expect(existsSync(fx.outDir)).toBe(false);
  }

  test("on a blob mismatch", () => {
    expectFailure(
      { "skills/a/SKILL.md": body },
      manifest({ "skills/a/SKILL.md": { action: "copy", blob: HELLO_BLOB } }),
      /blob mismatch.*skills\/a\/SKILL\.md/,
    );
  });

  test("when an anchor occurs fewer times than recorded", () => {
    expectFailure(
      { "skills/a/SKILL.md": body },
      manifest({
        "skills/a/SKILL.md": {
          action: "transform",
          blob: blob(body),
          edits: [{ find: "missing", replace: "x", count: 1 }],
        },
      }),
      /anchor count.*expected 1, found 0/,
    );
  });

  test("when an anchor occurs more times than recorded", () => {
    const twice = "anchor anchor\n";
    expectFailure(
      { "skills/a/SKILL.md": twice },
      manifest({
        "skills/a/SKILL.md": {
          action: "transform",
          blob: blob(twice),
          edits: [{ find: "anchor", replace: "x", count: 1 }],
        },
      }),
      /anchor count.*expected 1, found 2/,
    );
  });

  test("rejects an empty anchor and a non-positive count before writing", () => {
    for (const [find, count, message] of [
      ["", 1, /empty anchor/],
      ["anchor", 0, /anchor count must be a positive integer/],
      ["anchor", 1.5, /anchor count must be a positive integer/],
    ] as const) {
      expectFailure(
        { "skills/a/SKILL.md": body },
        manifest({ "skills/a/SKILL.md": { action: "transform", blob: blob(body), edits: [{ find, replace: "x", count }] } }),
        message,
      );
    }
  });

  test("when an upstream file has no manifest entry", () => {
    expectFailure(
      { "skills/a/SKILL.md": body, "skills/new/SKILL.md": "new\n" },
      manifest({ "skills/a/SKILL.md": { action: "copy", blob: blob(body) } }),
      /inventory mismatch.*not in manifest: skills\/new\/SKILL\.md/s,
    );
  });

  test("when a manifest entry has no upstream file", () => {
    expectFailure(
      { "skills/a/SKILL.md": body },
      manifest({
        "skills/a/SKILL.md": { action: "copy", blob: blob(body) },
        "skills/gone/SKILL.md": { action: "copy", blob: HELLO_BLOB },
      }),
      /inventory mismatch.*missing upstream: skills\/gone\/SKILL\.md/s,
    );
  });

  test("on a whole-file rewrite", () => {
    expectFailure(
      { "skills/a/SKILL.md": body },
      manifest({
        "skills/a/SKILL.md": {
          action: "transform",
          blob: blob(body),
          edits: [{ find: body, replace: "rewritten\n", count: 1 }],
        },
      }),
      /whole-file rewrite/,
    );
  });

  test("when a shipped entry is outside skills/", () => {
    expectFailure(
      { "README.md": body },
      manifest({ "README.md": { action: "copy", blob: blob(body) } }),
      /only files under skills\/ can ship/,
    );
  });
});

describe("runSync check", () => {
  test("reports drift between committed output and a fresh import", () => {
    const a = "a\n";
    const fx = fixture({ "skills/a/SKILL.md": a });
    const m = manifest({ "skills/a/SKILL.md": { action: "copy", blob: blob(a) } });
    runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "write", manifest: m });
    expect(() => runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "check", manifest: m })).not.toThrow();

    writeFileSync(join(fx.outDir, "a/SKILL.md"), "hand edit\n");
    writeFileSync(join(fx.outDir, "extra.md"), "x\n");
    expect(() => runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "check", manifest: m })).toThrow(
      /drift.*changed: a\/SKILL\.md.*extra: extra\.md/s,
    );
  });

  test("reports missing output without changing the existing tree", () => {
    const a = "a\n";
    const fx = fixture({ "skills/a/SKILL.md": a });
    mkdirSync(fx.outDir);
    writeFileSync(join(fx.outDir, "keep.md"), "keep\n");
    expect(() => runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "check", manifest: manifest({
      "skills/a/SKILL.md": { action: "copy", blob: blob(a) },
    }) })).toThrow(/drift.*missing: a\/SKILL\.md.*extra: keep\.md/s);
    expect(readFileSync(join(fx.outDir, "keep.md"), "utf8")).toBe("keep\n");
  });
});
