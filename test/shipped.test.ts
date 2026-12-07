import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { findForbidden, type Rule } from "../scripts/forbidden.ts";
import { buildOutput, runSync, type Manifest } from "../scripts/sync.ts";

const root = resolve(import.meta.dir, "..");
const manifest: Manifest = JSON.parse(readFileSync(join(root, "sync/manifest.json"), "utf8"));
const pstack = manifest.sources.pstack;
const suite = manifest.sources["formal-verification-suite"];
const vendorDir = join(root, "vendor", "pstack");
const suiteDir = join(root, "vendor", "formal-verification-suite");
// Owner decision 2026-12-07 ("theirs as base, our parts on top"): these skills ship from
// edxeth/formal-verification-suite; our parts are transforms on its files and local/ files.
const SUITE_BASE = ["create-formal-verification-skill", "lean-check", "statechart"];
const sourceOf = (rel: string) => (SUITE_BASE.includes(rel.split("/")[0]) ? suite : pstack);
const vendorOf = (rel: string) => (SUITE_BASE.includes(rel.split("/")[0]) ? suiteDir : vendorDir);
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
// First this repository's own skill (local/skills/lean-check); from 2026-12-07 it ships from formal-verification-suite.
const LOCAL_ONLY = ["lean-check"];
// Shipped path under skills/ -> upstream source, for the reviewed transforms only.
const TRANSFORMED: Record<string, string> = {
  "no-comments/SKILL.md": "skills/no-comments/SKILL.md",
  "no-comments/references/comment-sicko.md": "agents/comment-sicko.md",
  ...Object.fromEntries(TRANSFORMED_35.map((s) => [`${s}/SKILL.md`, `skills/${s}/SKILL.md`])),
  // Owner rules: TLA+ models are checked with the everystate pinned by the repository or by Nix, and Lean is the one on
  // PATH; maintain-formal-verification-skill compares everystate with Java TLC; lean-check stays asked-only.
  ...Object.fromEntries([...FORMAL_VERIFICATION, "lean-check"].map((s) => [`${s}/SKILL.md`, `skills/${s}/SKILL.md`])),
  // lean-check: the T.ctorIdx exception (Inspect.lean, layout.md) and the Lean-on-PATH message (lean-check.ts).
  ...Object.fromEntries(["references/layout.md", "scripts/Inspect.lean", "scripts/lean-check.ts"].map((f) => [`lean-check/${f}`, `skills/lean-check/${f}`])),
  // The live chart page (local/skills/statechart): compile() hands the page its parts, the worker writes it, --open opens it.
  // The view's rules export (ir.ts, frontends/view.ts) and the label escaping that the overview shares (backends/mermaid.ts).
  ...Object.fromEntries(["pipeline.ts", "worker.ts", "statechart.ts", "ir.ts", "frontends/view.ts", "backends/mermaid.ts"].map((f) => [`statechart/scripts/${f}`, `skills/statechart/scripts/${f}`])),
  "statechart/references/render.md": "skills/statechart/references/render.md",
  // Lean mode (cursor/plugins #1366): `Readonly<Record<string, V>>` becomes the mapped type `{ readonly [k in string]: V }`,
  // whose keyof is `string` as upstream's is (an index signature would widen it to `string | number`),
  // because the Cursor-flag check reads the word `Readonly`.
  ...Object.fromEntries(["lean/toolchain.ts", "lean/ir.ts", "lean/backends/mermaid.ts"].map((f) => [`statechart/scripts/${f}`, `skills/statechart/scripts/${f}`])),
  // A lean on PATH that exists but fails stops with its stderr; no mise install of Lean (a check downloads nothing).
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

  // Owner decision 2026-12-07: edxeth/formal-verification-suite v0.1.0 is the base of the verification skills it ships
  // and we ship too. Its files under those skills ship (its own statechart tests aside); the rest stays omitted, and
  // pstack's copies of those skills are omitted.
  test("pins formal-verification-suite at v0.1.0 and ships exactly its three base skills", () => {
    const { files, ...pin } = suite;
    expect(pin).toEqual({ repo: "https://github.com/edxeth/formal-verification-suite", path: "", commit: "aceb8a2ab8d4d116ab89cf85032c6ebc35ebd2f6" });
    expect(Object.keys(manifest.sources).sort()).toEqual(["formal-verification-suite", "pstack"]);
    expect(readFileSync(join(suiteDir, "LICENSE"), "utf8")).toStartWith("MIT License");
    for (const [path, entry] of Object.entries(files)) {
      const base = SUITE_BASE.some((s) => path.startsWith(`skills/${s}/`)) && !path.startsWith("skills/statechart/scripts/test/");
      expect(entry.action === "omit" ? "omit" : "ships", path).toBe(base ? "ships" : "omit");
      expect("shippedBy" in entry, path).toBe(false);
    }
    for (const [path, entry] of Object.entries(pstack.files))
      if (SUITE_BASE.some((s) => path.startsWith(`skills/${s}/`))) expect(entry.action, path).toBe("omit");
  });

  // Each pstack file of a base skill that the suite ships is omitted with shippedBy, so a suite bump that drops one
  // of them fails the import; pstack's statechart tests are omitted in both sources.
  test("ties every pstack omit of a base skill to the suite file that replaces it", () => {
    for (const [path, entry] of Object.entries(pstack.files)) {
      if (!SUITE_BASE.some((s) => path.startsWith(`skills/${s}/`))) continue;
      const suiteShips = suite.files[path] !== undefined && suite.files[path].action !== "omit";
      expect(entry.action === "omit" && entry.shippedBy, path).toBe(suiteShips ? "formal-verification-suite" : undefined);
      if (!suiteShips) expect(path, path).toStartWith("skills/statechart/scripts/test/");
    }
  });

  test("fails when a suite bump stops shipping a file that pstack omits for it", () => {
    const path = "skills/statechart/references/render.md";
    expect(pstack.files[path].action).toBe("omit");
    const dropped: Manifest = structuredClone(manifest);
    dropped.sources["formal-verification-suite"].files[path] = { action: "omit", blob: suite.files[path].blob, reason: "dropped by a bump" };
    expect(() => buildOutput(join(root, "vendor"), dropped, localDir)).toThrow(
      /pstack:skills\/statechart\/references\/render\.md: shippedBy formal-verification-suite, but formal-verification-suite does not ship skills\/statechart\/references\/render\.md/,
    );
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

  // An installed skill folder (npx skills add ... --skill <name>) holds only skills/<name>/, so each folder that ships
  // a file of formal-verification-suite carries edxeth's MIT notice itself.
  test("carry edxeth's licence notice in every skill folder that ships a suite file", () => {
    const fromSuite = new Set(Object.entries(suite.files).filter(([, e]) => e.action !== "omit")
      .map(([path, e]) => (("to" in e && e.to) || path).split("/")[1]));
    expect([...fromSuite].sort()).toEqual([...SUITE_BASE].sort());
    const licence = readFileSync(join(suiteDir, "LICENSE"), "utf8");
    for (const name of fromSuite) {
      const notice = join(skillsDir, name, "NOTICE");
      expect(existsSync(notice), name).toBe(true);
      expect(readFileSync(notice, "utf8"), name).toEndWith(`\n\n${licence}`);
    }
  });

  // Owner rule: lean-check runs only when asked. pi reads disable-model-invocation from the frontmatter and then never
  // offers the skill to the model; the description says so too.
  // Owner decision 2026-12-07: Pele comes only from STATECHART_PELE and is never installed. No shipped text may say
  // that a command installs Pele or needs the network for it.
  test("never say that statechart installs Pele or needs the network for it", () => {
    const claim = /\binstall(s|ed|ing)?\b.*\bpele\b|\bpele\b.*\binstall|needs? the network|connect to the network/i;
    const denial = /never install|do not install|not installed during|installs no/i;
    const hits = files(skillsDir).flatMap((f) => {
      const rel = f.slice(skillsDir.length + 1);
      // Every text under statechart, and any other shipped text that names Pele. Base64 font lines are skipped.
      return readFileSync(f, "utf8").split("\n").flatMap((line, i) =>
        line.length > 5000 || !(rel.startsWith("statechart/") || /pele/i.test(line)) ? [] :
          line.split(/(?<=[.;])\s+/).filter((s) => claim.test(s) && !denial.test(s)).map((s) => `${rel}:${i + 1}: ${s.slice(0, 160)}`));
    });
    expect(hits).toEqual([]);
  });

  // Owner decision 2026-12-07: no Java runs. A TLA+ check on Java TLC moves to everystate before its first run (step 2),
  // so every later step that reruns or breaks a check (5, 6) runs everystate; one that everystate cannot run is blocked.
  test("move a Java TLC check to everystate before the first run, and never tell the agent to keep, install or run Java", () => {
    const text = readFileSync(join(skillsDir, "maintain-formal-verification-skill/SKILL.md"), "utf8");
    const steps = [...text.matchAll(/^(\d)\. \*\*([^*]+)\*\*([\s\S]*?)(?=^\d\. \*\*|^## )/gm)].map((m) => ({ n: Number(m[1]), title: m[2], body: m[3] }));
    expect(steps.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6]);
    // The first step that runs a check is the one that moves it to everystate.
    const firstRun = steps.find((s) => /\b(run|rerun)\b[^.]*\bcheck|Run each check/i.test(s.title + s.body))!;
    expect(firstRun.n).toBe(2);
    expect(firstRun.body).toMatch(/Java TLC[^.]*: install and run no Java\. Move its command to everystate at a pinned version now/);
    expect(firstRun.body).toContain("When everystate cannot run the model, mark the check blocked, report why, and leave it out of steps 3 to 6.");
    // No later step mentions Java or TLC at all, so none can need them.
    for (const s of steps.filter((s) => s.n > firstRun.n)) expect(`${s.n}: ${s.body}`).not.toMatch(/Java|TLC/);
    // Outside the sentence that forbids it, nothing tells the agent to keep, install or run Java.
    const sentences = text.split(/(?<=\.)\s+/).filter((s) => !/install and run no Java/i.test(s));
    expect(sentences.filter((s) => /\b(run|install|keep|use)\b[^.]*\bJava\b|\bJava\b[^.]*\b(run|install|keep)\b/i.test(s))).toEqual([]);
  });

  test("keep lean-check asked-only", () => {
    const head = readFileSync(join(skillsDir, "lean-check/SKILL.md"), "utf8").match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
    expect(head.match(/^disable-model-invocation: (.*)$/m)?.[1]).toBe("true");
    expect(head).toMatch(/Use it when the owner asks \(\/lean-check\)/);
    expect(head).not.toMatch(/unasked/);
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
          expect(sourceOf(rel).files[`skills/${rel}`]?.action ?? "omit", rel).toBe("omit");
          continue;
        }
        if (rel in TRANSFORMED) {
          const entry = sourceOf(rel).files[TRANSFORMED[rel]];
          expect(entry?.action, rel).toBe("transform");
          expect(("to" in entry && entry.to) || TRANSFORMED[rel], rel).toBe(`skills/${rel}`);
          continue;
        }
        expect(sourceOf(rel).files[`skills/${rel}`]?.action, rel).toBe("copy");
        expect(readFileSync(file).equals(readFileSync(join(vendorOf(rel), "skills", rel))), rel).toBe(true);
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
