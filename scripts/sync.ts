// Deterministic importer: vendor/<source> (one pinned upstream snapshot per manifest source) -> skills/.
// Every vendored file has exactly one manifest entry in its source: copy, transform, or omit.
// Any mismatch (sources, inventory, blob, anchor count, targets) aborts before output is touched.
// Usage: bun scripts/sync.ts [--check]
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";

export type Edit = { find: string; replace: string; count: number };

/**
 * `to` ships the file at another path under skills/, such as an upstream agent file as a skill reference.
 * `shippedBy` on an omit names the other source that ships a file at the same path; the import fails when it does not.
 */
export type Entry =
  | { action: "copy"; blob: string; to?: string }
  | { action: "transform"; blob: string; edits: [Edit, ...Edit[]]; to?: string }
  | { action: "omit"; blob: string; reason: string; shippedBy?: string };

/**
 * One pinned upstream. `path` is the folder of the upstream repository that is vendored ("" for the whole repository);
 * `vendor/<source name>/` holds an exact copy of it at `commit`, and `files` has one entry per vendored file.
 */
export type Source = { repo: string; path: string; commit: string; files: Record<string, Entry> };

/** Sources by name. The name is the folder under vendor/. */
export type Manifest = { sources: Record<string, Source> };

export type SyncOptions = {
  /** The folder that holds one folder per source (`vendor/`). */
  vendorRoot: string;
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
 * The tree under `dir`: `files` are the regular files, `other` every entry an import never makes (a symlink, a FIFO,
 * a socket or device, an empty folder) and every name with a backslash (one legal file name on POSIX, which would read
 * as other folders). Paths use "/".
 */
function listTree(dir: string): { files: string[]; other: string[] } {
  if (!existsSync(dir)) return { files: [], other: [] };
  if (!lstatSync(dir).isDirectory()) return { files: [], other: ["."] };
  const files: string[] = [];
  const other: string[] = [];
  for (const d of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const full = join(d.parentPath, d.name);
    const path = relative(dir, full).split(sep).join("/");
    if (d.name.includes("\\")) other.push(path);
    else if (d.isFile()) files.push(path);
    else if (!d.isDirectory() || readdirSync(full).length === 0) other.push(path);
  }
  return { files: files.sort(), other: other.sort() };
}

/**
 * The files of an input tree (vendor/<source>, local/). Every entry must be a regular file or a folder: a symlink or
 * a special entry is an error (put the file itself there), and so is a backslash in a name.
 */
function listInputFiles(dir: string, label: string): string[] {
  const { files, other } = listTree(dir);
  for (const path of other) {
    if (path.split("/").some((s) => s.includes("\\"))) throw new Error(`${label}/${path}: a ${label === "local" ? "local" : "vendored"} file name cannot hold a backslash; rename it`);
    const st = lstatSync(join(dir, path));
    if (st.isSymbolicLink()) throw new Error(`${label}/${path}: a symlink cannot ship; put the file itself under ${label}/`);
    if (!st.isDirectory()) throw new Error(`${label}/${path}: not a regular file; only files and folders can be imported`);
  }
  return files;
}

function countOccurrences(text: string, find: string): number {
  let n = 0;
  for (let i = text.indexOf(find); i !== -1; i = text.indexOf(find, i + find.length)) n++;
  return n;
}

const ENTRY_KEYS: Record<Entry["action"], string[]> = {
  copy: ["action", "blob", "to"],
  transform: ["action", "blob", "edits", "to"],
  omit: ["action", "blob", "reason", "shippedBy"],
};
const EDIT_KEYS = ["find", "replace", "count"];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The manifest is JSON, so its entries are checked at run time against the Entry type: a known action, the fields of
 * that action only, a non-empty reason on an omit, and for a transform a non-empty list of edits whose find and
 * replace are strings. A wrong shape would otherwise ship a silent copy, insert "," for a missing replace, or loop.
 */
function checkedEntry(label: string, raw: unknown): Entry {
  if (!isObject(raw)) throw new Error(`${label}: an entry must be an object`);
  const action = raw.action;
  if (action !== "copy" && action !== "transform" && action !== "omit")
    throw new Error(`${label}: unknown action ${JSON.stringify(action)}; use copy, transform or omit`);
  const stray = Object.keys(raw).filter((k) => !ENTRY_KEYS[action].includes(k));
  if (stray.length) throw new Error(`${label}: ${stray.join(", ")} does not belong to a ${action} entry`);
  if (typeof raw.blob !== "string") throw new Error(`${label}: \`blob\` must be the git blob id of the upstream file`);
  if (action === "omit" && (typeof raw.reason !== "string" || raw.reason.trim() === "")) throw new Error(`${label}: an omit needs a reason`);
  if (action === "transform") {
    const edits = raw.edits;
    if (!Array.isArray(edits) || edits.length === 0) throw new Error(`${label}: a transform needs a non-empty list of edits; ship an unchanged file with copy`);
    edits.forEach((edit: unknown, i) => {
      if (!isObject(edit)) throw new Error(`${label}: edit ${i + 1} must be an object`);
      const extra = Object.keys(edit).filter((k) => !EDIT_KEYS.includes(k));
      if (extra.length) throw new Error(`${label}: edit ${i + 1}: ${extra.join(", ")} is not an edit field`);
      if (typeof edit.find !== "string") throw new Error(`${label}: edit ${i + 1}: \`find\` must be a string`);
      if (typeof edit.replace !== "string") throw new Error(`${label}: edit ${i + 1}: \`replace\` must be a string`);
    });
  }
  return raw as Entry;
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

/** Edits apply to text; bytes that do not survive a UTF-8 round trip would change outside the edits, so refuse them. */
function applyEdits(path: string, bytes: Buffer, edits: Edit[]): string {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error(`${path}: a transform needs valid UTF-8; this file is not, so ship it with copy or add a source that is`);
  let out = text;
  for (const edit of edits) {
    requireExactAnchor(path, out, edit);
    out = out.split(edit.find).join(edit.replace);
  }
  return out;
}

/** A `to` target must be one canonical relative path, so it cannot leave the output tree or alias another target. */
function checkedTarget(path: string, entry: Entry, label: string): string {
  if (!("to" in entry)) return path;
  const to: unknown = entry.to;
  if (typeof to !== "string" || posix.normalize(to) !== to || to.split("/").some((s) => s === "" || s === "." || s === ".." || s.includes("\\"))) {
    throw new Error(`${label}: \`to\` must be a canonical relative path, found ${JSON.stringify(to)}`);
  }
  return to;
}

/**
 * The key under which two names are one file on a case-insensitive, normalization-insensitive APFS volume, used by
 * every path rule (distinct targets, omitted and moved paths, shippedBy). The name in NFD, each code point folded as
 * lower, upper, then lower case (full case folding: `ß`, `ẞ` and `ss` meet, as do `ſ` and `s`, `ﬁ` and `fi`, `ς`
 * and `σ`, `ϐ` and `β`), then NFD again. The dotless i stays itself: APFS keeps `ı` apart from `i`, and the
 * dotted capital I (NFD `I` and U+0307) folds to `i` with its dot, apart from `i`. A test compares this key with
 * the disk over the cased scripts; HFS+ folds differently and was not checked.
 */
export const foldName = (path: string) =>
  Array.from(path.normalize("NFD"), (c) => (c === "ı" ? c : c.toLowerCase().toUpperCase().toLowerCase())).join("").normalize("NFD");

/** Folded keys catch two targets that are one file on a case-insensitive volume, also a file beneath another's file. */
function requireDistinctTargets(targets: [target: string, source: string][]): void {
  const folded = new Map<string, string>();
  for (const [target, source] of targets) {
    const key = foldName(target);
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

const SOURCE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const COMMIT = /^[0-9a-f]{40}$/;

/** The manifest sources and the folders under vendorRoot must match one to one; each source must be well formed. */
function checkedSources(vendorRoot: string, manifest: Manifest): string[] {
  const sources: unknown = (manifest as { sources?: unknown }).sources;
  if (typeof sources !== "object" || sources === null || Array.isArray(sources)) throw new Error("manifest: `sources` must be an object of named sources");
  const names = Object.keys(sources).sort();
  if (names.length === 0) throw new Error("manifest: no source");
  const folded = new Set<string>();
  for (const name of names) {
    if (!SOURCE_NAME.test(name)) throw new Error(`source ${JSON.stringify(name)}: a source name is lowercase letters, digits and single dashes`);
    if (folded.has(name.toLowerCase())) throw new Error(`source ${name}: two sources share one vendor folder`);
    folded.add(name.toLowerCase());
    const source: unknown = manifest.sources[name];
    if (!isObject(source)) throw new Error(`source ${name}: a source must be an object`);
    const { repo, path, commit, files } = source;
    if (typeof repo !== "string" || repo === "") throw new Error(`source ${name}: \`repo\` must be set`);
    if (typeof path !== "string" || (path !== "" && (posix.normalize(path) !== path || path.split("/").some((s) => s === "" || s === "." || s === ".."))))
      throw new Error(`source ${name}: \`path\` must be "" or a canonical relative path`);
    if (typeof commit !== "string" || !COMMIT.test(commit)) throw new Error(`source ${name}: \`commit\` must be a full 40-character commit id`);
    if (typeof files !== "object" || files === null || Array.isArray(files)) throw new Error(`source ${name}: \`files\` must be an object`);
  }
  const present = existsSync(vendorRoot) ? readdirSync(vendorRoot).sort() : [];
  const stray = present.filter((d) => !names.includes(d));
  // lstat: a symlink in place of a source folder is not the vendored copy itself.
  const absent = names.filter((n) => !present.includes(n) || !lstatSync(join(vendorRoot, n)).isDirectory());
  if (stray.length || absent.length) {
    throw new Error(
      [
        "source mismatch between vendor/ and manifest",
        ...stray.map((d) => `  not a manifest source: vendor/${d}`),
        ...absent.map((n) => `  no vendored folder: vendor/${n}`),
      ].join("\n"),
    );
  }
  return names;
}

function checkedInventory(name: string, vendorDir: string, source: Source): string[] {
  const upstream = listInputFiles(vendorDir, `vendor/${name}`);
  const listed = Object.keys(source.files).sort();
  const unlisted = upstream.filter((p) => !Object.hasOwn(source.files, p));
  const missing = listed.filter((p) => !upstream.includes(p));
  if (unlisted.length || missing.length) {
    throw new Error(
      [
        `inventory mismatch between vendor/${name} and manifest source ${name}`,
        ...unlisted.map((p) => `  not in manifest: ${p}`),
        ...missing.map((p) => `  missing upstream: ${p}`),
      ].join("\n"),
    );
  }
  return listed;
}

/** An omit tied to another source: that source must ship `skills/<path>` itself. */
type Linked = { label: string; path: string; source: string; shippedBy: string };

/**
 * Builds the shipped tree in memory: relative output path -> bytes. Throws on any mismatch. Each source gets the same
 * checks (inventory, blob, exact anchors, targets under skills/); shipped targets must be distinct across all sources
 * and local/.
 */
export function buildOutput(vendorRoot: string, manifest: Manifest, localDir?: string): Map<string, OutputFile> {
  const out = new Map<string, OutputFile>();
  const targets: [string, string][] = [];
  // Omitted upstream paths of every source, by foldName: upstream path -> the omitting entries.
  const omitted = new Map<string, string[]>();
  // Original upstream paths of files that a copy or transform moves with `to`, by foldName: path -> "<label> -> <to>".
  const moved = new Map<string, string[]>();
  // Shipped targets by source, by foldName: what a `shippedBy` link is checked against.
  const shipsBySource = new Map<string, Set<string>>();
  const linked: Linked[] = [];
  const names = checkedSources(vendorRoot, manifest);
  for (const name of names) {
    shipsBySource.set(name, new Set());
    const source = manifest.sources[name];
    const vendorDir = join(vendorRoot, name);
    for (const path of checkedInventory(name, vendorDir, source)) {
      const label = `${name}:${path}`;
      const entry = checkedEntry(label, source.files[path]);
      const bytes = readFileSync(join(vendorDir, path));
      const actual = gitBlobSha(bytes);
      if (actual !== entry.blob) throw new Error(`blob mismatch for ${label}: expected ${entry.blob}, found ${actual}`);
      if (entry.action === "omit") {
        const key = foldName(path);
        omitted.set(key, [...(omitted.get(key) ?? []), label]);
        if ("shippedBy" in entry) {
          const by: unknown = entry.shippedBy;
          if (typeof by !== "string" || by === "") throw new Error(`${label}: shippedBy must name a source`);
          if (by === name) throw new Error(`${label}: shippedBy names its own source`);
          linked.push({ label, path, source: name, shippedBy: by });
        }
        continue;
      }
      const shippedPath = checkedTarget(path, entry, label);
      if (!shippedPath.startsWith(SHIPPED_PREFIX)) throw new Error(`${label} -> ${shippedPath}: only files under ${SHIPPED_PREFIX} can ship`);
      if (shippedPath !== path) {
        const key = foldName(path);
        moved.set(key, [...(moved.get(key) ?? []), `${label}, which the manifest moves to ${shippedPath}`]);
      }
      const target = shippedPath.slice(SHIPPED_PREFIX.length);
      targets.push([target, label]);
      shipsBySource.get(name)!.add(foldName(shippedPath));
      out.set(target, {
        bytes: entry.action === "copy" ? bytes : Buffer.from(applyEdits(label, bytes, entry.edits)),
        executable: isExecutable(join(vendorDir, path)),
      });
    }
  }
  // A bump of the named source that deletes or omits the file, or moves it with `to`, breaks the link.
  for (const { label, path, shippedBy } of linked) {
    const ships = shipsBySource.get(shippedBy);
    if (ships === undefined) throw new Error(`${label}: shippedBy ${shippedBy}, but ${shippedBy} is not a source`);
    if (!ships.has(foldName(path))) throw new Error(`${label}: shippedBy ${shippedBy}, but ${shippedBy} does not ship ${path}; decide whether the file may leave skills/`);
  }
  // A local file adds to the upstream tree; it never replaces an upstream file, shipped (requireDistinctTargets), moved
  // with `to` (its original path) or omitted.
  const local = localDir === undefined ? [] : listInputFiles(localDir, "local");
  for (const path of local) {
    if (!path.startsWith(SHIPPED_PREFIX)) throw new Error(`local/${path}: only files under ${SHIPPED_PREFIX} can ship`);
    const blocking = omitted.get(foldName(path)) ?? [];
    if (blocking.length)
      throw new Error(`local/${path}: ${path} is an upstream file that the manifest omits (${blocking.join(", ")}); a local file cannot ship in its place`);
    const movedFrom = moved.get(foldName(path)) ?? [];
    if (movedFrom.length) throw new Error(`local/${path}: ${path} is the original path of ${movedFrom.join("; ")}; a local file cannot ship in its place`);
    const target = path.slice(SHIPPED_PREFIX.length);
    targets.push([target, `local/${path}`]);
    out.set(target, { bytes: readFileSync(join(localDir!, path)), executable: isExecutable(join(localDir!, path)) });
  }
  requireDistinctTargets(targets);
  return out;
}

function checkOutput(outDir: string, out: Map<string, OutputFile>): void {
  const { files: existing, other } = listTree(outDir);
  const missing = [...out.keys()].filter((p) => !existing.includes(p));
  const extra = existing.filter((p) => !out.has(p));
  const changed = existing.filter((p) => out.has(p) && !readFileSync(join(outDir, p)).equals(out.get(p)!.bytes));
  // The execute bit only: git keeps no other mode bit, so a checkout under umask 002 holds 664 files that are no drift.
  const modeChanged = existing.filter((p) => out.has(p) && isExecutable(join(outDir, p)) !== out.get(p)!.executable);
  if (missing.length || extra.length || changed.length || modeChanged.length || other.length) {
    throw new Error(
      [
        `drift between ${outDir} and a fresh import (run: bun scripts/sync.ts)`,
        ...changed.map((p) => `  changed: ${p}`),
        ...modeChanged.map((p) => `  mode: ${p}`),
        ...missing.map((p) => `  missing: ${p}`),
        ...extra.map((p) => `  extra: ${p}`),
        ...other.map((p) => `  not a file: ${p}`),
      ].join("\n"),
    );
  }
}

export function runSync({ vendorRoot, localDir, outDir, manifest, mode }: SyncOptions): void {
  const out = buildOutput(vendorRoot, manifest, localDir);
  if (mode === "check") return checkOutput(outDir, out);

  // Validation runs in buildOutput, so an import error leaves outDir untouched.
  // The swap is not atomic: an interruption between rmSync and renameSync can
  // leave outDir absent. Recover with `git checkout skills/` or re-run the import.
  mkdirSync(dirname(resolve(outDir)), { recursive: true });
  const stage = mkdtempSync(join(dirname(resolve(outDir)), ".sync-stage-"));
  try {
    for (const [path, { bytes, executable }] of out) {
      mkdirSync(dirname(join(stage, path)), { recursive: true });
      writeFileSync(join(stage, path), bytes);
      // chmod, not a writeFileSync mode option, so the umask cannot drop bits.
      chmodSync(join(stage, path), executable ? EXECUTABLE_MODE : PLAIN_MODE);
    }
    // mkdtemp makes the stage 0700 and mkdir follows the umask; every shipped folder is 755.
    chmodSync(stage, EXECUTABLE_MODE);
    for (const d of readdirSync(stage, { recursive: true, withFileTypes: true }))
      if (d.isDirectory()) chmodSync(join(d.parentPath, d.name), EXECUTABLE_MODE);
  } catch (e) {
    // A failure while staging (a name too long, a full disk) leaves outDir as it was and no stage behind.
    rmSync(stage, { recursive: true, force: true });
    throw e;
  }
  rmSync(outDir, { recursive: true, force: true });
  renameSync(stage, outDir);
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const manifest: Manifest = JSON.parse(readFileSync(join(root, "sync/manifest.json"), "utf8"));
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    console.error(`usage: bun scripts/sync.ts [--check]; unknown arguments: ${args.filter((a) => a !== "--check").join(" ") || args.join(" ")}`);
    process.exit(2);
  }
  const mode = args.length ? "check" : "write";
  runSync({ vendorRoot: join(root, "vendor"), localDir: join(root, "local"), outDir: join(root, "skills"), manifest, mode });
  const pins = Object.entries(manifest.sources).map(([name, s]) => `${name} (${s.repo}@${s.commit})`);
  console.log(`${mode === "check" ? "checked" : "wrote"} skills/ from ${pins.join(", ")}`);
}
