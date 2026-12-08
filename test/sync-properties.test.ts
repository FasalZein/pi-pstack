// Hegel properties of the importer (scripts/sync.ts), as the batch review of 2026-12-07 asked:
// N sources with copy, transform (some with `to`), omit and local files.
// (1) On success every output file is exactly a vendored file, that file with its edits applied in order, or a local
//     file, and each shipping entry and local file appears exactly once at its target, with nothing else.
// (2) Any single mutation of a valid setup throws and leaves outDir byte for byte as it was.
// (3) check after write never throws, and check after any change to the output throws.
// (4) write over an output folder that holds stray or changed files gives the same tree as a clean write.
// Omits sit outside and under skills/, and some are tied with shippedBy to the source that ships the same path. Each
// mutation of (2) expects its own error, so a check that is removed is caught even when a later step would also throw.
import { describe, expect, test } from "bun:test";
import { chmodSync, closeSync, cpSync, existsSync, openSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as hegel from "@hegeldev/hegel";
import type { TestCase } from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { buildOutput, foldName, gitBlobSha, runSync, type Entry, type Manifest } from "../scripts/sync.ts";

const CASES = { testCases: 100 };
// A Hegel run is many cases in one bun test; on a loaded machine it outlives bun's default of 5 s per test.
const LONG = 120_000;
// Lowercase text cannot hold the anchors ANCHOR and MID, so the oracle below knows every occurrence.
const lower = (max: number) => gs.text({ alphabet: "abcxyz é\n", maxSize: max });

type Kind = "copy" | "transform" | "omit" | "local";
type Item = { kind: Kind; source: number; upstream: string; target: string; body: string; expected: string; entry?: Entry; executable: boolean; linkedTo?: number };
type Setup = { root: string; vendorRoot: string; localDir: string; outDir: string; manifest: Manifest; items: Item[]; names: string[] };

const blob = (s: string) => gitBlobSha(Buffer.from(s));
const put = (file: string, body: string, executable = false) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  chmodSync(file, executable ? 0o755 : 0o644);
};

// Every temporary tree a draw made (`made`, for the cleanup check) and the ones not yet removed (`live`).
const made: string[] = [];
const live: string[] = [];

/** Runs one Hegel case and removes every tree its draws made, also when the case fails or is rejected. */
const cleaned = (body: (tc: TestCase) => void) => (tc: TestCase) => {
  const start = live.length;
  try {
    body(tc);
  } finally {
    for (const root of live.splice(start)) rmSync(root, { recursive: true, force: true });
  }
};

function draw(tc: TestCase): Setup {
  const nSources = tc.draw(gs.integers({ minValue: 1, maxValue: 3 }), "sources");
  const names = Array.from({ length: nSources }, (_, i) => `src${i}`);
  const n = tc.draw(gs.integers({ minValue: 1, maxValue: 7 }), "items");
  const items: Item[] = [];
  for (let i = 0; i < n; i++) {
    const kind = tc.draw(gs.sampledFrom<Kind>(["copy", "transform", "omit", "local"]), "kind");
    const source = tc.draw(gs.integers({ minValue: 0, maxValue: nSources - 1 }), "source");
    const moved = kind !== "omit" && kind !== "local" && tc.draw(gs.booleans(), "to");
    const executable = tc.draw(gs.booleans(), "executable");
    // Index i keeps every target distinct, also when case is folded.
    const target = `skills/k${i}/${tc.draw(gs.text({ alphabet: "abc", minSize: 1, maxSize: 4 }), "file")}.md`;
    const omitAt = kind === "omit" ? tc.draw(gs.sampledFrom(["docs", "skills"] as const), "omit at") : "docs";
    const upstream = kind === "omit" ? (omitAt === "docs" ? `docs/o${i}.md` : `skills/o${i}/f.md`) : moved ? `agents/k${i}.md` : target;
    let body: string; let expected: string; let entry: Entry | undefined;
    if (kind === "transform") {
      const count = tc.draw(gs.integers({ minValue: 1, maxValue: 3 }), "count");
      const parts = Array.from({ length: count + 1 }, () => tc.draw(lower(6), "part"));
      const [r1, r2] = [tc.draw(lower(4), "r1"), tc.draw(lower(4), "r2")];
      // Leading ">" keeps an anchor from being the whole file.
      body = ">" + parts.join("ANCHOR");
      expected = ">" + parts.join(r2 + r1);
      entry = { action: "transform", blob: blob(body), edits: [{ find: "ANCHOR", replace: "MID" + r1, count }, { find: "MID", replace: r2, count }] };
    } else {
      body = tc.draw(gs.text({ maxSize: 12 }), "body");
      expected = body;
      if (kind === "copy") entry = { action: "copy", blob: blob(body) };
      if (kind === "omit") entry = { action: "omit", blob: blob(body), reason: "not shipped" };
    }
    if (entry && moved && entry.action !== "omit") entry = { ...entry, to: target };
    items.push({ kind, source, upstream, target, body, expected, entry, executable });
  }
  // Linked omits: another source omits a shipped target with shippedBy naming the source that ships it.
  if (nSources > 1)
    for (const [i, it] of [...items.entries()]) {
      if ((it.kind !== "copy" && it.kind !== "transform") || !tc.draw(gs.booleans(), "linked omit")) continue;
      const other = (it.source + 1 + tc.draw(gs.integers({ minValue: 0, maxValue: nSources - 2 }), "other")) % nSources;
      const body = tc.draw(gs.text({ maxSize: 6 }), "theirs");
      items.push({ kind: "omit", source: other, upstream: it.target, target: it.target, body, expected: body, executable: false, linkedTo: i,
        entry: { action: "omit", blob: blob(body), reason: "the other source ships it", shippedBy: names[it.source] } });
    }
  const root = mkdtempSync(join(tmpdir(), "pstack-sync-prop-"));
  made.push(root);
  live.push(root);
  const vendorRoot = join(root, "vendor");
  const localDir = join(root, "local");
  const manifest: Manifest = { sources: {} };
  names.forEach((name) => {
    mkdirSync(join(vendorRoot, name), { recursive: true });
    manifest.sources[name] = { repo: "https://example.invalid/r", path: "", commit: "2".repeat(40), files: {} };
  });
  for (const it of items) {
    if (it.kind === "local") put(join(localDir, it.target), it.body, it.executable);
    else {
      put(join(vendorRoot, names[it.source], it.upstream), it.body, it.executable);
      manifest.sources[names[it.source]].files[it.upstream] = it.entry!;
    }
  }
  return { root, vendorRoot, localDir, outDir: join(root, "skills"), manifest, items, names };
}

const sync = (s: Pick<Setup, "vendorRoot" | "localDir" | "outDir" | "manifest">, mode: "write" | "check") =>
  runSync({ vendorRoot: s.vendorRoot, localDir: s.localDir, outDir: s.outDir, manifest: s.manifest, mode });

/** Every file under dir with its bytes and execute bit, for a byte-for-byte comparison. */
function snapshot(dir: string): Record<string, string> {
  if (!existsSync(dir)) return {};
  const out: Record<string, string> = {};
  for (const d of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const file = join(d.parentPath, d.name);
    if (d.isFile()) out[file.slice(dir.length + 1)] = `${statSync(file).mode & 0o111 ? "x" : "-"}:${readFileSync(file).toString("base64")}`;
  }
  return out;
}

const MUTATIONS = {
  byte: /blob mismatch/,
  unlisted: /inventory mismatch/,
  missingFile: /inventory mismatch/,
  count: /anchor count/,
  localAtOmit: /an upstream file that the manifest omits/,
  caseTwin: /already ships from/,
  dupTarget: /already ships from/,
  localDup: /already ships from/,
  nested: /ships beneath the file target/,
  badTo: /`to` must be a canonical relative path/,
  unlink: /shippedBy src\d, but src\d does not ship/,
  nonUtf8: /a transform needs valid UTF-8/,
  localSymlink: /a symlink cannot ship/,
  vendorSymlink: /vendor\/src\d\/skills\/linked(\/SKILL\.md)?: a symlink cannot ship/,
  vendorFifo: /vendor\/src\d\/pipe: not a regular file/,
  localFifo: /local\/skills\/pipe: not a regular file/,
} as const;
type Mutation = keyof typeof MUTATIONS;

/** Applies one mutation that the importer must refuse; returns false when this setup has no place for it. */
function mutate(s: Setup, m: Mutation, pick: number): boolean {
  const vendored = s.items.filter((it) => it.kind !== "local");
  const at = <T>(xs: T[]) => xs[pick % xs.length];
  switch (m) {
    case "byte": {
      if (!vendored.length) return false;
      const it = at(vendored);
      const file = join(s.vendorRoot, s.names[it.source], it.upstream);
      const bytes = readFileSync(file);
      writeFileSync(file, bytes.length ? Buffer.from(bytes.map((b, i) => (i === pick % bytes.length ? b ^ 1 : b))) : Buffer.from("z"));
      return true;
    }
    case "unlisted":
      put(join(s.vendorRoot, s.names[pick % s.names.length], "skills/unlisted/SKILL.md"), "new\n");
      return true;
    case "count": {
      const ts = s.items.filter((it) => it.kind === "transform");
      if (!ts.length) return false;
      const e = at(ts).entry as Extract<Entry, { action: "transform" }>;
      const k = pick % e.edits.length;
      e.edits[k] = { ...e.edits[k], count: e.edits[k].count + (pick % 2 ? 1 : -1) };
      return true;
    }
    case "localAtOmit": {
      // An omit under skills/ that no source ships: only the omit block refuses a local file there.
      const os = s.items.filter((it) => it.kind === "omit" && it.linkedTo === undefined && it.upstream.startsWith("skills/"));
      if (!os.length) return false;
      put(join(s.localDir, at(os).upstream), "mine\n");
      return true;
    }
    case "missingFile": {
      if (!vendored.length) return false;
      const it = at(vendored);
      unlinkSync(join(s.vendorRoot, s.names[it.source], it.upstream));
      return true;
    }
    case "dupTarget": {
      const shipped = s.items.filter((it) => it.kind !== "omit");
      if (!shipped.length) return false;
      const name = s.names[pick % s.names.length];
      const upstream = `agents/dup${pick}.md`;
      put(join(s.vendorRoot, name, upstream), "dup\n");
      s.manifest.sources[name].files[upstream] = { action: "copy", blob: blob("dup\n"), to: at(shipped).target };
      return true;
    }
    case "localDup": {
      // A target no other source omits, so only the distinct-target check refuses it.
      const linked = new Set(s.items.filter((it) => it.linkedTo !== undefined).map((it) => it.target));
      const shipped = s.items.filter((it) => (it.kind === "copy" || it.kind === "transform") && !linked.has(it.target));
      if (!shipped.length) return false;
      put(join(s.localDir, at(shipped).target), "mine\n");
      return true;
    }
    case "nested": {
      const shipped = s.items.filter((it) => it.kind !== "omit");
      if (!shipped.length) return false;
      const name = s.names[pick % s.names.length];
      const upstream = `agents/nested${pick}.md`;
      put(join(s.vendorRoot, name, upstream), "inner\n");
      s.manifest.sources[name].files[upstream] = { action: "copy", blob: blob("inner\n"), to: `${at(shipped).target}/inner.md` };
      return true;
    }
    case "badTo": {
      const name = s.names[pick % s.names.length];
      const upstream = `agents/bad${pick}.md`;
      const to = ["skills/../escape.md", "skills/a/./b.md", "skills//b.md", "skills/b/", "/skills/b.md"][pick % 5];
      put(join(s.vendorRoot, name, upstream), "bad\n");
      s.manifest.sources[name].files[upstream] = { action: "copy", blob: blob("bad\n"), to };
      return true;
    }
    case "unlink": {
      const links = s.items.filter((it) => it.linkedTo !== undefined);
      if (!links.length) return false;
      const shipper = s.items[at(links).linkedTo!];
      const files = s.manifest.sources[s.names[shipper.source]].files;
      const entry = files[shipper.upstream];
      // The linked source drops the file (omit) or moves it elsewhere with `to`.
      files[shipper.upstream] = pick % 2 ? { action: "omit", blob: entry.blob, reason: "dropped" } : ({ ...entry, to: shipper.target.replace(/\.md$/, "-moved.md") } as Entry);
      return true;
    }
    case "nonUtf8": {
      const ts = s.items.filter((it) => it.kind === "transform");
      if (!ts.length) return false;
      const it = at(ts);
      const bytes = Buffer.concat([Buffer.from(it.body), Buffer.from([0xff, 0xfe])]);
      writeFileSync(join(s.vendorRoot, s.names[it.source], it.upstream), bytes);
      s.manifest.sources[s.names[it.source]].files[it.upstream] = { ...(it.entry as Entry), blob: gitBlobSha(bytes) };
      return true;
    }
    case "caseTwin": {
      const shipped = s.items.filter((it) => it.kind !== "omit");
      if (!shipped.length) return false;
      const twin = at(shipped).target.replace("skills/k", "skills/K");
      const name = s.names[pick % s.names.length];
      // Shipped with `to`, so the vendored file never shares a folder with the original on a case-insensitive volume.
      const upstream = `agents/twin${pick}.md`;
      put(join(s.vendorRoot, name, upstream), "twin\n");
      s.manifest.sources[name].files[upstream] = { action: "copy", blob: blob("twin\n"), to: twin };
      return true;
    }
    case "localSymlink": {
      const link = join(s.localDir, "skills/linked/SKILL.md");
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(join(s.root, "elsewhere.md"), link);
      writeFileSync(join(s.root, "elsewhere.md"), "x\n");
      return true;
    }
    case "vendorSymlink": {
      // Listed or not, a symlink in vendor/ is refused: a file or folder it points to is not the pinned upstream copy.
      const name = s.names[pick % s.names.length];
      const link = join(s.vendorRoot, name, "skills/linked/SKILL.md");
      mkdirSync(dirname(link), { recursive: true });
      writeFileSync(join(s.root, "elsewhere.md"), "x\n");
      symlinkSync(join(s.root, "elsewhere.md"), link);
      if (pick % 2) s.manifest.sources[name].files["skills/linked/SKILL.md"] = { action: "copy", blob: blob("x\n") };
      // A symlink to a folder too: its subtree must not be read as vendored files.
      if (pick % 3 === 0) {
        mkdirSync(join(s.root, "elsewhere/sub"), { recursive: true });
        writeFileSync(join(s.root, "elsewhere/sub/f.md"), "y\n");
        rmSync(join(s.vendorRoot, name, "skills/linked"), { recursive: true });
        symlinkSync(join(s.root, "elsewhere"), join(s.vendorRoot, name, "skills/linked"));
      }
      return true;
    }
    case "vendorFifo":
    case "localFifo": {
      const dir = m === "vendorFifo" ? join(s.vendorRoot, s.names[pick % s.names.length]) : join(s.localDir, "skills");
      mkdirSync(dir, { recursive: true });
      expect(Bun.spawnSync(["mkfifo", join(dir, "pipe")]).exitCode).toBe(0);
      return true;
    }
  }
}

describe("importer properties (Hegel)", () => {
  test("every draw removes its temporary tree, also when the case fails", () => {
    const from = made.length;
    expect(() =>
      hegel.test(cleaned((tc) => {
        const s = draw(tc);
        sync(s, "write");
        throw new Error("this case fails on purpose");
      }), { testCases: 5 }),
    ).toThrow();
    hegel.test(cleaned((tc) => { sync(draw(tc), "write"); }), { testCases: 5 });
    expect(made.length).toBeGreaterThan(from);
    expect(made.slice(from).filter((root) => existsSync(root))).toEqual([]);
  });

  test("(1) a valid setup ships exactly its vendored, transformed and local files, once each", () =>
    hegel.test(cleaned((tc) => {
      const s = draw(tc);
      sync(s, "write");
      const want: Record<string, string> = {};
      for (const it of s.items) {
        if (it.kind === "omit") continue;
        const key = it.target.slice("skills/".length);
        expect(key in want).toBe(false);
        want[key] = `${it.executable ? "x" : "-"}:${Buffer.from(it.expected).toString("base64")}`;
      }
      expect(snapshot(s.outDir)).toEqual(want);
    }), CASES), LONG);

  test("(2) any single mutation throws and leaves outDir as it was", () =>
    hegel.test(cleaned((tc) => {
      const s = draw(tc);
      sync(s, "write");
      const before = snapshot(s.outDir);
      const m = tc.draw(gs.sampledFrom(Object.keys(MUTATIONS) as Mutation[]), "mutation");
      const pick = tc.draw(gs.integers({ minValue: 0, maxValue: 1000 }), "pick");
      tc.assume(mutate(s, m, pick));
      expect(() => sync(s, "write")).toThrow(MUTATIONS[m]);
      expect(snapshot(s.outDir)).toEqual(before);
    }), CASES), LONG);

  test("(4) write over a dirty output folder gives the same tree as a clean write", () =>
    hegel.test(cleaned((tc) => {
      const s = draw(tc);
      sync(s, "write");
      const clean = snapshot(s.outDir);
      for (const f of Object.keys(clean)) if (tc.draw(gs.booleans(), "dirty")) writeFileSync(join(s.outDir, f), "changed\n");
      put(join(s.outDir, tc.draw(gs.sampledFrom(["stray.md", "k0/stray.md", "zz/deep/stray.md"]), "stray")), "stray\n");
      sync(s, "write");
      expect(snapshot(s.outDir)).toEqual(clean);
    }), CASES), LONG);

  test("(3) check passes after write and fails after any change to the output", () =>
    hegel.test(cleaned((tc) => {
      const s = draw(tc);
      sync(s, "write");
      expect(() => sync(s, "check")).not.toThrow();
      const files = Object.keys(snapshot(s.outDir));
      const change = tc.draw(gs.sampledFrom(["extra", "byte", "delete", "mode", "symlink", "danglingSymlink", "emptyDir", "fifo", "folder", "caseRename", "backslash"] as const), "change");
      const pick = tc.draw(gs.integers({ minValue: 0, maxValue: 1000 }), "pick");
      tc.assume(["extra", "symlink", "danglingSymlink", "emptyDir", "fifo"].includes(change) || files.length > 0);
      const file = join(s.outDir, files[pick % Math.max(files.length, 1)] ?? "");
      if (change === "extra") put(join(s.outDir, "extra/SKILL.md"), "x\n");
      if (change === "byte") writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from("!")]));
      if (change === "delete") unlinkSync(file);
      if (change === "mode") chmodSync(file, statSync(file).mode & 0o111 ? 0o644 : 0o755);
      // A fresh import makes no symlink and no empty folder, so either one in the output is drift.
      if (change === "symlink" || change === "danglingSymlink") {
        const at = join(s.outDir, tc.draw(gs.sampledFrom(["linked.md", "k0/linked.md", "zz/linked"]), "link at"));
        mkdirSync(dirname(at), { recursive: true });
        symlinkSync(change === "symlink" && files.length ? join(s.outDir, files[0]) : join(s.root, "nowhere"), at);
      }
      if (change === "emptyDir") mkdirSync(join(s.outDir, "empty/inner"), { recursive: true });
      if (change === "fifo") expect(Bun.spawnSync(["mkfifo", join(s.outDir, "pipe")]).exitCode).toBe(0);
      // P37: a file replaced by a folder of the same name, and a file renamed in case only.
      if (change === "folder") { unlinkSync(file); put(join(file, "inner.md"), "x\n"); }
      if (change === "caseRename") renameSync(file, join(dirname(file), "Z" + file.slice(dirname(file).length + 1)));
      // P40: a name with a backslash, which a listing that turns "\\" into "/" would read as the correct file.
      if (change === "backslash") put(join(s.outDir, files[pick % files.length].split("/").join("\\")), "x\n");
      expect(() => sync(s, "check")).toThrow(/drift between/);
    }), CASES), LONG);
});

// ---- The blind property list of 2026-12-07 (a reviewer who saw the importer and its contract, not these tests). ----
// Each test name starts with its property number. Properties already held by a test above are named in the report.
type FileSpec = { body: string | Uint8Array; entry?: unknown; mode?: number };
type Fx = { root: string; vendorRoot: string; localDir: string; outDir: string; manifest: Manifest };
const putRaw = (file: string, body: string | Uint8Array, mode = 0o644) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  chmodSync(file, mode);
};
const copyOf = (body: string | Uint8Array) => ({ action: "copy", blob: gitBlobSha(Buffer.from(body)) });

/** A small setup from literal files: each source maps vendored paths to their bytes and entry (copy when unset). */
function fixture(sources: Record<string, Record<string, FileSpec>>, local: Record<string, FileSpec> = {}): Fx {
  const root = mkdtempSync(join(tmpdir(), "pstack-sync-prop-"));
  made.push(root);
  live.push(root);
  const vendorRoot = join(root, "vendor");
  const localDir = join(root, "local");
  const manifest: Manifest = { sources: {} };
  for (const [name, files] of Object.entries(sources)) {
    mkdirSync(join(vendorRoot, name), { recursive: true });
    const entries: Record<string, unknown> = {};
    for (const [path, f] of Object.entries(files)) {
      putRaw(join(vendorRoot, name, path), f.body, f.mode);
      entries[path] = f.entry === undefined ? copyOf(f.body) : f.entry;
    }
    manifest.sources[name] = { repo: "https://example.invalid/r", path: "", commit: "2".repeat(40), files: entries as Record<string, Entry> };
  }
  for (const [path, f] of Object.entries(local)) putRaw(join(localDir, path), f.body, f.mode);
  return { root, vendorRoot, localDir, outDir: join(root, "skills"), manifest };
}

/** Every entry under dir with its full mode and kind, file bytes included. */
function tree(dir: string): Record<string, string> {
  if (!existsSync(dir)) return {};
  const out: Record<string, string> = {};
  for (const d of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const file = join(d.parentPath, d.name);
    const kind = d.isFile() ? readFileSync(file).toString("base64") : d.isDirectory() ? "dir" : "other";
    out[file.slice(dir.length + 1)] = `${(lstatSync(file).mode & 0o7777).toString(8)}:${kind}`;
  }
  return out;
}

const errorOf = (f: () => void): string => {
  try {
    f();
    return "no error";
  } catch (e) {
    return (e as Error).message;
  }
};

/** Literal replace-all, left to right, without overlaps, written apart from the importer as an oracle. */
function replaceOracle(text: string, find: string, replace: string): [string, number] {
  let out = "";
  let n = 0;
  for (let i = 0; i < text.length; ) {
    if (text.startsWith(find, i)) {
      out += replace;
      i += find.length;
      n++;
    } else out += text[i++];
  }
  return [out, n];
}

const withUmask = (mask: number, f: () => void) => {
  const old = process.umask(mask);
  try {
    f();
  } finally {
    process.umask(old);
  }
};

const BAD_ENTRIES: [string, (blob: string) => unknown, RegExp][] = [
  ["unknown action", (b) => ({ action: "Copy", blob: b }), /unknown action "Copy"/],
  ["no action", (b) => ({ blob: b }), /unknown action undefined/],
  ["null entry", () => null, /an entry must be an object/],
  ["transform without edits", (b) => ({ action: "transform", blob: b }), /a transform needs a non-empty list of edits/],
  ["transform with empty edits", (b) => ({ action: "transform", blob: b, edits: [] }), /a transform needs a non-empty list of edits/],
  ["edits not an array", (b) => ({ action: "transform", blob: b, edits: {} }), /a transform needs a non-empty list of edits/],
  ["edit null", (b) => ({ action: "transform", blob: b, edits: [null] }), /edit 1 must be an object/],
  ["replace missing", (b) => ({ action: "transform", blob: b, edits: [{ find: "x", count: 1 }] }), /edit 1: `replace` must be a string/],
  ["find a number that occurs", (b) => ({ action: "transform", blob: b, edits: [{ find: 5, replace: "y", count: 2 }] }), /edit 1: `find` must be a string/],
  ["replace a number", (b) => ({ action: "transform", blob: b, edits: [{ find: "x", replace: 5, count: 1 }] }), /edit 1: `replace` must be a string/],
  ["unknown edit key", (b) => ({ action: "transform", blob: b, edits: [{ find: "x", replace: "y", count: 1, all: true }] }), /edit 1: all is not an edit field/],
  ...([0, -1, 1.5, "1", null] as unknown[]).map((count): [string, (b: string) => unknown, RegExp] => [
    `count ${JSON.stringify(count)}`, (b) => ({ action: "transform", blob: b, edits: [{ find: "x", replace: "y", count }] }), /anchor count must be a positive integer/]),
  ["find the whole file", (b) => ({ action: "transform", blob: b, edits: [{ find: ">5 x 5", replace: "y", count: 1 }] }), /whole-file rewrite/],
  ["omit without reason", (b) => ({ action: "omit", blob: b }), /an omit needs a reason/],
  ["omit with an empty reason", (b) => ({ action: "omit", blob: b, reason: "" }), /an omit needs a reason/],
  ["to on an omit", (b) => ({ action: "omit", blob: b, reason: "r", to: "skills/b/x.md" }), /to does not belong to a omit entry/],
  ["edits on a copy", (b) => ({ action: "copy", blob: b, edits: [{ find: "x", replace: "y", count: 1 }] }), /edits does not belong to a copy entry/],
  ["misspelt key", (b) => ({ action: "omit", blob: b, reason: "r", shipedBy: "src1" }), /shipedBy does not belong to a omit entry/],
  ["blob missing", () => ({ action: "copy" }), /`blob` must be the git blob id/],
  ["to with a backslash", (b) => ({ action: "copy", blob: b, to: "skills/b\\x.md" }), /`to` must be a canonical relative path/],
  ["to the skills folder itself", (b) => ({ action: "copy", blob: b, to: "skills" }), /only files under skills\/ can ship/],
  ["to a sibling of skills", (b) => ({ action: "copy", blob: b, to: "skillsx/a.md" }), /only files under skills\/ can ship/],
  ["shippedBy on a copy", (b) => ({ action: "copy", blob: b, shippedBy: "src1" }), /shippedBy does not belong to a copy entry/],
  ["shippedBy its own source", (b) => ({ action: "omit", blob: b, reason: "r", shippedBy: "src0" }), /shippedBy names its own source/],
  ["shippedBy empty", (b) => ({ action: "omit", blob: b, reason: "r", shippedBy: "" }), /shippedBy must name a source/],
  ["shippedBy a number", (b) => ({ action: "omit", blob: b, reason: "r", shippedBy: 5 }), /shippedBy must name a source/],
  ["shippedBy no source", (b) => ({ action: "omit", blob: b, reason: "r", shippedBy: "nope" }), /shippedBy nope, but nope is not a source/],
];

type Bad = [string, (s: Fx) => void, RegExp];
const BAD_SOURCES: Bad[] = [
  ["no sources key", (s) => { delete (s.manifest as { sources?: unknown }).sources; }, /`sources` must be an object/],
  ["sources null", (s) => { (s.manifest as { sources: unknown }).sources = null; }, /`sources` must be an object/],
  ["sources an array", (s) => { (s.manifest as { sources: unknown }).sources = []; }, /`sources` must be an object/],
  ["zero sources", (s) => { s.manifest.sources = {}; }, /no source/],
  ["a source null", (s) => { (s.manifest.sources as Record<string, unknown>).src0 = null; }, /source src0: .*object/],
  ["a source a string", (s) => { (s.manifest.sources as Record<string, unknown>).src0 = "x"; }, /source src0: .*object/],
  ...["-a", "a-", "a--b", "A", "a_b", "a.b", "ü"].map((name): Bad => [`source name ${name}`, (s) => {
    s.manifest.sources[name] = s.manifest.sources.src0;
    delete s.manifest.sources.src0;
    renameSync(join(s.vendorRoot, "src0"), join(s.vendorRoot, name));
  }, /a source name is lowercase letters/]),
  ...["2".repeat(39), "2".repeat(41), "A".repeat(40), "2".repeat(64)].map((commit): Bad => [`commit ${commit.length}`, (s) => { s.manifest.sources.src0.commit = commit; }, /full 40-character commit id/]),
  ["repo empty", (s) => { s.manifest.sources.src0.repo = ""; }, /`repo` must be set/],
  ...["/x", "x/", "./x", "x//y", ".."].map((path): Bad => [`path ${path}`, (s) => { s.manifest.sources.src0.path = path; }, /`path` must be "" or a canonical relative path/]),
  ["a stray folder in vendor/", (s) => { mkdirSync(join(s.vendorRoot, "stray")); }, /not a manifest source: vendor\/stray/],
  ["a stray file in vendor/", (s) => { writeFileSync(join(s.vendorRoot, ".DS_Store"), ""); }, /not a manifest source: vendor\/\.DS_Store/],
  ["a source with no folder", (s) => { rmSync(join(s.vendorRoot, "src0"), { recursive: true }); }, /no vendored folder: vendor\/src0/],
  ["a source folder that is a file", (s) => { rmSync(join(s.vendorRoot, "src0"), { recursive: true }); writeFileSync(join(s.vendorRoot, "src0"), ""); }, /no vendored folder: vendor\/src0/],
  ["a source folder that is a symlink", (s) => {
    renameSync(join(s.vendorRoot, "src0"), join(s.root, "real"));
    symlinkSync(join(s.root, "real"), join(s.vendorRoot, "src0"));
  }, /no vendored folder: vendor\/src0/],
];

describe("blind property list (Hegel)", () => {
  // P39, read as git stores modes: git keeps only the execute bit, so a checkout under umask 002 holds 664 and 775
  // files. --check compares the execute bit only; the write itself still makes exactly 755 or 644 (P5).
  test("P39 the same tree with group-write or other non-execute bits changed passes --check, a flipped execute bit is drift", () =>
    hegel.test(cleaned((tc) => {
      const s = draw(tc);
      sync(s, "write");
      const files = Object.keys(snapshot(s.outDir));
      tc.assume(files.length > 0);
      for (const f of files) {
        const p = join(s.outDir, f);
        const x = statSync(p).mode & 0o111;
        chmodSync(p, x ? tc.draw(gs.sampledFrom([0o775, 0o777, 0o700, 0o751]), "x mode") : tc.draw(gs.sampledFrom([0o664, 0o666, 0o600, 0o640, 0o444]), "plain mode"));
      }
      expect(() => sync(s, "check")).not.toThrow();
      const p = join(s.outDir, files[tc.draw(gs.integers({ minValue: 0, maxValue: files.length - 1 }), "flip")]);
      chmodSync(p, statSync(p).mode & 0o111 ? 0o664 : 0o775);
      expect(() => sync(s, "check")).toThrow(/ {2}mode: /);
    }), CASES), LONG);

  test("P1 gitBlobSha equals git hash-object for any bytes", () =>
    hegel.test((tc) => {
      const bytes = Buffer.from(tc.draw(gs.binary({ maxSize: 300 }), "bytes"));
      const git = Bun.spawnSync(["git", "hash-object", "--stdin"], { stdin: bytes });
      expect(gitBlobSha(bytes)).toBe(git.stdout.toString().trim());
    }, { testCases: 40 }), LONG);

  test("P2 a copy entry ships the vendored bytes unchanged, binary included", () =>
    hegel.test(cleaned((tc) => {
      const body = tc.draw(gs.binary({ maxSize: 200 }), "bytes");
      const moved = tc.draw(gs.booleans(), "to");
      const entry = { ...copyOf(body), ...(moved ? { to: "skills/b/moved.bin" } : {}) };
      const s = fixture({ src0: { [moved ? "assets/a.bin" : "skills/a/a.bin"]: { body, entry } } });
      sync(s, "write");
      expect(readFileSync(join(s.outDir, moved ? "b/moved.bin" : "a/a.bin")).equals(Buffer.from(body))).toBe(true);
      expect(() => sync(s, "check")).not.toThrow();
    }), CASES), LONG);

  test("P3 a transform applies its edits in order as literal replace-all, or refuses an edit that cannot apply", () =>
    hegel.test(cleaned((tc) => {
      const bom = tc.draw(gs.booleans(), "bom") ? "\uFEFF" : "";
      const text = bom + tc.draw(gs.text({ alphabet: "abé\r\n", maxSize: 16 }), "text");
      const n = tc.draw(gs.integers({ minValue: 1, maxValue: 3 }), "edits");
      const edits: { find: string; replace: string; count: number }[] = [];
      let cur = text;
      let refused = false;
      for (let i = 0; i < n; i++) {
        const find = tc.draw(gs.text({ alphabet: "abé", minSize: 1, maxSize: 3 }), "find");
        const replace = tc.draw(gs.text({ alphabet: "abé$&1", maxSize: 3 }), "replace");
        const [next, count] = replaceOracle(cur, find, replace);
        edits.push({ find, replace, count: Math.max(count, 1) });
        if (count === 0 || find === cur) { refused = true; break; }
        cur = next;
      }
      const s = fixture({ src0: { "skills/a/x.md": { body: text, entry: { action: "transform", blob: blob(text), edits } } } });
      if (refused) expect(() => sync(s, "write")).toThrow(/anchor count mismatch|whole-file rewrite/);
      else {
        sync(s, "write");
        expect(readFileSync(join(s.outDir, "a/x.md"), "utf8")).toBe(cur);
      }
    }), CASES), LONG);

  test("P5 a shipped file is 755 exactly when its input has an execute bit, else 644, whatever the umask", () =>
    hegel.test(cleaned((tc) => {
      const mode = tc.draw(gs.sampledFrom([0o700, 0o744, 0o711, 0o600, 0o444, 0o755, 0o644, 0o664, 0o750, 0o701]), "mode");
      const mask = tc.draw(gs.sampledFrom([0o077, 0o022, 0o002, 0o000]), "umask");
      const kind = tc.draw(gs.sampledFrom(["copy", "transform", "moved", "local"] as const), "kind");
      const body = ">xA";
      const entry = kind === "transform" ? { action: "transform", blob: blob(body), edits: [{ find: "A", replace: "B", count: 1 }] } : kind === "moved" ? { ...copyOf(body), to: "skills/a/x.md" } : undefined;
      const s = kind === "local" ? fixture({ src0: {} }, { "skills/a/x.md": { body, mode } }) : fixture({ src0: { [kind === "moved" ? "bin/x" : "skills/a/x.md"]: { body, entry, mode } } });
      withUmask(mask, () => sync(s, "write"));
      expect((statSync(join(s.outDir, "a/x.md")).mode & 0o7777).toString(8)).toBe((mode & 0o111 ? 0o755 : 0o644).toString(8));
    }), CASES), LONG);

  test("P6 after a write the output holds exactly the shipped files, whatever was there before", () =>
    hegel.test(cleaned((tc) => {
      const s = fixture({ src0: { "skills/a/x.md": { body: "x\n" } } }, { "skills/l/y.md": { body: "y\n" } });
      const before = tc.draw(gs.sampledFrom(["absent", "stray", "symlink", "emptyDir", "readOnly", "file", "linkToFolder"] as const), "before");
      if (before !== "absent" && before !== "file" && before !== "linkToFolder") mkdirSync(join(s.outDir, "a"), { recursive: true });
      if (before === "stray") put(join(s.outDir, "zz/deep/stray.md"), "s\n");
      if (before === "symlink") symlinkSync(join(s.root, "nowhere"), join(s.outDir, "a/link.md"));
      if (before === "emptyDir") mkdirSync(join(s.outDir, "zz/empty"), { recursive: true });
      if (before === "readOnly") { put(join(s.outDir, "a/x.md"), "old\n"); chmodSync(join(s.outDir, "a/x.md"), 0o444); }
      if (before === "file") writeFileSync(s.outDir, "not a folder\n");
      if (before === "linkToFolder") { mkdirSync(join(s.root, "real")); symlinkSync(join(s.root, "real"), s.outDir); }
      sync(s, "write");
      expect(lstatSync(s.outDir).isDirectory()).toBe(true);
      expect(Object.fromEntries(Object.entries(tree(s.outDir)).map(([k, v]) => [k, v.split(":")[1]]))).toEqual({
        a: "dir", "a/x.md": Buffer.from("x\n").toString("base64"), l: "dir", "l/y.md": Buffer.from("y\n").toString("base64"),
      });
      expect(() => sync(s, "check")).not.toThrow();
    }), CASES), LONG);

  test("P8 the output does not depend on the order of sources, files or entry fields in the manifest", () =>
    hegel.test(cleaned((tc) => {
      const s = draw(tc);
      const shuffle = <T>(xs: T[], label: string) => tc.draw(gs.permutations(xs), label);
      const reordered: Manifest = { sources: {} };
      for (const name of shuffle(Object.keys(s.manifest.sources), "sources")) {
        const src = s.manifest.sources[name];
        const files: Record<string, Entry> = {};
        for (const p of shuffle(Object.keys(src.files), "files"))
          files[p] = Object.fromEntries(Object.entries(src.files[p]).reverse()) as Entry;
        reordered.sources[name] = { files, commit: src.commit, path: src.path, repo: src.repo };
      }
      const flat = (m: Map<string, { bytes: Buffer; executable: boolean }>) =>
        Object.fromEntries([...m].map(([k, v]) => [k, `${v.executable}:${v.bytes.toString("base64")}`]));
      const keys = (m: Map<string, unknown>) => [...m.keys()];
      const a = buildOutput(s.vendorRoot, reordered, s.localDir);
      const b = buildOutput(s.vendorRoot, s.manifest, s.localDir);
      expect(flat(a)).toEqual(flat(b));
      // Order-dependent oracles: the output lists its files in the same order, and with two faults in two sources the
      // first one reported is the same, whichever order the manifest names them in.
      expect(keys(a)).toEqual(keys(b));
      for (const name of s.names) {
        const bad = `skills/bad-${name}/x.md`;
        put(join(s.vendorRoot, name, bad), name);
        s.manifest.sources[name].files[bad] = { action: "copy", blob: blob("other") };
        reordered.sources[name].files[bad] = s.manifest.sources[name].files[bad];
      }
      const first = errorOf(() => buildOutput(s.vendorRoot, s.manifest, s.localDir));
      expect(first).toMatch(/^blob mismatch for src0:skills\/bad-src0\/x\.md/);
      expect(errorOf(() => buildOutput(s.vendorRoot, reordered, s.localDir))).toBe(first);
    }), CASES), LONG);

  // P9 holds by construction (both modes call buildOutput before anything else); it stays as a guard on that shape.
  // The part that can fail is P35: a refused write leaves outDir and its parent as they were.
  test("P9 P35 write and check refuse a mutation with the same error, and a refused write changes nothing beside outDir", () =>
    hegel.test(cleaned((tc) => {
      const s = draw(tc);
      sync(s, "write");
      const m = tc.draw(gs.sampledFrom(Object.keys(MUTATIONS) as Mutation[]), "mutation");
      const pick = tc.draw(gs.integers({ minValue: 0, maxValue: 1000 }), "pick");
      tc.assume(mutate(s, m, pick));
      const out = tree(s.outDir);
      const beside = readdirSync(s.root).sort();
      const written = errorOf(() => sync(s, "write"));
      expect(written).toMatch(MUTATIONS[m]);
      expect(errorOf(() => sync(s, "check"))).toBe(written);
      expect(tree(s.outDir)).toEqual(out);
      expect(readdirSync(s.root).sort()).toEqual(beside);
    }), CASES), LONG);

  test("P11 an omit in one source, tied with shippedBy or not, does not block another source that ships the path", () =>
    hegel.test(cleaned((tc) => {
      const tied = tc.draw(gs.booleans(), "shippedBy");
      const moved = tc.draw(gs.booleans(), "to");
      const theirs = tc.draw(gs.text({ maxSize: 8 }), "theirs");
      const omit = { action: "omit", blob: blob("mine\n"), reason: "r", ...(tied ? { shippedBy: "src1" } : {}) };
      const s = fixture({
        src0: { "skills/a/x.md": { body: "mine\n", entry: omit } },
        src1: { [moved ? "agents/x.md" : "skills/a/x.md"]: { body: theirs, entry: { ...copyOf(theirs), ...(moved ? { to: "skills/a/x.md" } : {}) } } },
      });
      sync(s, "write");
      expect(readFileSync(join(s.outDir, "a/x.md"), "utf8")).toBe(theirs);
    }), CASES), LONG);

  // SYNCING.md: the import fails when a local file "ships to the path of an upstream file (shipped or omitted)"; a
  // copy or transform that moves its file with `to` leaves that upstream path to no one, and a local file there would
  // stand in for the upstream file. The original path is matched case-folded, as P30 matches targets.
  test("P45 a local file at the original path of an upstream file moved with `to` is refused, by write and check", () =>
    hegel.test(cleaned((tc) => {
      const action = tc.draw(gs.sampledFrom(["copy", "transform"] as const), "action");
      const [path, localPath] = tc.draw(gs.sampledFrom([
        ["skills/a/x.md", "skills/a/x.md"], ["skills/a/x.md", "skills/A/X.md"], ["skills/k\u00e9/x.md", "skills/ke\u0301/x.md"], ["skills/a/b/c.md", "skills/a/b/c.md"],
      ] as const), "paths");
      const to = tc.draw(gs.sampledFrom(["skills/a/x-moved.md", "skills/z/x.md", "skills/a/b/c/d.md"]), "to");
      const theirs = "up " + tc.draw(lower(8), "theirs");
      const mine = tc.draw(lower(8), "mine");
      const entry = action === "copy" ? { ...copyOf(theirs), to } : { action, blob: blob(theirs), to, edits: [{ find: "up", replace: "UP", count: 1 }] };
      const s = fixture({ src0: { [path]: { body: theirs, entry } } }, { [localPath]: { body: mine } });
      const mode = tc.draw(gs.sampledFrom(["write", "check"] as const), "mode");
      const before = tree(s.outDir);
      expect(() => sync(s, mode)).toThrow(/is the original path of src0:.*, which the manifest moves to .*; a local file cannot ship in its place/);
      expect(tree(s.outDir)).toEqual(before);
    }), CASES), LONG);

  test("P14 sources with no shipped file give an empty output, and check passes on an empty or absent outDir", () =>
    hegel.test(cleaned((tc) => {
      const n = tc.draw(gs.integers({ minValue: 0, maxValue: 3 }), "omits");
      const files: Record<string, FileSpec> = {};
      for (let i = 0; i < n; i++) files[`skills/o${i}/f.md`] = { body: `${i}`, entry: { action: "omit", blob: blob(`${i}`), reason: "r" } };
      const s = fixture({ src0: files });
      expect(() => sync(s, "check")).not.toThrow();
      expect(existsSync(s.outDir)).toBe(false);
      sync(s, "write");
      expect(readdirSync(s.outDir)).toEqual([]);
      expect(() => sync(s, "check")).not.toThrow();
    }), CASES), LONG);

  test("P15 P16 check writes nothing anywhere, and write never touches vendor/ or local/", () =>
    hegel.test(cleaned((tc) => {
      const s = draw(tc);
      const state = tc.draw(gs.sampledFrom(["absent", "clean", "drift", "refused"] as const), "state");
      if (state !== "absent") sync(s, "write");
      if (state === "drift") put(join(s.outDir, "stray.md"), "s\n");
      if (state === "refused") tc.assume(mutate(s, tc.draw(gs.sampledFrom(Object.keys(MUTATIONS) as Mutation[]), "mutation"), 7));
      const all = tree(s.root);
      errorOf(() => sync(s, "check"));
      expect(tree(s.root)).toEqual(all);
      const inputs = [tree(s.vendorRoot), tree(s.localDir)];
      errorOf(() => sync(s, "write"));
      expect([tree(s.vendorRoot), tree(s.localDir)]).toEqual(inputs);
    }), CASES), LONG);

  test("P18 P19 P20 P21 a malformed manifest source or vendor/ folder is refused with its own error, never a TypeError", () =>
    hegel.test(cleaned((tc) => {
      const [, bad, want] = tc.draw(gs.sampledFrom(BAD_SOURCES), "case");
      const s = fixture({ src0: { "skills/a/x.md": { body: "x\n" } } });
      sync(s, "write");
      const out = tree(s.outDir);
      bad(s);
      expect(errorOf(() => sync(s, "write"))).toMatch(want);
      expect(errorOf(() => sync(s, "check"))).toMatch(want);
      expect(tree(s.outDir)).toEqual(out);
    }), CASES), LONG);

  test("P24 P25 P27 P28 P29 P34 a malformed entry is refused with an error that names <source>:<path>, and never hangs", () =>
    hegel.test(cleaned((tc) => {
      const [, make, want] = tc.draw(gs.sampledFrom(BAD_ENTRIES), "case");
      const body = ">5 x 5";
      const s = fixture({ src0: { "skills/a/x.md": { body, entry: make(blob(body)) } }, src1: { "skills/b/y.md": { body: "y" } } });
      const message = errorOf(() => sync(s, "write"));
      // The error starts with the label of the bad entry and goes on with the error of this case.
      expect(message).toMatch(new RegExp(`^src0:skills/a/x\\.md(?:: | -> \\S+: )(?:${want.source})`));
      expect(existsSync(s.outDir)).toBe(false);
    }), CASES), LONG);

  test("P26 a transform refuses bytes that are not UTF-8 and keeps a byte order mark", () =>
    hegel.test(cleaned((tc) => {
      const bad = tc.draw(gs.sampledFrom([[0x80], [0xe2, 0x82], [0xc0, 0xaf], [0xed, 0xa0, 0x80], [0xff, 0xfe, 0x78, 0x00], [0xf8, 0x88, 0x80, 0x80, 0x80]]), "bytes");
      const valid = tc.draw(gs.booleans(), "valid");
      const text = Buffer.from(">x");
      const bytes = valid ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), text]) : Buffer.concat([text, Buffer.from(bad)]);
      const s = fixture({ src0: { "skills/a/x.md": { body: bytes, entry: { action: "transform", blob: gitBlobSha(bytes), edits: [{ find: "x", replace: "y", count: 1 }] } } } });
      if (!valid) expect(() => sync(s, "write")).toThrow(/a transform needs valid UTF-8/);
      else {
        sync(s, "write");
        expect(readFileSync(join(s.outDir, "a/x.md")).equals(Buffer.from([0xef, 0xbb, 0xbf, 0x3e, 0x79]))).toBe(true);
      }
    }), CASES), LONG);

  test("P30 two targets that are one file on a case-insensitive disk are refused", () =>
    hegel.test(cleaned((tc) => {
      const [a, b] = tc.draw(gs.sampledFrom([
        ["Aa.md", "aa.md"], ["xΣ.md", "xσ.md"], ["xς.md", "xσ.md"], ["xΣ.md", "xς.md"], ["\u00e9.md", "e\u0301.md"], ["\u00c9.md", "e\u0301.md"], ["k\u00e9/f.md", "ke\u0301/f.md"],
      ] as const), "twins");
      const how = tc.draw(gs.sampledFrom(["one source", "two sources", "local"] as const), "how");
      const first = { body: "1", entry: { ...copyOf("1"), to: `skills/t/${a}` } };
      const second = { body: "2", entry: { ...copyOf("2"), to: `skills/t/${b}` } };
      const s = how === "one source" ? fixture({ src0: { "agents/1.md": first, "agents/2.md": second } })
        : how === "two sources" ? fixture({ src0: { "agents/1.md": first }, src1: { "agents/2.md": second } })
        : fixture({ src0: { "agents/1.md": first } }, { [`skills/t/${b}`]: { body: "2" } });
      expect(() => sync(s, "write")).toThrow(/already ships from/);
    }), CASES), LONG);

  test("P30 names that are distinct files on a case-insensitive disk both ship", () =>
    hegel.test(cleaned((tc) => {
      const [a, b] = tc.draw(gs.sampledFrom([
        ["\u00e9.md", "e.md"], ["e\u0301.md", "e.md"], ["a.md", "b.md"], ["xσ.md", "xs.md"], ["\u00c5.md", "A.md"], ["n\u0303.md", "n.md"], ["k\u00e9/f.md", "ke/f.md"],
      ] as const), "distinct");
      const how = tc.draw(gs.sampledFrom(["one source", "two sources", "local"] as const), "how");
      const first = { body: "1", entry: { ...copyOf("1"), to: `skills/t/${a}` } };
      const second = { body: "2", entry: { ...copyOf("2"), to: `skills/t/${b}` } };
      const s = how === "one source" ? fixture({ src0: { "agents/1.md": first, "agents/2.md": second } })
        : how === "two sources" ? fixture({ src0: { "agents/1.md": first }, src1: { "agents/2.md": second } })
        : fixture({ src0: { "agents/1.md": first } }, { [`skills/t/${b}`]: { body: "2" } });
      const out = buildOutput(s.vendorRoot, s.manifest, s.localDir);
      expect(out.get(`t/${a}`)?.bytes.toString()).toBe("1");
      expect(out.get(`t/${b}`)?.bytes.toString()).toBe("2");
    }), CASES), LONG);

  test("P31 a target beneath another file's target is refused, in either order, across case and local/", () =>
    hegel.test(cleaned((tc) => {
      const [outer, inner] = tc.draw(gs.sampledFrom([["skills/n/f", "skills/n/f/g.md"], ["skills/N/f", "skills/n/f/g/h.md"], ["skills/n/F", "skills/n/f/g.md"]] as const), "pair");
      const localOne = tc.draw(gs.sampledFrom(["none", "outer", "inner"] as const), "local");
      const up = (to: string, i: number) => ({ [`agents/${i}.md`]: { body: `${i}`, entry: { ...copyOf(`${i}`), to } } });
      const s = localOne === "none" ? fixture({ src0: { ...up(outer, 1), ...up(inner, 2) } })
        : localOne === "outer" ? fixture({ src0: up(inner, 2) }, { [outer]: { body: "o" } })
        : fixture({ src0: up(outer, 1) }, { [inner]: { body: "i" } });
      expect(() => sync(s, "write")).toThrow(/ships beneath the file target/);
    }), CASES), LONG);

  test("P36 a write that fails while staging leaves outDir as it was and no stage folder", () =>
    hegel.test(cleaned((tc) => {
      const s = fixture({ src0: { "skills/a/x.md": { body: "x\n" } } });
      sync(s, "write");
      const out = tree(s.outDir);
      const len = tc.draw(gs.integers({ minValue: 256, maxValue: 400 }), "name length");
      putRaw(join(s.vendorRoot, "src0", "agents/long.md"), "l");
      s.manifest.sources.src0.files["agents/long.md"] = { ...copyOf("l"), to: `skills/a/${"n".repeat(len)}.md` } as Entry;
      expect(() => sync(s, "write")).toThrow();
      expect(tree(s.outDir)).toEqual(out);
      expect(readdirSync(s.root).filter((n) => n.startsWith(".sync-stage-"))).toEqual([]);
    }), { testCases: 20 }), LONG);

  test("P41 check on an outDir that is a file reports drift", () =>
    hegel.test(cleaned((tc) => {
      const s = fixture({ src0: { "skills/a/x.md": { body: "x\n" } } });
      writeFileSync(s.outDir, tc.draw(gs.text({ maxSize: 8 }), "bytes"));
      expect(() => sync(s, "check")).toThrow(/drift between/);
    }), { testCases: 20 }), LONG);

  test("P44 a write leaves outDir and every folder in it at mode 755, whatever the umask", () =>
    hegel.test(cleaned((tc) => {
      const s = draw(tc);
      withUmask(tc.draw(gs.sampledFrom([0o077, 0o022, 0o027, 0o002]), "umask"), () => sync(s, "write"));
      const dirs = [s.outDir, ...readdirSync(s.outDir, { recursive: true, withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(d.parentPath, d.name))];
      for (const d of dirs) expect((statSync(d).mode & 0o7777).toString(8)).toBe("755");
    }), CASES), LONG);

  test("P42 P43 the command line takes only --check; it exits 0 on success, names every pin, and non-zero on a refusal or drift", () =>
    hegel.test(cleaned((tc) => {
      const s = fixture({ src0: { "skills/a/x.md": { body: "x\n" } }, src1: { "skills/b/y.md": { body: "y\n" } } });
      mkdirSync(join(s.root, "scripts"));
      cpSync(join(import.meta.dir, "../scripts/sync.ts"), join(s.root, "scripts/sync.ts"));
      put(join(s.root, "sync/manifest.json"), JSON.stringify(s.manifest));
      const run = (...args: string[]) => Bun.spawnSync([process.execPath, join(s.root, "scripts/sync.ts"), ...args], { cwd: s.root });
      const odd = tc.draw(gs.oneOf(gs.sampledFrom(["--chek", "-c", "--check=1", "--dry-run", "check", "--CHECK", "--write"]), gs.text({ alphabet: "-=abck CHEK.é1", minSize: 1, maxSize: 8 })), "argument");
      const args = tc.draw(gs.sampledFrom([[odd], ["--check", odd], [odd, "--check"]]), "arguments");
      const refused = run(...args);
      expect(refused.exitCode).toBe(2);
      expect(refused.stderr.toString()).toContain("usage: bun scripts/sync.ts [--check]");
      expect(existsSync(s.outDir)).toBe(false);
      const wrote = run();
      expect(wrote.exitCode).toBe(0);
      for (const name of ["src0", "src1"]) expect(wrote.stdout.toString()).toContain(`${name} (https://example.invalid/r@${"2".repeat(40)})`);
      expect(run("--check").exitCode).toBe(0);
      const broken = tc.draw(gs.sampledFrom(["drift", "refusal"] as const), "broken");
      if (broken === "drift") writeFileSync(join(s.outDir, "a/x.md"), "changed\n");
      else writeFileSync(join(s.vendorRoot, "src1/skills/b/y.md"), "changed\n");
      expect(run("--check").exitCode).toBe(1);
    }), { testCases: 12 }), LONG);
});

// ---- The property list of 2026-12-08 (a reviewer who saw scripts/sync.ts and SYNCING.md, not these tests). ----
// Its findings F1 to F5: every path rule decided "one file on the disk" with a key that folds less than APFS does
// (`ſ`/`s`, `ß`/`ss`, `ﬁ`/`fi`, the Greek symbol letters, ...), and shippedBy did not fold at all.
// Pairs of names that a case-insensitive APFS volume treats as one file, beyond the case, normal form and final sigma
// of P30. Each is [a, b] with a different code point sequence; P53 checks the key against the disk itself.
const DISK_TWINS = [
  ["s", "\u017f"], ["ss", "\u00df"], ["SS", "\u1e9e"], ["\u00df", "\u1e9e"], ["fi", "\ufb01"], ["st", "\ufb06"], ["\u03b2", "\u03d0"], ["\u03b8", "\u03d1"],
  ["\u03c6", "\u03d5"], ["\u03c0", "\u03d6"], ["\u03ba", "\u03f0"], ["\u03c1", "\u03f1"], ["\u03b5", "\u03f5"], ["\u03b9", "\u0345"], ["\u03b9", "\u1fbe"],
  ["\u0432", "\u1c80"], ["\ua64b", "\u1c88"], ["\u1e61", "\u1e9b"], ["\u00b5", "\u03bc"], ["\u0565\u0582", "\u0587"], ["\u1f00\u03b9", "\u1f80"],
  ["A", "a"], ["\u00e9", "e\u0301"], ["x\u03c3", "x\u03c2"],
] as const;
// Names APFS keeps apart, which a naive upper-then-lower fold would join: the dotless i and the dotted capital I.
const DISK_APART = [["i", "\u0131"], ["I", "\u0131"], ["i", "\u0130"], ["\u0131", "\u0130"], ["s", "\u00df"], ["\u00e9", "e"]] as const;
const twin = (tc: TestCase, pairs: readonly (readonly [string, string])[]) => {
  const [a, b] = tc.draw(gs.sampledFrom(pairs), "pair");
  return tc.draw(gs.booleans(), "swap") ? [b, a] : [a, b];
};
// The pair in a folder name or in a file name.
const placed = (tc: TestCase, [a, b]: string[]) => (tc.draw(gs.booleans(), "in folder") ? [`skills/${a}/x.md`, `skills/${b}/x.md`] : [`skills/a/${a}.md`, `skills/a/${b}.md`]);

describe("property list of 2026-12-08 (Hegel)", () => {
  // Entries 1, 2, 3 and F1: the ee8aacd rule holds for every spelling that is one file on the disk.
  test("P46 a local file at any spelling the disk folds onto the original path of a file moved with `to` is refused", () =>
    hegel.test(cleaned((tc) => {
      const [path, localPath] = placed(tc, twin(tc, DISK_TWINS));
      const action = tc.draw(gs.sampledFrom(["copy", "transform"] as const), "action");
      const theirs = "up x";
      const to = "skills/z/moved.md";
      const entry = action === "copy" ? { ...copyOf(theirs), to } : { action, blob: blob(theirs), to, edits: [{ find: "up", replace: "UP", count: 1 }] };
      const s = fixture({ src0: { [path]: { body: theirs, entry } } }, { [localPath]: { body: "mine" } });
      const mode = tc.draw(gs.sampledFrom(["write", "check"] as const), "mode");
      expect(() => sync(s, mode)).toThrow(/is the original path of src0:.*; a local file cannot ship in its place/);
      expect(existsSync(s.outDir)).toBe(false);
    }), CASES), LONG);

  // Entry 2, the other direction: names the disk keeps apart never collide, in any path rule; shippedBy needs the path.
  test("P47 names the disk keeps apart (dotless i, dotted capital I) are two files for every path rule", () =>
    hegel.test(cleaned((tc) => {
      const [a, b] = placed(tc, twin(tc, DISK_APART));
      const rule = tc.draw(gs.sampledFrom(["moved", "omitted", "targets", "shippedBy"] as const), "rule");
      if (rule === "shippedBy") {
        const s = fixture({ src0: { [a]: { body: "0", entry: { action: "omit", blob: blob("0"), reason: "r", shippedBy: "src1" } } }, src1: { [b]: { body: "1" } } });
        expect(() => sync(s, "write")).toThrow(/shippedBy src1, but src1 does not ship/);
        return;
      }
      const up = rule === "moved" ? { ...copyOf("0"), to: "skills/z/moved.md" } : rule === "omitted" ? { action: "omit", blob: blob("0"), reason: "r" } : copyOf("0");
      const s = fixture({ src0: { [a]: { body: "0", entry: up } } }, { [b]: { body: "1" } });
      sync(s, "write");
      expect(readFileSync(join(s.outDir, b.slice("skills/".length)), "utf8")).toBe("1");
      expect(() => sync(s, "check")).not.toThrow();
    }), CASES), LONG);

  // Entry 12 and F2.
  test("P48 a local file at any spelling the disk folds onto an omitted upstream path is refused", () =>
    hegel.test(cleaned((tc) => {
      const [path, localPath] = placed(tc, twin(tc, DISK_TWINS));
      const tied = tc.draw(gs.booleans(), "shippedBy");
      const omit = { action: "omit", blob: blob("0"), reason: "r", ...(tied ? { shippedBy: "src1" } : {}) };
      const s = fixture({ src0: { [path]: { body: "0", entry: omit } }, ...(tied ? { src1: { [path]: { body: "1" } } } : {}) }, { [localPath]: { body: "mine" } });
      const mode = tc.draw(gs.sampledFrom(["write", "check"] as const), "mode");
      expect(() => sync(s, mode)).toThrow(/is an upstream file that the manifest omits .*; a local file cannot ship in its place/);
      expect(existsSync(s.outDir)).toBe(false);
    }), CASES), LONG);

  // Entry 13 and F3: two outputs never go into one file.
  test("P49 two targets the disk folds into one file are refused, in one source, two sources, or upstream and local/", () =>
    hegel.test(cleaned((tc) => {
      const [a, b] = placed(tc, twin(tc, DISK_TWINS));
      const how = tc.draw(gs.sampledFrom(["one source", "two sources", "local", "local without to"] as const), "how");
      const first = { body: "1", entry: { ...copyOf("1"), to: a } };
      const second = { body: "2", entry: { ...copyOf("2"), to: b } };
      const s = how === "one source" ? fixture({ src0: { "agents/1.md": first, "agents/2.md": second } })
        : how === "two sources" ? fixture({ src0: { "agents/1.md": first }, src1: { "agents/2.md": second } })
        : how === "local" ? fixture({ src0: { "agents/1.md": first } }, { [b]: { body: "2" } })
        : fixture({ src0: { [a]: { body: "1" } } }, { [b]: { body: "2" } });
      const mode = tc.draw(gs.sampledFrom(["write", "check"] as const), "mode");
      expect(() => sync(s, mode)).toThrow(/already ships from/);
      expect(existsSync(s.outDir)).toBe(false);
    }), CASES), LONG);

  // Entry 14: a write that succeeds is followed by a passing check, and ships every target as its own file.
  test("P50 over names drawn from folding letters, a write that succeeds ships every file and the check after it passes", () =>
    hegel.test(cleaned((tc) => {
      const name = () => tc.draw(gs.text({ alphabet: tc.draw(gs.sampledFrom(["sS\u017f\u00df\u1e9e", "fi\ufb01", "Ii\u0131\u0130\u0307", "\u03c3\u03c2\u03a3\u03b2\u03d0\u0345\u03b9\u1fbe", "e\u0301\u00e9E"]), "letters"), minSize: 1, maxSize: 2 }), "name");
      const path = () => (tc.draw(gs.booleans(), "in folder") ? `skills/${name()}/x.md` : `skills/a/${name()}.md`);
      const [a, b] = [path(), path()];
      tc.assume(a !== b);
      const local = tc.draw(gs.booleans(), "local");
      const first = { "agents/1.md": { body: "1", entry: { ...copyOf("1"), to: a } } };
      const s = local ? fixture({ src0: first }, { [b]: { body: "2" } }) : fixture({ src0: first, src1: { "agents/2.md": { body: "2", entry: { ...copyOf("2"), to: b } } } });
      if (errorOf(() => sync(s, "write")) !== "no error") return;
      expect(errorOf(() => sync(s, "check"))).toBe("no error");
      expect(readFileSync(join(s.outDir, a.slice(7)), "utf8")).toBe("1");
      expect(readFileSync(join(s.outDir, b.slice(7)), "utf8")).toBe("2");
    }), { testCases: 200 }), LONG);

  // Entry 15 and F5: the beneath-a-file check folds like the disk, so buildOutput refuses what staging cannot write.
  test("P51 a target beneath a file target that the disk folds onto the same name is refused before staging, by write and check", () =>
    hegel.test(cleaned((tc) => {
      const [a, b] = twin(tc, DISK_TWINS);
      const localOne = tc.draw(gs.booleans(), "local inner");
      const up = (to: string, i: number) => ({ [`agents/${i}.md`]: { body: `${i}`, entry: { ...copyOf(`${i}`), to } } });
      const s = localOne ? fixture({ src0: up(`skills/n/${a}`, 1) }, { [`skills/n/${b}/g.md`]: { body: "i" } }) : fixture({ src0: { ...up(`skills/n/${a}`, 1), ...up(`skills/n/${b}/g.md`, 2) } });
      const mode = tc.draw(gs.sampledFrom(["write", "check"] as const), "mode");
      expect(() => sync(s, mode)).toThrow(/ships beneath the file target/);
    }), CASES), LONG);

  // Entry 16 and F4: shippedBy uses the same key as every other path rule.
  test("P52 an omit's shippedBy holds when the named source ships a spelling the disk folds onto the omitted path, and names a real source", () =>
    hegel.test(cleaned((tc) => {
      const [path, shipped] = placed(tc, twin(tc, DISK_TWINS));
      const by = tc.draw(gs.sampledFrom(["src1", "__proto__", "constructor", "toString"]), "shippedBy");
      const s = fixture({ src0: { [path]: { body: "0", entry: { action: "omit", blob: blob("0"), reason: "r", shippedBy: by } } }, src1: { [shipped]: { body: "1" } } });
      if (by !== "src1") {
        expect(() => sync(s, "write")).toThrow(new RegExp(`shippedBy ${by}, but ${by} is not a source`));
        return;
      }
      sync(s, "write");
      expect(readFileSync(join(s.outDir, shipped.slice(7)), "utf8")).toBe("1");
      expect(() => sync(s, "check")).not.toThrow();
    }), CASES), LONG);

  // Entry 4: several sources move one original path; the error names every mover.
  test("P54 when several sources move one original path, a local file there is refused and the error names each mover", () =>
    hegel.test(cleaned((tc) => {
      const [path, localPath] = placed(tc, twin(tc, DISK_TWINS));
      const t = { action: "transform", blob: blob("up x"), to: "skills/t/two.md", edits: [{ find: "up", replace: "UP", count: 1 }] };
      const s = fixture({ src0: { [path]: { body: "up x", entry: { ...copyOf("up x"), to: "skills/t/one.md" } } }, src1: { [path]: { body: "up x", entry: t } } }, { [localPath]: { body: "mine" } });
      const message = errorOf(() => sync(s, tc.draw(gs.sampledFrom(["write", "check"] as const), "mode")));
      expect(message).toContain("src0:" + path);
      expect(message).toContain("src1:" + path);
      expect(message).toMatch(/a local file cannot ship in its place/);
    }), CASES), LONG);

  // Entry 5: `to` equal to the path is no move, but a local file there still collides; `to` in another spelling is a move.
  test("P55 a local file at a path whose `to` is that path, or a spelling the disk folds onto it, is refused", () =>
    hegel.test(cleaned((tc) => {
      const [path, to] = tc.draw(gs.booleans(), "same") ? ["skills/a/x.md", "skills/a/x.md"] : placed(tc, twin(tc, DISK_TWINS));
      const localAt = tc.draw(gs.sampledFrom([path, to]), "local at");
      const s = fixture({ src0: { [path]: { body: "up", entry: { ...copyOf("up"), to } } } }, { [localAt]: { body: "mine" } });
      expect(() => sync(s, "write")).toThrow(/already ships from|is the original path of/);
      expect(existsSync(s.outDir)).toBe(false);
    }), CASES), LONG);

  // Entry 6: a swap in one source and a chain across sources both ship, and no local file stands at an original path.
  test("P56 a swap or a chain of `to` moves ships every file at its target, and refuses a local file at any original path", () =>
    hegel.test(cleaned((tc) => {
      const chain = tc.draw(gs.booleans(), "chain");
      const [p, q, r] = ["skills/a/p.md", "skills/a/q.md", "skills/a/r.md"];
      const s = chain
        ? fixture({ src0: { [p]: { body: "P", entry: { ...copyOf("P"), to: q } } }, src1: { [q]: { body: "Q", entry: { ...copyOf("Q"), to: r } } } })
        : fixture({ src0: { [p]: { body: "P", entry: { ...copyOf("P"), to: q } }, [q]: { body: "Q", entry: { ...copyOf("Q"), to: p } } } });
      sync(s, "write");
      expect(readFileSync(join(s.outDir, "a/q.md"), "utf8")).toBe("P");
      expect(readFileSync(join(s.outDir, chain ? "a/r.md" : "a/p.md"), "utf8")).toBe("Q");
      const at = tc.draw(gs.sampledFrom(chain ? [p, q, "skills/A/P.md"] : [p, q, "skills/A/Q.md"]), "local at");
      putRaw(join(s.localDir, at), "mine");
      expect(() => sync(s, "write")).toThrow(/is the original path of|already ships from/);
    }), CASES), LONG);

  // Entry 9: the moved-path rule blocks only local/ files; another source ships there, and a near path ships.
  test("P57 another source may ship at a moved original path, and a local file next to it ships unchanged", () =>
    hegel.test(cleaned((tc) => {
      const [path, near] = tc.draw(gs.sampledFrom([["skills/a/x.md", "skills/a/y.md"], ["skills/a/x.md", "skills/a/x.md.bak"], ["skills/a/s.md", "skills/a/\u00df.md"], ["skills/a/i.md", "skills/a/\u0131.md"]] as const), "paths");
      const s = fixture({ src0: { [path]: { body: "A", entry: { ...copyOf("A"), to: "skills/z/a.md" } } }, src1: { [path]: { body: "B" } } }, { [near]: { body: "L" } });
      sync(s, "write");
      expect(readFileSync(join(s.outDir, path.slice(7)), "utf8")).toBe("B");
      expect(readFileSync(join(s.outDir, near.slice(7)), "utf8")).toBe("L");
      expect(readFileSync(join(s.outDir, "z/a.md"), "utf8")).toBe("A");
    }), CASES), LONG);

  // Entries 8 and 19: a `to` that is not one canonical path under skills/ is refused, and a refused write creates no
  // outDir and no missing parent of it.
  test("P58 a `to` that is not one canonical relative path under skills/ is refused, and the refused write creates no folder", () =>
    hegel.test(cleaned((tc) => {
      const to = tc.draw(gs.sampledFrom(["", "skills/", "skills//a.md", "./skills/a.md", "skills/../x.md", "skills/a\\b.md", "skills/\ud800.md", "skills", null, 5, ["skills/a.md"]] as unknown[]), "to");
      const s = fixture({ src0: { "agents/a.md": { body: "a", entry: { ...copyOf("a"), to } } } });
      const outDir = join(s.root, "missing/parent/skills");
      expect(errorOf(() => runSync({ vendorRoot: s.vendorRoot, localDir: s.localDir, manifest: s.manifest, outDir, mode: "write" }))).toMatch(/^src0:agents\/a\.md(?:: `to` must be a canonical relative path| -> .*: only files under skills\/ can ship)/);
      expect(existsSync(join(s.root, "missing"))).toBe(false);
    }), CASES), LONG);
});

// P53: the key against the disk itself. Two names get one foldName exactly when the disk treats them as one file.
// The names are each code point of the cased scripts the reviewer scanned (Latin, IPA, Greek, Cyrillic, Armenian,
// Georgian, Cherokee, Glagolitic, Coptic, letterlike and Roman numerals, circled letters, ligatures, fullwidth, and the
// cased scripts beyond the BMP: Deseret, Osage, Old Hungarian, Warang Citi, Medefaidrin, Adlam), with their upper,
// lower and folded spellings, so multi-letter folds such as ß/ss meet. A name the disk refuses (a code point its
// Unicode table does not know) is left out. The disk is the oracle, so this runs only on a folding volume.
const FOLD_PROBE = (() => {
  const dir = mkdtempSync(join(tmpdir(), "pstack-fold-probe-"));
  try {
    writeFileSync(join(dir, "probe-\u00e9"), "");
    return existsSync(join(dir, "PROBE-E\u0301"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();
const SCANNED: [number, number][] = [
  [0x41, 0x2af], [0x345, 0x345], [0x370, 0x58f], [0x10a0, 0x10ff], [0x13a0, 0x13ff], [0x1c80, 0x1cbf], [0x1e00, 0x1fff], [0x2100, 0x218f], [0x24b6, 0x24e9],
  [0x2c00, 0x2d2f], [0xa640, 0xa69f], [0xa720, 0xa7ff], [0xab30, 0xabbf], [0xfb00, 0xfb4f], [0xff00, 0xffef], [0x10400, 0x1044f], [0x104b0, 0x104ff],
  [0x10c80, 0x10cff], [0x118a0, 0x118ff], [0x16e40, 0x16e9f], [0x1e900, 0x1e95f],
];
test.skipIf(!FOLD_PROBE)(
  FOLD_PROBE ? "P53 two names get the same foldName exactly when the disk treats them as one file"
    : "P53 skipped: the temporary folder's volume keeps case or Unicode normal form apart, so it cannot serve as the oracle for foldName",
  () => {
    const names = new Set<string>();
    for (const [lo, hi] of SCANNED)
      for (let c = lo; c <= hi; c++) {
        const s = String.fromCodePoint(c);
        for (const v of [s, s.toUpperCase(), s.toLowerCase(), s.toUpperCase().toLowerCase(), foldName(s)]) names.add(v);
      }
    const dir = mkdtempSync(join(tmpdir(), "pstack-fold-scan-"));
    made.push(dir);
    try {
      const byFile = new Map<number, string[]>();
      for (const n of names) {
        const file = join(dir, "n" + n);
        try {
          closeSync(openSync(file, "wx"));
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") continue;
        }
        const ino = statSync(file).ino;
        byFile.set(ino, [...(byFile.get(ino) ?? []), n]);
      }
      const hex = (n: string) => [...n].map((c) => c.codePointAt(0)!.toString(16)).join("+");
      const byKey = new Map<string, string[]>();
      for (const ns of byFile.values()) for (const n of ns) byKey.set(foldName(n), [...(byKey.get(foldName(n)) ?? []), n]);
      const fileOf = new Map([...byFile].flatMap(([ino, ns]) => ns.map((n) => [n, ino] as const)));
      const oneFileTwoKeys = [...byFile.values()].filter((ns) => new Set(ns.map(foldName)).size > 1).map((ns) => ns.map(hex).join("="));
      const oneKeyTwoFiles = [...byKey.values()].filter((ns) => new Set(ns.map((n) => fileOf.get(n))).size > 1).map((ns) => ns.map(hex).join("~"));
      expect(byFile.size).toBeGreaterThan(2000);
      expect({ oneFileTwoKeys, oneKeyTwoFiles }).toEqual({ oneFileTwoKeys: [], oneKeyTwoFiles: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  LONG,
);

