import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { findForbidden, type Rule } from "../scripts/forbidden.ts";
import { runSync, type Manifest } from "../scripts/sync.ts";

const root = resolve(import.meta.dir, "..");
const manifest: Manifest = JSON.parse(readFileSync(join(root, "sync/manifest.json"), "utf8"));
const pstack = manifest.sources.pstack;
const vendorDir = join(root, "vendor", "pstack");
const skillsDir = join(root, "skills");
const localDir = join(root, "local");

// Expected sets come from ticket #2 and spec #1, not from the manifest.
// Plain = upstream skills with no Cursor primitive (28 at the pin).
const PLAIN = [
  "bro", "tdd", "technical-writing", "typescript-best-practices", "unslop",
  "principle-attack-the-premise", "principle-boundary-discipline", "principle-build-the-lever",
  "principle-encode-lessons-in-structure", "principle-exhaust-the-design-space", "principle-experience-first",
  "principle-fix-root-causes", "principle-foundational-thinking", "principle-guard-the-context-window",
  "principle-laziness-protocol", "principle-make-operations-idempotent",
  "principle-migrate-callers-then-delete-legacy-apis", "principle-minimize-reader-load",
  "principle-model-the-domain", "principle-never-block-on-the-human", "principle-outcome-oriented-execution",
  "principle-prove-it-works", "principle-redesign-from-first-principles",
  "principle-separate-before-serializing-shared-state", "principle-sequence-verifiable-units",
  "principle-subtract-before-you-add", "principle-test-behavior-not-implementation",
  "principle-type-system-discipline",
];
// Owner decision 2026-11-21 (#35): installed-name collisions and the Cursor orchestration layer stay omitted.
const NEVER_SHIP = [
  "tdd", "teach", "create-verification-skill", "architect",
  "poteto-mode", "poteto-help", "setup-pstack", "automate-me", "make-bot-ui",
];
// Added upstream after the first pin and shipped by owner decision in ticket #19.
const FORMAL_VERIFICATION = ["create-formal-verification-skill", "maintain-formal-verification-skill", "statechart"];
// Also added upstream after the first pin; shipped by owner decision in ticket #19 (follow-up).
// benchmark-checklist ships with principle-explain-the-number, which links to it.
const ADDED_PLAIN = ["benchmark-checklist", "correct", "in-your-own-words", "principle-explain-the-number"];
// Ported by owner decision in #34: `why` became plain upstream at 792440e; `no-comments` ships as a
// transform that launches scout or worker, with upstream agents/comment-sicko.md as its reference.
const PORTED = ["no-comments", "why"];
// Ported by owner decision in #35: exact copies, and transforms that launch named pi agents.
const COPIED_35 = ["blast-radius", "ketchup", "ketchup-video", "sharpen"];
const TRANSFORMED_35 = [
  "arena", "figure-it-out", "how", "interrogate", "maintain-verification-skill",
  "recall", "reflect", "show-me-your-work", "swarm",
];
// Added upstream in cursor/plugins #1324 (pin eb55343): no Cursor primitive, ships as an exact copy.
const ADDED_EB55343 = ["reframe"];
// This repository's own skill (local/skills/lean-check), shipped unchanged.
const LOCAL_ONLY = ["lean-check"];
// Shipped path under skills/ -> upstream source, for the reviewed transforms only.
const TRANSFORMED: Record<string, string> = {
  "no-comments/SKILL.md": "skills/no-comments/SKILL.md",
  "no-comments/references/comment-sicko.md": "agents/comment-sicko.md",
  ...Object.fromEntries(TRANSFORMED_35.map((s) => [`${s}/SKILL.md`, `skills/${s}/SKILL.md`])),
  // Owner decision: the formal verification skills check TLA+ models with everystate, not Java TLC.
  ...Object.fromEntries(FORMAL_VERIFICATION.map((s) => [`${s}/SKILL.md`, `skills/${s}/SKILL.md`])),
  "statechart/scripts/run.ts": "skills/statechart/scripts/run.ts",
  // The live chart page (local/skills/statechart): compile() hands the page its parts, the worker writes it, --open opens it.
  // The view's rules export (ir.ts, frontends/view.ts) and the label escaping that the overview shares (backends/mermaid.ts).
  ...Object.fromEntries(["pipeline.ts", "worker.ts", "statechart.ts", "ir.ts", "frontends/view.ts", "backends/mermaid.ts"].map((f) => [`statechart/scripts/${f}`, `skills/statechart/scripts/${f}`])),
  "statechart/references/render.md": "skills/statechart/references/render.md",
  // Lean mode (cursor/plugins #1366): `Readonly<Record<string, V>>` becomes the mapped type `{ readonly [k in string]: V }`,
  // whose keyof is `string` as upstream's is (an index signature would widen it to `string | number`),
  // because the Cursor-flag check reads the word `Readonly`.
  // Lean v4.36.0 (owner pin): the version and the release assets move from v4.34.1 in ir.ts, toolchain.ts and SKILL.md.
  ...Object.fromEntries(["lean/toolchain.ts", "lean/ir.ts", "lean/backends/mermaid.ts"].map((f) => [`statechart/scripts/${f}`, `skills/statechart/scripts/${f}`])),
  // A lean on PATH that exists but fails stops with its stderr instead of falling through to mise.
  "statechart/scripts/lean/run.ts": "skills/statechart/scripts/lean/run.ts",
};
const PINNED_COMMIT = "eb55343ae3a4756eb49fee9367d1e870992414b4";

const dirs = (dir: string) =>
  readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const files = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => join(d.parentPath, d.name));

describe("manifest", () => {
  test("pins cursor/plugins pstack at the agreed commit", () => {
    const { files: _, ...pin } = pstack;
    expect(pin).toEqual({ repo: "https://github.com/cursor/plugins", path: "pstack", commit: PINNED_COMMIT });
  });

  // Owner decision 2026-12-07: edxeth/formal-verification-suite v0.1.0 is vendored now and becomes the base of the
  // verification skills in the next slice; until then every file is omitted, so it ships nothing.
  test("pins formal-verification-suite at v0.1.0 with its LICENSE, and ships none of it yet", () => {
    const { files, ...pin } = manifest.sources["formal-verification-suite"];
    expect(pin).toEqual({ repo: "https://github.com/edxeth/formal-verification-suite", path: "", commit: "aceb8a2ab8d4d116ab89cf85032c6ebc35ebd2f6" });
    expect(Object.keys(manifest.sources).sort()).toEqual(["formal-verification-suite", "pstack"]);
    expect(files.LICENSE?.action).toBe("omit");
    expect(readFileSync(join(root, "vendor/formal-verification-suite/LICENSE"), "utf8")).toStartWith("MIT License");
    for (const [path, entry] of Object.entries(files)) {
      expect(entry.action, path).toBe("omit");
      expect(entry.action === "omit" && entry.reason, path).toContain("base switch");
    }
  });

  test("committed skills/ equals a fresh fail-closed import of vendor/", () => {
    expect(() => runSync({ vendorRoot: join(root, "vendor"), localDir, outDir: skillsDir, manifest, mode: "check" })).not.toThrow();
  });

  test("every transform records an expected blob and positive occurrence counts", () => {
    for (const [path, entry] of Object.values(manifest.sources).flatMap((s) => Object.entries(s.files))) {
      expect(entry.blob, path).toMatch(/^[0-9a-f]{40}$/);
      if (entry.action === "transform") {
        expect(entry.edits.length, path).toBeGreaterThan(0);
        for (const edit of entry.edits) expect(edit.count, path).toBeGreaterThan(0);
      }
    }
  });
});

describe("shipped skills", () => {
  const shipped = dirs(skillsDir);

  test("are the plain skills minus collisions, plus the skills added in #19, #34 and #35, plus reframe and lean-check", () => {
    const expected = [
      ...PLAIN.filter((s) => !NEVER_SHIP.includes(s)), ...FORMAL_VERIFICATION, ...ADDED_PLAIN, ...PORTED,
      ...COPIED_35, ...TRANSFORMED_35, ...ADDED_EB55343, ...LOCAL_ONLY,
    ].sort();
    expect(expected.length).toBe(51);
    expect(shipped).toEqual(expected);
  });

  test("name each skill in frontmatter after its folder", () => {
    for (const name of shipped) {
      const head = readFileSync(join(skillsDir, name, "SKILL.md"), "utf8").match(/^---\n([\s\S]*?)\n---\n/);
      expect(head?.[1].match(/^name: (.+)$/m)?.[1], name).toBe(name);
      expect(head?.[1], name).toMatch(/^description: \S/m);
    }
  });

  test("link only to files that ship", () => {
    const broken = files(skillsDir).filter((f) => f.endsWith(".md")).flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)]
        .map((m) => m[1])
        .filter((target) => !/^[a-z][a-z0-9+.-]*:/i.test(target))
        .filter((target) => !existsSync(resolve(dirname(f), target)))
        .map((target) => `${f.slice(skillsDir.length + 1)} -> ${target}`),
    );
    expect(broken).toEqual([]);
  });

  test("keep the statechart and lean-check launchers executable", () => {
    expect(statSync(join(skillsDir, "statechart/scripts/statechart")).mode & 0o111).not.toBe(0);
    expect(statSync(join(skillsDir, "lean-check/scripts/lean-check")).mode & 0o111).not.toBe(0);
  });

  test("keep upstream text byte for byte, except the reviewed transforms", () => {
    for (const name of shipped) {
      for (const file of files(join(skillsDir, name))) {
        const rel = file.slice(skillsDir.length + 1);
        if (existsSync(join(localDir, "skills", rel))) {
          // Repository-owned file: the import copies it from local/; the drift check above covers its bytes.
          expect(pstack.files[`skills/${rel}`], rel).toBeUndefined();
          continue;
        }
        if (rel in TRANSFORMED) {
          const entry = pstack.files[TRANSFORMED[rel]];
          expect(entry?.action, rel).toBe("transform");
          expect(("to" in entry && entry.to) || TRANSFORMED[rel], rel).toBe(`skills/${rel}`);
          continue;
        }
        expect(pstack.files[`skills/${rel}`]?.action, rel).toBe("copy");
        expect(readFileSync(file).equals(readFileSync(join(vendorDir, "skills", rel))), rel).toBe(true);
      }
    }
  });

  test("contain no Cursor primitive or model reference", () => {
    const hits = files(skillsDir).flatMap((f) =>
      findForbidden(readFileSync(f, "utf8")).map((h) => `${f.slice(root.length + 1)}:${h.line} ${h.rule} ${h.match}`),
    );
    expect(hits).toEqual([]);
  });
});

describe("findForbidden", () => {
  // Real upstream text at the pin: each rule must catch the Cursor-bound skills it exists for.
  // Upstream interrogate lost its literal Cursor terms at c742dd6 (#19), and `how` lost `.mdc` and
  // model slugs at 792440e; `how` and `setup-pstack` together still cover subagent_type, readonly,
  // mdc, cursor-home, and model-slug.
  const upstream = (skill: string) => readFileSync(join(vendorDir, "skills", skill, "SKILL.md"), "utf8");
  const rulesIn = (text: string) => new Set(findForbidden(text).map((h) => h.rule));

  test.each<[string, Rule[]]>([
    ["how", ["subagent_type", "readonly"]],
    ["setup-pstack", ["mdc", "cursor-home", "model-slug"]],
  ])("flags upstream %s", (skill, rules) => {
    const found = rulesIn(upstream(skill));
    for (const rule of rules) expect(found.has(rule), `${skill}: ${rule}`).toBe(true);
  });

  test("flags provider/model refs and frontmatter model keys", () => {
    expect(rulesIn("use anthropic/claude-opus-5-5 here")).toContain("model-ref");
    expect(rulesIn("---\nname: x\nmodel: cpa/gpt-6-sol\n---\n")).toContain("model-ref");
  });

  test("allows TypeScript readonly and generic prose", () => {
    expect(findForbidden('type Id = string & { readonly __brand: "Id" };')).toEqual([]);
    expect(findForbidden("disable-model-invocation: true\nModel variants with a discriminant.")).toEqual([]);
  });

  test("reports each forbidden term with its source line and does not treat body keys as frontmatter", () => {
    expect(findForbidden("---\nname: x\nthinking: high\n---\nmodel: generic\nsubagent_type: Task\n.cursor/skills/a.mdc\n~/.cursor\nreadonly judge\nopenai/gpt-5\nclaude-opus-5")).toEqual([
      { rule: "model-ref", line: 3, match: "thinking: high" },
      { rule: "subagent_type", line: 6, match: "subagent_type" },
      { rule: "mdc", line: 7, match: ".mdc" },
      { rule: "cursor-dir", line: 7, match: ".cursor/" },
      { rule: "cursor-home", line: 8, match: "~/.cursor" },
      { rule: "readonly", line: 9, match: "readonly" },
      { rule: "model-slug", line: 10, match: "gpt-5" },
      { rule: "model-ref", line: 10, match: "openai/gpt-5" },
      { rule: "model-slug", line: 11, match: "claude-opus-5" },
    ]);
  });
});
