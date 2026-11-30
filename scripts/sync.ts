// Deterministic importer: vendor/pstack (pinned upstream snapshot) -> skills/.
// Every upstream file has exactly one manifest entry: copy, transform, or omit.
// Any mismatch (inventory, blob, anchor count) aborts before output is touched.
// Usage: bun scripts/sync.ts [--check]
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";

export type Edit = { find: string; replace: string; count: number };

/** `to` ships the file at another path under skills/, such as an upstream agent file as a skill reference. */
export type Entry =
  | { action: "copy"; blob: string; to?: string }
  | { action: "transform"; blob: string; edits: [Edit, ...Edit[]]; to?: string }
  | { action: "omit"; blob: string; reason: string };

export type Manifest = {
  upstream: { repo: string; path: string; commit: string };
  files: Record<string, Entry>;
};

export type SyncOptions = {
  vendorDir: string;
  /** Repository-owned files with the vendor layout (`skills/<name>/...`), shipped unchanged next to the upstream files. */
  localDir?: string;
  outDir: string;
  manifest: Manifest;
  mode: "write" | "check";
};

const SHIPPED_PREFIX = "skills/";
const ANY_EXECUTE_BITS = 0o111;
const EXECUTABLE_MODE = 0o755;
const PLAIN_MODE = 0o644;

/** A shipped file. `executable` mirrors the upstream file, so launchers such as `scripts/statechart` stay runnable. */
export type OutputFile = { bytes: Buffer; executable: boolean };

const isExecutable = (path: string) => (statSync(path).mode & ANY_EXECUTE_BITS) !== 0;

/** Same id as `git hash-object`, so manifest blobs can be checked against `git ls-tree`. */
export function gitBlobSha(bytes: Buffer): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/**
 * The files under `dir`. With `noLinks`, a symlink is an error (a local file must be the file itself), and so is an
 * entry whose path is not canonical: a backslash in a name (one legal file name on POSIX, which would read as other
 * folders), or an empty, `.` or `..` component.
 */
function listFiles(dir: string, noLinks?: { label: string }): string[] {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  if (noLinks)
    for (const d of entries) {
      const parts = relative(dir, join(d.parentPath, d.name)).split(sep);
      const path = parts.join("/");
      if (parts.some((s) => s.includes("\\")))
        throw new Error(`${noLinks.label}/${path}: a local file name cannot hold a backslash; rename it`);
      if (parts.some((s) => s === "" || s === "." || s === ".."))
        throw new Error(`${noLinks.label}/${path}: a local path must be canonical`);
      if (d.isSymbolicLink())
        throw new Error(`${noLinks.label}/${path}: a symlink cannot ship; put the file itself under ${noLinks.label}/`);
    }
  return entries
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

/** A `to` target must be one canonical relative path, so it cannot leave the output tree or alias another target. */
function checkedTarget(path: string, entry: Entry): string {
  if (!("to" in entry)) return path;
  const to: unknown = entry.to;
  if (typeof to !== "string" || posix.normalize(to) !== to || to.split("/").some((s) => s === "" || s === "." || s === "..")) {
    throw new Error(`${path}: \`to\` must be a canonical relative path, found ${JSON.stringify(to)}`);
  }
  return to;
}

/** Case-folded keys catch two targets that are one file on a case-insensitive volume. */
function requireDistinctTargets(targets: [target: string, source: string][]): void {
  const folded = new Map<string, string>();
  for (const [target, source] of targets) {
    const key = target.toLowerCase();
    const other = folded.get(key);
    if (other !== undefined) throw new Error(`${source}: skills/${target} already ships from ${other}`);
    folded.set(key, source);
  }
  for (const [key, source] of folded) {
    for (let cut = key.lastIndexOf("/"); cut > 0; cut = key.lastIndexOf("/", cut - 1)) {
      const parent = folded.get(key.slice(0, cut));
      if (parent !== undefined) throw new Error(`${source}: ships beneath the file target of ${parent}`);
    }
  }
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
export function buildOutput(vendorDir: string, manifest: Manifest, localDir?: string): Map<string, OutputFile> {
  const listed = checkedInventory(vendorDir, manifest);
  const out = new Map<string, OutputFile>();
  const targets: [string, string][] = [];
  const omitted = new Set<string>();
  for (const path of listed) {
    const entry = manifest.files[path];
    const bytes = readFileSync(join(vendorDir, path));
    const actual = gitBlobSha(bytes);
    if (actual !== entry.blob) throw new Error(`blob mismatch for ${path}: expected ${entry.blob}, found ${actual}`);
    if (entry.action === "omit") {
      omitted.add(path.toLowerCase());
      continue;
    }
    const shippedPath = checkedTarget(path, entry);
    if (!shippedPath.startsWith(SHIPPED_PREFIX)) throw new Error(`${shippedPath}: only files under ${SHIPPED_PREFIX} can ship`);
    const target = shippedPath.slice(SHIPPED_PREFIX.length);
    targets.push([target, path]);
    out.set(target, {
      bytes: entry.action === "copy" ? bytes : Buffer.from(applyEdits(path, bytes.toString("utf8"), entry.edits)),
      executable: isExecutable(join(vendorDir, path)),
    });
  }
  // A local file adds to the upstream tree; it never replaces an upstream file (requireDistinctTargets), not even
  // one that the manifest omits.
  for (const path of localDir === undefined ? [] : listFiles(localDir, { label: "local" })) {
    if (!path.startsWith(SHIPPED_PREFIX)) throw new Error(`local/${path}: only files under ${SHIPPED_PREFIX} can ship`);
    if (omitted.has(path.toLowerCase())) throw new Error(`local/${path}: ${path} is an upstream file that the manifest omits; a local file cannot ship in its place`);
    const target = path.slice(SHIPPED_PREFIX.length);
    targets.push([target, `local/${path}`]);
    out.set(target, { bytes: readFileSync(join(localDir!, path)), executable: isExecutable(join(localDir!, path)) });
  }
  requireDistinctTargets(targets);
  return out;
}

function checkOutput(outDir: string, out: Map<string, OutputFile>): void {
  const existing = listFiles(outDir);
  const missing = [...out.keys()].filter((p) => !existing.includes(p));
  const extra = existing.filter((p) => !out.has(p));
  const changed = existing.filter((p) => out.has(p) && !readFileSync(join(outDir, p)).equals(out.get(p)!.bytes));
  const modeChanged = existing.filter((p) => out.has(p) && isExecutable(join(outDir, p)) !== out.get(p)!.executable);
  if (missing.length || extra.length || changed.length || modeChanged.length) {
    throw new Error(
      [
        `drift between ${outDir} and a fresh import (run: bun scripts/sync.ts)`,
        ...changed.map((p) => `  changed: ${p}`),
        ...modeChanged.map((p) => `  mode: ${p}`),
        ...missing.map((p) => `  missing: ${p}`),
        ...extra.map((p) => `  extra: ${p}`),
      ].join("\n"),
    );
  }
}

export function runSync({ vendorDir, localDir, outDir, manifest, mode }: SyncOptions): void {
  const out = buildOutput(vendorDir, manifest, localDir);
  if (mode === "check") return checkOutput(outDir, out);

  // Validation runs in buildOutput, so an import error leaves outDir untouched.
  // The swap is not atomic: an interruption between rmSync and renameSync can
  // leave outDir absent. Recover with `git checkout skills/` or re-run the import.
  mkdirSync(dirname(resolve(outDir)), { recursive: true });
  const stage = mkdtempSync(join(dirname(resolve(outDir)), ".sync-stage-"));
  for (const [path, { bytes, executable }] of out) {
    mkdirSync(dirname(join(stage, path)), { recursive: true });
    writeFileSync(join(stage, path), bytes);
    // chmod, not a writeFileSync mode option, so the umask cannot drop bits.
    chmodSync(join(stage, path), executable ? EXECUTABLE_MODE : PLAIN_MODE);
  }
  rmSync(outDir, { recursive: true, force: true });
  renameSync(stage, outDir);
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const manifest: Manifest = JSON.parse(readFileSync(join(root, "sync/manifest.json"), "utf8"));
  const mode = process.argv.includes("--check") ? "check" : "write";
  runSync({ vendorDir: join(root, "vendor", manifest.upstream.path), localDir: join(root, "local"), outDir: join(root, "skills"), manifest, mode });
  console.log(`${mode === "check" ? "checked" : "wrote"} skills/ from ${manifest.upstream.repo}@${manifest.upstream.commit}`);
}
