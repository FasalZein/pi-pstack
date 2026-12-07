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
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as hegel from "@hegeldev/hegel";
import type { TestCase } from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { gitBlobSha, runSync, type Entry, type Manifest } from "../scripts/sync.ts";

const CASES = { testCases: 100 };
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

const sync = (s: Setup, mode: "write" | "check") =>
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
  vendorSymlink: /vendor\/src\d\/skills\/linked\/SKILL\.md: a symlink cannot ship/,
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
    }), CASES));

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
    }), CASES));

  test("(4) write over a dirty output folder gives the same tree as a clean write", () =>
    hegel.test(cleaned((tc) => {
      const s = draw(tc);
      sync(s, "write");
      const clean = snapshot(s.outDir);
      for (const f of Object.keys(clean)) if (tc.draw(gs.booleans(), "dirty")) writeFileSync(join(s.outDir, f), "changed\n");
      put(join(s.outDir, tc.draw(gs.sampledFrom(["stray.md", "k0/stray.md", "zz/deep/stray.md"]), "stray")), "stray\n");
      sync(s, "write");
      expect(snapshot(s.outDir)).toEqual(clean);
    }), CASES));

  test("(3) check passes after write and fails after any change to the output", () =>
    hegel.test(cleaned((tc) => {
      const s = draw(tc);
      sync(s, "write");
      expect(() => sync(s, "check")).not.toThrow();
      const files = Object.keys(snapshot(s.outDir));
      const change = tc.draw(gs.sampledFrom(["extra", "byte", "delete", "mode", "symlink", "danglingSymlink", "emptyDir"] as const), "change");
      const pick = tc.draw(gs.integers({ minValue: 0, maxValue: 1000 }), "pick");
      tc.assume(change === "extra" || files.length > 0);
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
      expect(() => sync(s, "check")).toThrow(/drift between/);
    }), CASES));
});
