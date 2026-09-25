// Deterministic importer: vendor/pstack (pinned upstream snapshot) -> skills/.
// Every upstream file has exactly one manifest entry: copy, transform, or omit.
// Any mismatch (inventory, blob, anchor count) aborts before output is touched.
// Usage: bun scripts/sync.ts [--check]
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

export type Edit = { find: string; replace: string; count: number };

export type Entry =
  | { action: "copy"; blob: string }
  | { action: "transform"; blob: string; edits: [Edit, ...Edit[]] }
  | { action: "omit"; blob: string; reason: string };

export type Manifest = {
  upstream: { repo: string; path: string; commit: string };
  files: Record<string, Entry>;
};

export type SyncOptions = {
  vendorDir: string;
  outDir: string;
  manifest: Manifest;
  mode: "write" | "check";
};

const SHIPPED_PREFIX = "skills/";

/** Same id as `git hash-object`, so manifest blobs can be checked against `git ls-tree`. */
export function gitBlobSha(bytes: Buffer): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => relative(dir, join(d.parentPath, d.name)).split("\\").join("/"))
    .sort();
}

function countOccurrences(text: string, find: string): number {
  let n = 0;
  for (let i = text.indexOf(find); i !== -1; i = text.indexOf(find, i + find.length)) n++;
  return n;
}

function requireExactAnchor(path: string, out: string, { find, count }: Edit): void {
  if (find.length === 0) throw new Error(`${path}: empty anchor`);
  if (!Number.isInteger(count) || count < 1) throw new Error(`${path}: anchor count must be a positive integer`);
  if (find === out) throw new Error(`${path}: whole-file rewrite is not allowed; use narrow anchors`);
  const found = countOccurrences(out, find);
  if (found !== count) {
    throw new Error(`${path}: anchor count mismatch for ${JSON.stringify(find.slice(0, 60))}: expected ${count}, found ${found}`);
  }
}

function applyEdits(path: string, text: string, edits: Edit[]): string {
  let out = text;
  for (const edit of edits) {
    requireExactAnchor(path, out, edit);
    out = out.split(edit.find).join(edit.replace);
  }
  return out;
}

function checkedInventory(vendorDir: string, manifest: Manifest): string[] {
  const upstream = listFiles(vendorDir);
  const listed = Object.keys(manifest.files).sort();
  const unlisted = upstream.filter((p) => !(p in manifest.files));
  const missing = listed.filter((p) => !upstream.includes(p));
  if (unlisted.length || missing.length) {
    throw new Error(
      [
        "inventory mismatch between vendor and manifest",
        ...unlisted.map((p) => `  not in manifest: ${p}`),
        ...missing.map((p) => `  missing upstream: ${p}`),
      ].join("\n"),
    );
  }
  return listed;
}

/** Builds the shipped tree in memory: relative output path -> bytes. Throws on any mismatch. */
export function buildOutput(vendorDir: string, manifest: Manifest): Map<string, Buffer> {
  const listed = checkedInventory(vendorDir, manifest);
  const out = new Map<string, Buffer>();
  for (const path of listed) {
    const entry = manifest.files[path];
    const bytes = readFileSync(join(vendorDir, path));
    const actual = gitBlobSha(bytes);
    if (actual !== entry.blob) throw new Error(`blob mismatch for ${path}: expected ${entry.blob}, found ${actual}`);
    if (entry.action === "omit") continue;
    if (!path.startsWith(SHIPPED_PREFIX)) throw new Error(`${path}: only files under ${SHIPPED_PREFIX} can ship`);
    const target = path.slice(SHIPPED_PREFIX.length);
    out.set(
      target,
      entry.action === "copy" ? bytes : Buffer.from(applyEdits(path, bytes.toString("utf8"), entry.edits)),
    );
  }
  return out;
}

function checkOutput(outDir: string, out: Map<string, Buffer>): void {
  const existing = listFiles(outDir);
  const missing = [...out.keys()].filter((p) => !existing.includes(p));
  const extra = existing.filter((p) => !out.has(p));
  const changed = existing.filter((p) => out.has(p) && !readFileSync(join(outDir, p)).equals(out.get(p)!));
  if (missing.length || extra.length || changed.length) {
    throw new Error(
      [
        `drift between ${outDir} and a fresh import (run: bun scripts/sync.ts)`,
        ...changed.map((p) => `  changed: ${p}`),
        ...missing.map((p) => `  missing: ${p}`),
        ...extra.map((p) => `  extra: ${p}`),
      ].join("\n"),
    );
  }
}

export function runSync({ vendorDir, outDir, manifest, mode }: SyncOptions): void {
  const out = buildOutput(vendorDir, manifest);
  if (mode === "check") return checkOutput(outDir, out);

  // Validation runs in buildOutput, so an import error leaves outDir untouched.
  // The swap is not atomic: an interruption between rmSync and renameSync can
  // leave outDir absent. Recover with `git checkout skills/` or re-run the import.
  mkdirSync(dirname(resolve(outDir)), { recursive: true });
  const stage = mkdtempSync(join(dirname(resolve(outDir)), ".sync-stage-"));
  for (const [path, bytes] of out) {
    mkdirSync(dirname(join(stage, path)), { recursive: true });
    writeFileSync(join(stage, path), bytes);
  }
  rmSync(outDir, { recursive: true, force: true });
  renameSync(stage, outDir);
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const manifest: Manifest = JSON.parse(readFileSync(join(root, "sync/manifest.json"), "utf8"));
  const mode = process.argv.includes("--check") ? "check" : "write";
  runSync({ vendorDir: join(root, "vendor", manifest.upstream.path), outDir: join(root, "skills"), manifest, mode });
  console.log(`${mode === "check" ? "checked" : "wrote"} skills/ from ${manifest.upstream.repo}@${manifest.upstream.commit}`);
}
