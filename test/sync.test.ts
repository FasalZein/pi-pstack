import { describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdtempSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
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

  test("ships an entry with a `to` target at that path under skills/", () => {
    const agent = "---\nname: sicko\n---\nRun /why on it.\n";
    const fx = fixture({ "agents/sicko.md": agent });
    runSync({
      vendorDir: fx.vendorDir,
      outDir: fx.outDir,
      mode: "write",
      manifest: manifest({
        "agents/sicko.md": {
          action: "transform",
          blob: blob(agent),
          to: "skills/a/references/sicko.md",
          edits: [{ find: "/why", replace: "the why skill", count: 1 }],
        },
      }),
    });
    expect(readFileSync(join(fx.outDir, "a/references/sicko.md"), "utf8")).toBe("---\nname: sicko\n---\nRun the why skill on it.\n");
    expect(existsSync(join(fx.outDir, "agents"))).toBe(false);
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

  test("applies consecutive narrow transforms to the output of the previous edit", () => {
    const source = "first then second\n";
    const fx = fixture({ "skills/a/SKILL.md": source });
    runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "write", manifest: manifest({
      "skills/a/SKILL.md": { action: "transform", blob: blob(source), edits: [
        { find: "first", replace: "updated", count: 1 },
        { find: "updated then", replace: "ready for", count: 1 },
      ] },
    }) });
    expect(readFileSync(join(fx.outDir, "a/SKILL.md"), "utf8")).toBe("ready for second\n");
  });

  test("keeps the executable bit of an upstream script and leaves other files non-executable", () => {
    const launcher = "#!/bin/sh\necho hi\n";
    const doc = "doc\n";
    const fx = fixture({ "skills/a/scripts/run": launcher, "skills/a/SKILL.md": doc });
    chmodSync(join(fx.vendorDir, "skills/a/scripts/run"), 0o755);
    runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "write", manifest: manifest({
      "skills/a/scripts/run": { action: "copy", blob: blob(launcher) },
      "skills/a/SKILL.md": { action: "copy", blob: blob(doc) },
    }) });
    expect(statSync(join(fx.outDir, "a/scripts/run")).mode & 0o777).toBe(0o755);
    expect(statSync(join(fx.outDir, "a/SKILL.md")).mode & 0o111).toBe(0);
  });

  test("creates a missing output parent and nested skill directory", () => {
    const source = "nested\n";
    const fx = fixture({ "skills/a/deep/SKILL.md": source });
    const outDir = join(fx.root, "not-yet", "skills");
    runSync({ vendorDir: fx.vendorDir, outDir, mode: "write", manifest: manifest({
      "skills/a/deep/SKILL.md": { action: "copy", blob: blob(source) },
    }) });
    expect(readFileSync(join(outDir, "a/deep/SKILL.md"), "utf8")).toBe(source);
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

  test("an anchor mismatch identifies the beginning of a long missing anchor", () => {
    const longAnchor = `BEGINS-HERE-${"x".repeat(60)}`;
    expectFailure(
      { "skills/a/SKILL.md": body },
      manifest({ "skills/a/SKILL.md": { action: "transform", blob: blob(body), edits: [
        { find: longAnchor, replace: "replacement", count: 1 },
      ] } }),
      /anchor count mismatch for "BEGINS-HERE-/,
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

  test("reports both missing and unlisted upstream paths before replacing existing output", () => {
    const fx = fixture({ "skills/new/SKILL.md": "new\n" });
    mkdirSync(fx.outDir);
    writeFileSync(join(fx.outDir, "keep.md"), "previous\n");
    expect(() => runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "write", manifest: manifest({
      "skills/old/SKILL.md": { action: "copy", blob: HELLO_BLOB },
    }) })).toThrow(/not in manifest: skills\/new\/SKILL\.md.*missing upstream: skills\/old\/SKILL\.md/s);
    expect(readFileSync(join(fx.outDir, "keep.md"), "utf8")).toBe("previous\n");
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

  test("when a `to` target is outside skills/", () => {
    expectFailure(
      { "agents/a.md": body },
      manifest({ "agents/a.md": { action: "copy", blob: blob(body), to: "agents/a.md" } }),
      /agents\/a\.md: only files under skills\/ can ship/,
    );
  });

  test("when two entries ship to the same path", () => {
    expectFailure(
      { "agents/a.md": body, "skills/a/SKILL.md": body },
      manifest({
        "agents/a.md": { action: "copy", blob: blob(body), to: "skills/a/SKILL.md" },
        "skills/a/SKILL.md": { action: "copy", blob: blob(body) },
      }),
      /skills\/a\/SKILL\.md already ships from/,
    );
  });

  test.each([
    ["a parent-directory segment", "skills/../outside.md"],
    ["a dot segment", "skills/./a/SKILL.md"],
    ["a repeated separator", "skills//a/SKILL.md"],
    ["a trailing separator", "skills/a/"],
    ["an absolute path", "/skills/a/SKILL.md"],
    ["a null", null],
  ])("when a `to` target has %s", (_, to) => {
    expectFailure(
      { "agents/a.md": body },
      manifest({ "agents/a.md": { action: "copy", blob: blob(body), to } as never }),
      /agents\/a\.md: `to` must be a canonical relative path|only files under skills\/ can ship/,
    );
  });

  test("when two targets differ only in case", () => {
    expectFailure(
      { "agents/a.md": body, "skills/a/SKILL.md": body },
      manifest({
        "agents/a.md": { action: "copy", blob: blob(body), to: "skills/A/skill.md" },
        "skills/a/SKILL.md": { action: "copy", blob: blob(body) },
      }),
      /already ships from/,
    );
  });

  test("when a target lies beneath another file target", () => {
    expectFailure(
      { "agents/a.md": body, "skills/a/SKILL.md": body },
      manifest({
        "agents/a.md": { action: "copy", blob: blob(body), to: "skills/a/SKILL.md/ref.md" },
        "skills/a/SKILL.md": { action: "copy", blob: blob(body) },
      }),
      /ships beneath the file target of skills\/a\/SKILL\.md/,
    );
  });
});

test("vendor script rejects an invalid pin before changing the vendored tree", () => {
  const script = join(import.meta.dir, "../scripts/vendor.sh");
  const result = spawnSync("bash", [script, "not-a-full-sha"], { encoding: "utf8" });
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("need a full 40-char commit sha");
  const missing = spawnSync("bash", [script], { encoding: "utf8" });
  expect(missing.status).not.toBe(0);
  expect(missing.stderr).toContain("usage: scripts/vendor.sh <commit sha>");
});

test("sync CLI writes a pinned fixture and check mode detects drift without overwriting it", () => {
  const root = mkdtempSync(join(tmpdir(), "pstack-cli-"));
  const source = join(import.meta.dir, "../scripts/sync.ts");
  const script = join(root, "scripts/sync.ts");
  const body = "plain upstream\n";
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(source, script);
  mkdirSync(join(root, "sync"));
  mkdirSync(join(root, "vendor/pstack/skills/a"), { recursive: true });
  writeFileSync(join(root, "vendor/pstack/skills/a/SKILL.md"), body);
  writeFileSync(join(root, "sync/manifest.json"), JSON.stringify(manifest({
    "skills/a/SKILL.md": { action: "copy", blob: blob(body) },
  })));
  const invoke = (...args: string[]) => spawnSync("bun", [script, ...args], { encoding: "utf8" });
  const write = invoke();
  expect(write.status, write.stderr).toBe(0);
  expect(write.stdout).toContain("wrote skills/ from https://example.invalid/plugins@");
  const output = join(root, "skills/a/SKILL.md");
  expect(readFileSync(output, "utf8")).toBe(body);
  const check = invoke("--check");
  expect(check.status, check.stderr).toBe(0);
  expect(check.stdout).toContain("checked skills/ from https://example.invalid/plugins@");
  writeFileSync(output, "local edit\n");
  const drift = invoke("--check");
  expect(drift.status).not.toBe(0);
  expect(drift.stderr).toContain("changed: a/SKILL.md");
  expect(readFileSync(output, "utf8")).toBe("local edit\n");
});

// Requirement: repository-owned files under local/ ship next to upstream files and can never replace one.
describe("runSync local files", () => {
  const localFixture = (fx: Fixture, files: Record<string, string>) => {
    const localDir = join(fx.root, "local");
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(localDir, path)), { recursive: true });
      writeFileSync(join(localDir, path), body);
    }
    return localDir;
  };

  test("ships a local file unchanged beside the upstream files and checks it for drift", () => {
    const a = "a\n";
    const fx = fixture({ "skills/a/SKILL.md": a });
    const localDir = localFixture(fx, { "skills/a/assets/page.html": "<p>local</p>\n" });
    const m = manifest({ "skills/a/SKILL.md": { action: "copy", blob: blob(a) } });
    runSync({ vendorDir: fx.vendorDir, localDir, outDir: fx.outDir, mode: "write", manifest: m });
    expect(readFileSync(join(fx.outDir, "a/assets/page.html"), "utf8")).toBe("<p>local</p>\n");
    expect(() => runSync({ vendorDir: fx.vendorDir, localDir, outDir: fx.outDir, mode: "check", manifest: m })).not.toThrow();
    writeFileSync(join(fx.outDir, "a/assets/page.html"), "hand edit\n");
    expect(() => runSync({ vendorDir: fx.vendorDir, localDir, outDir: fx.outDir, mode: "check", manifest: m })).toThrow(
      /changed: a\/assets\/page\.html/,
    );
  });

  test("refuses a local file that would replace an upstream file", () => {
    const a = "a\n";
    const fx = fixture({ "skills/a/SKILL.md": a });
    const localDir = localFixture(fx, { "skills/a/SKILL.md": "mine\n" });
    const m = manifest({ "skills/a/SKILL.md": { action: "copy", blob: blob(a) } });
    expect(() => runSync({ vendorDir: fx.vendorDir, localDir, outDir: fx.outDir, mode: "write", manifest: m })).toThrow(
      /local\/skills\/a\/SKILL\.md: skills\/a\/SKILL\.md already ships from skills\/a\/SKILL\.md/,
    );
  });

  // Requirement: an upstream file the manifest omits on purpose is not shipped from local/ in its place.
  test("refuses a local file at the path of an omitted upstream file", () => {
    const a = "a\n";
    const fx = fixture({ "skills/a/SKILL.md": a, "skills/a/old.md": "old\n" });
    const localDir = localFixture(fx, { "skills/a/old.md": "mine\n" });
    const m = manifest({
      "skills/a/SKILL.md": { action: "copy", blob: blob(a) },
      "skills/a/old.md": { action: "omit", blob: blob("old\n"), reason: "not wanted" },
    });
    expect(() => runSync({ vendorDir: fx.vendorDir, localDir, outDir: fx.outDir, mode: "write", manifest: m })).toThrow(
      /local\/skills\/a\/old\.md: skills\/a\/old\.md is an upstream file that the manifest omits/,
    );
    expect(existsSync(fx.outDir)).toBe(false);
  });

  // Requirement: a symlink under local/ is an error, not a file skipped without a word.
  test("refuses a symlink under local/", () => {
    const a = "a\n";
    const fx = fixture({ "skills/a/SKILL.md": a });
    const localDir = localFixture(fx, { "skills/a/assets/page.html": "<p>local</p>\n" });
    symlinkSync("page.html", join(localDir, "skills/a/assets/link.html"));
    const m = manifest({ "skills/a/SKILL.md": { action: "copy", blob: blob(a) } });
    expect(() => runSync({ vendorDir: fx.vendorDir, localDir, outDir: fx.outDir, mode: "write", manifest: m })).toThrow(
      /local\/skills\/a\/assets\/link\.html: a symlink cannot ship; put the file itself under local\//,
    );
    expect(existsSync(fx.outDir)).toBe(false);
  });

  // Requirement (A-12): a local entry whose name holds a backslash is refused before anything is read or written; on
  // POSIX it is one legal file name that the old listing rewrote into a path of other folders.
  test("refuses a local file name with a backslash before writing", () => {
    const a = "a\n";
    const fx = fixture({ "skills/a/SKILL.md": a });
    const localDir = localFixture(fx, { "skills/a/assets/page.html": "<p>local</p>\n" });
    writeFileSync(join(localDir, "skills\\a\\assets\\other.html"), "elsewhere\n");
    const m = manifest({ "skills/a/SKILL.md": { action: "copy", blob: blob(a) } });
    expect(() => runSync({ vendorDir: fx.vendorDir, localDir, outDir: fx.outDir, mode: "write", manifest: m })).toThrow(
      /local\/skills\\a\\assets\\other\.html: a local file name cannot hold a backslash/,
    );
    expect(existsSync(fx.outDir)).toBe(false);
  });

  test("refuses a local file outside skills/", () => {
    const fx = fixture({});
    const localDir = localFixture(fx, { "README.md": "x\n" });
    expect(() => runSync({ vendorDir: fx.vendorDir, localDir, outDir: fx.outDir, mode: "write", manifest: manifest({}) })).toThrow(
      /local\/README\.md: only files under skills\/ can ship/,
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

  test("reports an executable bit that differs from upstream", () => {
    const launcher = "#!/bin/sh\n";
    const fx = fixture({ "skills/a/run": launcher });
    chmodSync(join(fx.vendorDir, "skills/a/run"), 0o755);
    const m = manifest({ "skills/a/run": { action: "copy", blob: blob(launcher) } });
    runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "write", manifest: m });
    expect(() => runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "check", manifest: m })).not.toThrow();
    chmodSync(join(fx.outDir, "a/run"), 0o644);
    expect(() => runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "check", manifest: m })).toThrow(/drift.*mode: a\/run/s);
  });

  test("reports missing and extra output independently", () => {
    const a = "a\n";
    const fx = fixture({ "skills/a/SKILL.md": a });
    const m = manifest({ "skills/a/SKILL.md": { action: "copy", blob: blob(a) } });
    expect(() => runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "check", manifest: m })).toThrow(/missing: a\/SKILL\.md/);
    runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "write", manifest: m });
    writeFileSync(join(fx.outDir, "extra.md"), "stale\n");
    expect(() => runSync({ vendorDir: fx.vendorDir, outDir: fx.outDir, mode: "check", manifest: m })).toThrow(/extra: extra\.md/);
    expect(readFileSync(join(fx.outDir, "a/SKILL.md"), "utf8")).toBe(a);
  });
});
