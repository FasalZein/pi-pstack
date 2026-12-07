// Hegel properties of the importer (scripts/sync.ts), as the batch review of 2026-12-07 asked:
// N sources with copy, transform (some with `to`), omit and local files.
// (1) On success every output file is exactly a vendored file, that file with its edits applied in order, or a local
//     file, and each shipping entry and local file appears exactly once at its target, with nothing else.
// (2) Any single mutation of a valid setup throws and leaves outDir byte for byte as it was.
// (3) check after write never throws, and check after any change to the output throws.
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as hegel from "@hegeldev/hegel";
import type { TestCase } from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { gitBlobSha, runSync, type Entry, type Manifest } from "../scripts/sync.ts";

const CASES = { testCases: 60 };
// Lowercase text cannot hold the anchors ANCHOR and MID, so the oracle below knows every occurrence.
const lower = (max: number) => gs.text({ alphabet: "abcxyz é\n", maxSize: max });

type Kind = "copy" | "transform" | "omit" | "local";
type Item = { kind: Kind; source: number; upstream: string; target: string; body: string; expected: string; entry?: Entry; executable: boolean };
type Setup = { root: string; vendorRoot: string; localDir: string; outDir: string; manifest: Manifest; items: Item[]; names: string[] };

const blob = (s: string) => gitBlobSha(Buffer.from(s));
const put = (file: string, body: string, executable = false) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  chmodSync(file, executable ? 0o755 : 0o644);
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
    const upstream = kind === "omit" ? `docs/o${i}.md` : moved ? `agents/k${i}.md` : target;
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
  const root = mkdtempSync(join(tmpdir(), "pstack-sync-prop-"));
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

type Mutation = "byte" | "unlisted" | "count" | "localAtOmit" | "caseTwin" | "localSymlink";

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
      const os = s.items.filter((it) => it.kind === "omit");
      if (!os.length) return false;
      put(join(s.localDir, at(os).upstream), "mine\n");
      return true;
    }
    case "caseTwin": {
      const shipped = s.items.filter((it) => it.kind !== "omit");
      if (!shipped.length) return false;
      const twin = at(shipped).target.replace("skills/k", "skills/K");
      const name = s.names[pick % s.names.length];
      put(join(s.vendorRoot, name, twin), "twin\n");
      s.manifest.sources[name].files[twin] = { action: "copy", blob: blob("twin\n") };
      return true;
    }
    case "localSymlink": {
      const link = join(s.localDir, "skills/linked/SKILL.md");
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(join(s.root, "elsewhere.md"), link);
      writeFileSync(join(s.root, "elsewhere.md"), "x\n");
      return true;
    }
  }
}

describe("importer properties (Hegel)", () => {
  test("(1) a valid setup ships exactly its vendored, transformed and local files, once each", () =>
    hegel.test((tc) => {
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
    }, CASES));

  test("(2) any single mutation throws and leaves outDir as it was", () =>
    hegel.test((tc) => {
      const s = draw(tc);
      sync(s, "write");
      const before = snapshot(s.outDir);
      const m = tc.draw(gs.sampledFrom<Mutation>(["byte", "unlisted", "count", "localAtOmit", "caseTwin", "localSymlink"]), "mutation");
      const pick = tc.draw(gs.integers({ minValue: 0, maxValue: 1000 }), "pick");
      tc.assume(mutate(s, m, pick));
      expect(() => sync(s, "write")).toThrow();
      expect(snapshot(s.outDir)).toEqual(before);
    }, CASES));

  test("(3) check passes after write and fails after any change to the output", () =>
    hegel.test((tc) => {
      const s = draw(tc);
      sync(s, "write");
      expect(() => sync(s, "check")).not.toThrow();
      const files = Object.keys(snapshot(s.outDir));
      const change = tc.draw(gs.sampledFrom(["extra", "byte", "delete", "mode"] as const), "change");
      const pick = tc.draw(gs.integers({ minValue: 0, maxValue: 1000 }), "pick");
      tc.assume(change === "extra" || files.length > 0);
      const file = join(s.outDir, files[pick % Math.max(files.length, 1)] ?? "");
      if (change === "extra") put(join(s.outDir, "extra/SKILL.md"), "x\n");
      if (change === "byte") writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from("!")]));
      if (change === "delete") unlinkSync(file);
      if (change === "mode") chmodSync(file, statSync(file).mode & 0o111 ? 0o644 : 0o755);
      expect(() => sync(s, "check")).toThrow(/drift between/);
    }, CASES));
});
