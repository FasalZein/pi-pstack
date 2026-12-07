import { afterAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { inspect } from "node:util";
import { join, resolve } from "node:path";
import fc from "fast-check";
import { drawings, fillTemplate, mmdEdges, overviewText, type PageData, pageData, type Pele, withDrawings, writePage } from "../skills/statechart/scripts/backends/page.ts";
import { mermaidLines } from "../skills/statechart/scripts/backends/mermaid.ts";
import { checkView } from "../skills/statechart/scripts/frontends/view.ts";
import type { CheckResult, Graph, Rule, State, Step } from "../skills/statechart/scripts/ir.ts";
import { loadPele } from "../skills/statechart/scripts/pele.ts";
import { compile } from "../skills/statechart/scripts/pipeline.ts";

const repo = resolve(import.meta.dir, "..");
const launcher = join(repo, "skills/statechart/scripts/statechart");
const corpus = join(repo, "vendor/pstack/skills/statechart/scripts/test/corpus");
const template = readFileSync(join(repo, "skills/statechart/assets/chart.html"), "utf8");

/** Every rule of the contract (statechart/page@1, versions 1 to 3) that the data alone can show. Returns the broken ones. */
export function contractErrors(d: PageData): string[] {
  const errors: string[] = [];
  const check = (ok: boolean, what: string) => ok || errors.push(what);
  const ids = [...d.states.map((s) => s.id), ...d.steps.map((t) => t.id)];
  check(new Set(ids).size === ids.length, "ids are unique");
  const states = new Map(d.states.map((s) => [s.id, s]));
  const steps = new Map(d.steps.map((t) => [t.id, t]));
  const groups = new Set(d.groups.map((g) => g.name));
  const rules = new Set(d.rules.map((r) => r.name));
  const leaves = d.states.filter((s) => !s.composite);
  const regions = [...new Set(d.states.map((s) => s.region))];
  check(d.counts.chartStates === leaves.length, "chartStates counts the states that are not parents");
  // The budget of the chart is 500 model states (SKILL.md); above it the chart is partial and says so.
  // A drawing run that stopped early is partial too, with a count within the budget.
  check(d.counts.modelStates <= 500 || d.partial !== null, "partial when TLC went over the budget");
  for (const s of d.states) {
    check(s.group === null || groups.has(s.group), "group resolves: " + s.group);
    for (const b of s.breaks) check(rules.has(b), "rule resolves: " + b);
    check(s.modelStates >= 1 && Object.keys(s.example).length > 0, s.id + " stands for a model state and has an example");
    check(s.parent === null || states.get(s.parent)?.composite === true, s.id + " has a parent state as its parent");
    check(s.parent === null || states.get(s.parent)?.region === s.region, s.id + " is in the region of its parent");
    check(!s.marks.includes("breaks") && !s.marks.includes("mayBreak") || s.breaks.length > 0, s.id + " has a mark only with a broken rule");
  }
  for (const s of d.states.filter((x) => x.composite)) {
    const under = (x: (typeof d.states)[number]): number =>
      x.composite ? d.states.filter((c) => c.parent === x.id).reduce((n, c) => n + under(c), 0) : x.modelStates;
    check(under(s) === s.modelStates, s.id + " counts the model states of the states inside it");
  }
  for (const t of d.steps) check(states.has(t.from) && states.has(t.to), t.id + " ends resolve");
  for (const p of d.paths) {
    check(d.rules.some((r) => r.name === p.rule && r.kind === p.ruleKind && r.outcome === "broken"), "path rule resolves to a broken rule of its kind: " + p.rule);
    const first = p.steps[0];
    check(first.step === null && first.label === null && first.steps.length === 0, p.rule + " begins with no step");
    for (const [i, s] of p.steps.entries()) {
      check(s.states.length === regions.length, p.rule + " step " + i + " names one state for each region");
      for (const [r, id] of s.states.entries()) {
        const x = states.get(id);
        check(x !== undefined && !x.composite && x.region === regions[r], p.rule + " step " + i + " state " + id + " is a state of region " + r);
        if (i === 0) check(x?.start === true, p.rule + " starts at a start state");
      }
      if (i === 0) continue;
      const prev = p.steps[i - 1].states;
      // Contract v4: steps holds one step for each region that changes, in the order of the regions, from the state
      // before to the state now; step is the first of them.
      const changed = s.states.map((id, r) => [prev[r], id]).filter(([a, b]) => a !== b);
      check(s.step === (s.steps[0] ?? null), p.rule + " step " + i + " step is the first of steps");
      check(s.steps.length >= changed.length && changed.every(([a, b], k) => steps.get(s.steps[k])?.from === a && steps.get(s.steps[k])?.to === b), p.rule + " step " + i + " has a step for each region that changes");
      // A walk in steps: the step leaves a state of the step before and reaches a state of this step.
      if (s.step === null) check(JSON.stringify(prev) === JSON.stringify(s.states), p.rule + " step " + i + " with no step stays");
      else {
        const t = steps.get(s.step);
        check(t !== undefined && prev.includes(t.from) && s.states.includes(t.to), p.rule + " step " + i + " walks");
      }
    }
    check(p.loopsTo === null ? p.kind === "to a break" : p.kind === "repeats forever" && p.loopsTo < p.steps.length, p.rule + " loop");
  }
  for (const [name, map] of Object.entries(d.maps)) {
    check(!map.svg.includes('data-id="legend"'), name + " has no legend box");
    for (const [dataId, s] of Object.entries(map.nodes)) {
      check(states.has(s), name + " node " + dataId + " resolves");
      check(map.svg.includes('data-id="' + dataId + '"'), name + " node " + dataId + " is in the SVG");
    }
    check(d.states.every((s) => Object.values(map.nodes).includes(s.id)), name + " draws every state, parents too");
    const shown = new Set<string>();
    for (const e of map.edges) {
      check(map.svg.includes('data-id="' + e.id + '"'), name + " edge " + e.id + " is in the SVG");
      check(states.has(e.from) && states.has(e.to), name + " edge " + e.id + " ends resolve");
      for (const t of e.steps) {
        check(steps.has(t), name + " edge " + e.id + " step " + t + " resolves");
        shown.add(t);
      }
    }
    check(d.steps.every((t) => shown.has(t.id)), name + ": every step is on an edge of the drawing");
  }
  // Overview: one box per group when there are two or more, every state in exactly one box or ungrouped,
  // each arrow's steps exactly the steps that cross between its two ends.
  const used = d.groups.filter((g) => leaves.some((s) => s.group === g.name)).map((g) => g.name);
  check((d.overview === null) === used.length < 2, "an overview exactly when the chart has two groups or more");
  if (d.overview) {
    const o = d.overview;
    const named = Object.values(o.nodes);
    check(JSON.stringify(named.filter((n) => groups.has(n) && !states.has(n)).sort()) === JSON.stringify([...used].sort()), "one box for each group");
    // Second source: the states Pele drew under their own id in the overview, through the overview's node map.
    check(JSON.stringify([...o.ungrouped].sort()) === JSON.stringify(named.filter((n) => states.has(n)).sort()), "ungrouped lists the states drawn as themselves");
    for (const s of leaves) check((s.group !== null && named.includes(s.group)) !== o.ungrouped.includes(s.id), s.id + " is in exactly one box or ungrouped");
    for (const dataId of Object.keys(o.nodes)) check(o.svg.includes('data-id="' + dataId + '"'), "overview node " + dataId + " is in the SVG");
    const end = (id: string) => states.get(id)!.group ?? id;
    const want = new Map<string, string[]>();
    for (const t of d.steps) if (end(t.from) !== end(t.to)) want.set(JSON.stringify([end(t.from), end(t.to)]), [...(want.get(JSON.stringify([end(t.from), end(t.to)])) ?? []), t.id]);
    const got = new Map(o.edges.map((e) => [JSON.stringify([e.from, e.to]), e.steps]));
    check(JSON.stringify([...want].sort()) === JSON.stringify([...got].sort()), "overview arrows carry exactly the crossing steps");
    for (const e of o.edges) check(o.svg.includes('data-id="' + e.id + '"'), "overview edge " + e.id + " is in the SVG");
  }
  return errors;
}

/** The data the filled page carries: the text of its chart-data element, read as a browser reads it. */
const scriptText = (html: string) => {
  const open = '<script id="chart-data" type="application/json">';
  const at = html.indexOf(open) + open.length;
  return html.slice(at, html.indexOf("</script", at));
};

/** Pele 1.9.0 from Nix (owner decision 2026-12-07): the folder STATECHART_PELE names, never a download. */
function peleFolder(): string {
  const dir = process.env.STATECHART_PELE;
  if (!dir) throw new Error("Set STATECHART_PELE to the Nix pele 1.9.0 folder (nix build <nix-platform>#pele --no-link --print-out-paths) to run the page tests.");
  return dir;
}
let pele: Pele;
const lazyPele = async () => (peleFolder(), (pele ??= await loadPele()));

// Hostile text: HTML, script endings, quotes, newlines, Mermaid syntax, and the patterns of a String.replace
// replacement string ($&, $`, $', $$), which once wrote the data's own markup into the page.
const hostile = fc
  .array(fc.constantFrom("<", "</script>", "<!--", '"', "'", "\n", "-->", ":", ";", "#", "[*]", "{", "}", "%%", "&amp;", "a", "b", "é", " ", "state", "\\", "$", "$&", "$`", "$'", "$$", "\u2028"), { minLength: 1, maxLength: 5 })
  .map((parts) => parts.join(""));
const RULE: Rule = { kind: "invariant", name: "Inv" };
const PROP: Rule = { kind: "property", name: "Live" };

const scenario = fc.record({
  // One state, a few, or more than 40 (the page opens folded).
  n: fc.oneof({ arbitrary: fc.integer({ min: 1, max: 6 }), weight: 12 }, { arbitrary: fc.integer({ min: 41, max: 45 }), weight: 1 }),
  extra: fc.array(fc.tuple(fc.nat(5), fc.nat(5), fc.constantFrom("A", "B")), { maxLength: 6 }),
  broken: fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
  // nested: a parent inside a parent; regions3: three regions.
  shape: fc.constantFrom("flat", "parents", "nested", "regions", "regions3"),
  // Partial: TLC went over the budget, so the chart holds only the paths (result.paths).
  partial: fc.boolean(),
  // Pairs of model states with one name: the step inside a pair is hidden (a path step with no step).
  pairs: fc.boolean(),
  names: fc.array(hostile, { minLength: 6, maxLength: 6 }),
  parents: fc.array(fc.nat(1), { minLength: 6, maxLength: 6 }),
  steps: fc.array(hostile, { minLength: 2, maxLength: 2 }),
  grouped: fc.boolean(),
  lasso: fc.boolean(),
  title: fc.option(hostile, { nil: undefined }),
  rulesSay: fc.boolean(),
  ungroup: fc.boolean(),
});
type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never;

function build(s: Scenario) {
  const states = new Map<string, State>();
  for (let i = 0; i < s.n; i++) states.set(String(i), { vars: { x: i }, start: i === 0, breaks: s.broken[i % 6] && i ? [RULE] : [] });
  const steps: Step[] = [];
  for (let i = 1; i < s.n; i++) steps.push({ from: String(i - 1), to: String(i), action: "A" });
  steps.push({ from: String(s.n - 1), to: "0", action: "B" });
  for (const [f, t, a] of s.extra) if (f < s.n && t < s.n) steps.push({ from: String(f), to: String(t), action: a });
  const graph: Graph = { states, steps };
  const lasso = {
    start: "0",
    path: steps.slice(0, s.n).map((step) => ({ action: step.action, state: step.to, step })),
    loop: 0,
    stutters: false,
  };
  const broken = [...states.values()].some((x) => x.breaks.length);
  const firstBroken = [...states.values()].findIndex((x) => x.breaks.length);
  // TLC's shortest path to the first broken state, along the chain 0, 1, 2, ...
  const paths = s.partial
    ? firstBroken < 0
      ? []
      : [{ rule: RULE, start: "0", path: steps.slice(0, firstBroken).map((step) => ({ action: step.action, state: step.to, step })) }]
    : undefined;
  const result: CheckResult = {
    spec: { module: "Gen", variables: ["x"], invariants: ["Inv"], properties: s.lasso ? ["Live"] : [], deadlock: false, written: [], folder: "/nowhere" },
    graph,
    paths,
    rules: [{ rule: RULE, outcome: broken ? "broken" : "holds", messages: undefined }],
    properties: s.lasso ? [{ rule: PROP, outcome: "broken", messages: undefined, bug: lasso, initialOnly: false }] : [],
    exit: broken || s.lasso ? 1 : 0,
    stop: undefined,
    drawing: undefined,
    states: { distinct: s.partial ? 501 : s.n, initial: 1, complete: true, cut: false },
    messages: [],
  };
  const name = (x: number) => {
    const k = s.pairs ? Math.floor(x / 2) : x;
    return k < 6 ? s.names[k] : `${s.names[k % 6]} ${k}`;
  };
  const shapes = {
    flat: (x: number) => name(x),
    parents: (x: number) => (x ? [`P${s.parents[x % 6]}`, name(x)] : name(x)),
    nested: (x: number) => (x ? ["P", `Q${s.parents[x % 6]}`, name(x)] : name(x)),
    regions: (x: number) => ({ One: name(x), Two: `T${x % 2}` }),
    regions3: (x: number) => ({ One: name(x), Two: `T${x % 2}`, Three: `U${x % 3}` }),
  };
  const view = checkView(
    {
      state: (v: { x: number }) => shapes[s.shape](v.x),
      step: (action: string) => (action === "A" ? s.steps[0] : s.steps[1]),
      // Groups; with ungroup, a third group for the last model state. A chart state over model states of two groups has none.
      ...(s.grouped ? { group: (v: { x: number }) => (s.ungroup && v.x === s.n - 1 ? "last" : v.x % 2 ? "odd" : "even"), colors: { odd: "teal", even: "blue", last: "pink" } } : {}),
      ...(s.rulesSay ? { rules: { Inv: `It holds: ${s.names[5]}`, Live: "It goes on." } } : {}),
      ...(s.title === undefined ? {} : { title: s.title }),
    },
    inspect,
  );
  return { result, view };
}

// The one rejection that a generated view can earn: state() names one state both as a state and as a parent state.
// Any other error (an internal one such as "The chart lost track of ...") fails the property.
const VIEW_ERROR = /^The view's state\(\) returned .* both as a state and as a parent state/s;
async function pageOf(s: Scenario) {
  const { result, view } = build(s);
  let compiled;
  try {
    compiled = compile(result, view);
  } catch (error) {
    // A view that the pipeline rejects is not a page case.
    if (error instanceof Error && VIEW_ERROR.test(error.message)) return undefined;
    throw error;
  }
  if (!compiled.page) {
    // No page only when TLC went over the budget and no rule broke: there is no path to draw.
    if (s.partial && !s.lasso && result.paths!.length === 0) return undefined;
    throw new Error("a chart inside the budget, or with a broken rule, got no page");
  }
  const mmd = `${mermaidLines(compiled.page.chart).join("\n")}\n`;
  const built = pageData(compiled.page, { spec: "Gen.tla", config: "Gen.cfg", engine: "TLC" });
  const data = withDrawings(mmd, built, await lazyPele());
  return { data, mmd, html: fillTemplate(template, data) };
}

describe("chart.json obeys statechart/page@1 for generated charts", () => {
  test("rules, chart.mmd agreement, same bytes for the same input, and hostile text stays in its element", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        const page = await pageOf(s);
        fc.pre(page !== undefined);
        const { data, mmd, html } = page!;
        expect(contractErrors(data)).toEqual([]);
        // chart.mmd and the data hold the same states and the same drawn steps.
        const leaves = [...mmd.matchAll(/^\s*(s\d+): /gm)].map((m) => m[1]).sort();
        expect(data.states.filter((x) => !x.composite).map((x) => x.id).sort()).toEqual(leaves);
        const parents = [...mmd.matchAll(/^\s*state ".*" as (s\d+) \{$/gm)].map((m) => m[1]).sort();
        expect(data.states.filter((x) => x.composite).map((x) => x.id).sort()).toEqual(parents);
        // The view's rules export reaches rules[].says.
        expect(data.rules.find((r) => r.name === "Inv")?.says).toBe(s.rulesSay ? `It holds: ${s.names[5]}` : null);
        // The overview's labels count the chart states of each group and the steps of each arrow.
        const o = overviewText(data);
        if (o) {
          const { graph } = (await lazyPele()).parse(o.text) as unknown as { graph: { nodes: { id: string; label: string }[]; edges: { label: string }[] } };
          for (const g of data.groups) {
            const node = graph.nodes.find((n) => data.overview!.nodes[n.id] === g.name);
            const n = data.states.filter((x) => !x.composite && x.group === g.name).length;
            if (n) expect(node?.label).toBe(g.name + " (" + n + (n === 1 ? " state)" : " states)"));
          }
          for (const [i, e] of data.overview!.edges.entries())
            expect(graph.edges[i].label).toBe(e.steps.length + (e.steps.length === 1 ? " step" : " steps"));
          expect((await lazyPele()).render(o.text, { limit: 1_000_000, outputLimit: 8_000_000, maxEdges: 10_000 }).svg).toBe(data.overview!.svg);
        }
        // The two drawings are chart.mmd without its legend, top to bottom and left to right.
        // Pele's own parser is the second source: the same nodes and edges as chart.mmd, less the legend's.
        const { tall, wide } = drawings(mmd);
        const peleNow = await lazyPele();
        const shape = (text: string) => {
          const { graph } = peleNow.parse(text) as unknown as { graph: { nodes: { id: string }[]; edges: { start: string; end: string }[] } };
          return { nodes: graph.nodes.map((n) => n.id).filter((id) => !/^(legend|lg)/.test(id)), edges: graph.edges.map((e) => [e.start, e.end]).filter(([a, b]) => !/^(legend|lg)/.test(a) && !/^(legend|lg)/.test(b)) };
        };
        const full = shape(mmd);
        for (const text of [tall, wide]) {
          expect(shape(text)).toEqual(full);
          expect((peleNow.parse(text).graph as unknown as { nodes: { id: string }[] }).nodes.some((n) => n.id === "legend")).toBe(false);
        }
        // Wide is left to right (one direction line, at the top level); tall has no direction line anywhere.
        expect(wide.split("\n").filter((l) => /^\s*direction\b/.test(l))).toEqual(["  direction LR"]);
        expect(tall.split("\n").filter((l) => /^\s*direction\b/.test(l))).toEqual([]);
        // Each edge of chart.mmd between two drawn nodes is an edge of the map.
        const withSteps = mmdEdges(mmd).filter(([f]) => f !== null);
        expect(withSteps.every(([f, to]) => data.maps.tall.edges.some((e) => e.from === f && e.to === to))).toBe(true);
        // Same input, same bytes.
        const again = await pageOf(s);
        expect(JSON.stringify(again!.data)).toBe(JSON.stringify(data));
        expect(again!.html).toBe(html);
        // The page's chart-data element holds exactly the data: hostile labels cannot end it early.
        expect(JSON.parse(scriptText(html))).toEqual(JSON.parse(JSON.stringify(data)));
        expect(scriptText(html)).not.toContain("<");
      }),
      { numRuns: 200 },
    );
  }, 120_000);
});


// The model checker comes from the setup, never from a download: JAVA (an everystate-java, pinned by the repository or
// by Nix) and TLA2TOOLS must be set, as statechart itself requires.
const checkerEnv = (): NodeJS.ProcessEnv => {
  if (!process.env.JAVA || !process.env.TLA2TOOLS)
    throw new Error("Set JAVA (everystate-java, pinned by Nix) and TLA2TOOLS to run the checker tests.");
  return process.env;
};
const run = (args: string[], env: NodeJS.ProcessEnv) =>
  new Promise<number | null>((done, fail) => {
    const child = spawn(launcher, args, { env, stdio: "ignore" });
    child.on("error", fail);
    child.on("close", done);
  });

// Differential: the real checker on small specs; chart.json against report.md and chart.mmd.
describe("chart.json agrees with report.md and chart.mmd from the real checker", () => {
  const { EVERYSTATE_BINARY: _binary, ...env } = checkerEnv();
  // One real checker run per test, each within its own limit.
  for (const name of ["Login", "LoginParallel", "MediaPlayerProps"])
    describe(name, () => {
      const tmp = mkdtempSync(join(tmpdir(), "statechart-page-"));
      afterAll(() => rmSync(tmp, { recursive: true, force: true }));
      const dir = join(corpus, name);
      const args = (out: string) => [join(dir, `${name}.tla`), "--view", join(dir, "view.mjs"), "--out", out];
      const read = (d: string, f: string) => readFileSync(join(tmp, d, f), "utf8");
      let first: Promise<number | null> | undefined;
      const runA = () => (first ??= run(args(join(tmp, "a")), env));
      test("chart.json against report.md and chart.mmd", async () => {
        await runA();
        const data: PageData = JSON.parse(read("a", "chart.json"));
        const mmd = read("a", "chart.mmd");
        const report = read("a", "report.md");
        expect(contractErrors(data)).toEqual([]);
        expect(data.engine).toBe(read("a", "tlc.out").split("\n")[0]);
        const leaves = [...mmd.matchAll(/^\s*(s\d+): (.*)$/gm)].map((m) => [m[1], m[2]]);
        expect(data.states.filter((s) => !s.composite).map((s) => [s.id, s.label])).toEqual(leaves);
        // Each path step's states, in the reader's words, are the states the report gives for that step.
        const words = (ids: string[]) =>
          ids.map((id) => data.states.find((s) => s.id === id)!).map((s) => (s.region ? s.region + " " + s.label : s.label)).join(", ");
        // Each broken rule's shortest path in report.md is the path in chart.json, step label by step label.
        const sections = [...report.matchAll(/^## (\S+) breaks\n(?:.*\n)*?(?:The shortest path has|TLC's counterexample is in \S+\. It has) (\d+) steps?[^\n]*\n((?:\d+\. .*\n)+)/gm)];
        expect(sections.length).toBe(data.paths.length);
        for (const [, rule, count, lines] of sections) {
          const path = data.paths.find((p) => p.rule === rule)!;
          expect(path.steps.length).toBe(Number(count) + 1);
          const labels = lines.trim().split("\n").map((l) => l.replace(/^\d+\. /, "")).slice(1).map((l) => l.slice(0, l.lastIndexOf(": ")));
          expect(path.steps.slice(1).map((s) => s.label)).toEqual(labels);
          const reached = lines.trim().split("\n").map((l) => l.replace(/^\d+\. /, "")).map((l, i) => (i ? l.slice(l.lastIndexOf(": ") + 2) : l));
          expect(path.steps.map((s) => words(s.states))).toEqual(reached);
        }
        expect(data.rules.map((r) => r.name).sort()).toEqual(
          [...report.matchAll(/^## (\S+) breaks$/gm)].map((m) => m[1]).concat(report.match(/^## Rules that hold\n(.*)$/m)?.[1].split(", ") ?? []).sort(),
        );
      }, 60_000);
      // Another folder, time zone and locale give the same bytes.
      test("same bytes from another folder, time zone and locale", async () => {
        await runA();
        await run(args(join(tmp, "elsewhere", "b")), { ...env, TZ: "Pacific/Chatham", LANG: "de_DE.UTF-8", LC_ALL: "de_DE.UTF-8" });
        expect(read("elsewhere/b", "chart.json")).toBe(read("a", "chart.json"));
        expect(read("elsewhere/b", "chart.html")).toBe(read("a", "chart.html"));
      }, 60_000);
    });
});

const runCaught = (args: string[], env: NodeJS.ProcessEnv) =>
  new Promise<{ status: number | null; stderr: string }>((done, fail) => {
    const child = spawn(launcher, args, { env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("error", fail);
    child.on("close", (status) => done({ status, stderr }));
  });

/** An npm first on PATH that records each call and fails: statechart must never run it. */
const recordingNpm = (tmp: string) => {
  const bin = join(tmp, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(tmp, "npm.log");
  writeFileSync(join(bin, "npm"), `#!/bin/sh\necho "$*" >> "${log}"\nexit 1\n`, { mode: 0o755 });
  return { bin, calls: () => (existsSync(log) ? readFileSync(log, "utf8") : "") };
};

// Requirement: the page never costs the report. Without Pele, or with a mapping that fails, the command
// writes report.md, chart.mmd and tlc.out as before, neither page file, one line on stderr, and its usual exit.
describe("a page that cannot be built leaves the report as it was", () => {
  // Owner decision 2026-12-07: Pele comes from STATECHART_PELE (Nix), and a check downloads nothing. With it unset,
  // an empty folder or another version, the run writes no page, keeps the exit it has with a page, and never runs npm.
  const nixPele = peleFolder();
  const badPele = (tmp: string) => {
    const empty = join(tmp, "empty-pele");
    mkdirSync(empty, { recursive: true });
    const wrong = join(tmp, "wrong-pele");
    mkdirSync(join(wrong, "dist"), { recursive: true });
    writeFileSync(join(wrong, "package.json"), JSON.stringify({ name: "pele", version: "1.8.0" }));
    writeFileSync(join(wrong, "dist", "pele.js"), readFileSync(join(nixPele, "dist", "pele.js")));
    return [["unset", undefined], ["an empty folder", empty], ["version 1.8.0", wrong]] as const;
  };
  for (const name of ["Login", "LoginParallel"])
    test(`${name}: a page with STATECHART_PELE, none without a usable one, the same exit, and npm never runs`, async () => {
      const tmp = mkdtempSync(join(tmpdir(), "statechart-pele-"));
      try {
        const dir = join(corpus, name);
        const { EVERYSTATE_BINARY: _binary, STATECHART_PELE: _pele, ...env } = checkerEnv();
        const stub = recordingNpm(tmp);
        const go = (out: string, pele: string | undefined) =>
          runCaught([join(dir, `${name}.tla`), "--view", join(dir, "view.mjs"), "--out", join(tmp, out)], {
            ...env, ...(pele === undefined ? {} : { STATECHART_PELE: pele }), XDG_CACHE_HOME: join(tmp, "cache"), PATH: `${stub.bin}:${env.PATH}`,
          });
        const withPage = await go("page", nixPele);
        expect(withPage.stderr).toBe("");
        expect(readdirSync(join(tmp, "page")).sort()).toEqual(["chart.html", "chart.json", "chart.mmd", "report.md", "tlc.out"]);
        expect(withPage.status).toBe(name === "Login" ? 0 : 1);
        for (const [what, pele] of badPele(tmp)) {
          const out = `no-page-${what.replace(/\W+/g, "-")}`;
          const r = await go(out, pele);
          expect({ what, status: r.status }).toEqual({ what, status: withPage.status });
          expect(r.stderr.trim().split("\n"), what).toHaveLength(1);
          expect(r.stderr, what).toMatch(/^No chart\.html or chart\.json: .*STATECHART_PELE.*1\.9\.0/);
          expect(r.stderr, what).not.toMatch(/network|npm install/i);
          expect(readdirSync(join(tmp, out)).sort(), what).toEqual(["chart.mmd", "report.md", "tlc.out"]);
          expect(readFileSync(join(tmp, out, "report.md"), "utf8"), what).toBe(readFileSync(join(tmp, "page", "report.md"), "utf8"));
        }
        expect(stub.calls()).toBe("");
        expect(existsSync(join(tmp, "cache"))).toBe(false);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }, 180_000);

  // Requirement (N-9): --open after a failed page says there is no page, not that there is no chart.
  test("--open with no Pele says there is no page, and keeps the checker's exit", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "statechart-noopen-"));
    try {
      const dir = join(corpus, "Login");
      const { EVERYSTATE_BINARY: _binary, STATECHART_PELE: _pele, ...env } = checkerEnv();
      const stub = recordingNpm(tmp);
      const r = await runCaught([join(dir, "Login.tla"), "--view", join(dir, "view.mjs"), "--out", join(tmp, "out"), "--open"], {
        ...env,
        PATH: `${stub.bin}:${env.PATH}`,
      });
      expect(r.status).toBe(0);
      const lines = r.stderr.trim().split("\n");
      expect(lines).toHaveLength(2);
      expect(lines[1]).toMatch(/^There is no chart\.html to open: the page could not be built\. Open chart\.mmd instead\.$/);
      expect(readdirSync(join(tmp, "out")).sort()).toEqual(["chart.mmd", "report.md", "tlc.out"]);
      expect(stub.calls()).toBe("");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 120_000);

  test("Pele's drawing does not map onto the chart", async () => {
    const s = { n: 3, extra: [], broken: [false, true, false, false, false, false], shape: "flat", names: ["a", "b", "c", "d", "e", "f"], parents: [0, 0, 0, 0, 0, 0], steps: ["go", "back"], grouped: false, lasso: false, rulesSay: false, title: undefined } as Scenario;
    const { result, view } = build(s);
    const compiled = compile(result, view);
    const tmp = mkdtempSync(join(tmpdir(), "statechart-badmap-"));
    try {
      for (const [name, parts] of compiled.files) writeFileSync(join(tmp, name), [...parts].join("") + "\n");
      const real = await lazyPele();
      // A drawing that lost its data-ids: the map cannot be checked against it.
      const lost: Pele = { parse: (x, o) => real.parse(x, o), render: (x, o) => ({ svg: real.render(x, o).svg.replaceAll("data-id=", "data-x=") }) };
      const said = await writePage(tmp, compiled.page!, { spec: "Gen.tla", config: "Gen.cfg" }, async () => lost);
      expect(said).toMatch(/^No chart\.html or chart\.json: The chart page cannot be built: Pele did not draw .*Show the user chart\.mmd/);
      expect(said).not.toContain("\n");
      expect(existsSync(join(tmp, "chart.json")) || existsSync(join(tmp, "chart.html"))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// Requirement (contract: "With no chart ... neither file is written"): a run above the chart's budget of 500
// states where every rule holds has no chart, so it writes neither chart.json nor chart.html.
describe("no chart, no page", () => {
  test("above the budget with every rule holding", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "statechart-nochart-"));
    try {
      writeFileSync(join(tmp, "Big.tla"), "---- MODULE Big ----\nEXTENDS Naturals\nVARIABLE n\nInit == n = 0\nNext == n' = (n + 1) % 600\nSpec == Init /\\ [][Next]_n\nSmall == n < 600\n====\n");
      writeFileSync(join(tmp, "Big.cfg"), "SPECIFICATION Spec\nINVARIANT Small\n");
      const { EVERYSTATE_BINARY: _binary, ...env } = checkerEnv();
      // No Pele and a recording npm: the run must not need Pele at all.
      const { STATECHART_PELE: _pele, ...noPele } = env;
      const stub = recordingNpm(tmp);
      const r = await runCaught([join(tmp, "Big.tla"), "--out", join(tmp, "out")], { ...noPele, PATH: `${stub.bin}:${env.PATH}` });
      expect(stub.calls()).toBe("");
      expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: "" });
      expect(readFileSync(join(tmp, "out", "report.md"), "utf8")).toMatch(/600/);
      expect(readdirSync(join(tmp, "out")).sort()).toEqual(["report.md", "tlc.out"]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 120_000);
});

// Requirement: the view's rules export gives a rule its sentence (rules[].says); a sentence that is not a string
// is a view error; a sentence for a rule the checker does not know adds no rule to the page.
describe("the view's rules export", () => {
  const s = { n: 3, extra: [], broken: [false, true, false, false, false, false], shape: "flat", partial: false, pairs: false, names: ["a", "b", "c", "d", "e", "f"], parents: [0, 0, 0, 0, 0, 0], steps: ["go", "back"], grouped: false, lasso: false, rulesSay: false, title: undefined, ungroup: false } as Scenario;
  test("a sentence that is not a string is a view error", () => {
    expect(() => checkView({ state: () => "a", rules: { Inv: 3 } }, inspect)).toThrow(/The view's rules give "Inv" 3\. Give each rule one sentence\./);
  });
  test("a sentence for an unknown rule adds no rule", () => {
    const { result } = build(s);
    const view = checkView({ state: (v: { x: number }) => String(v.x), rules: { Inv: "It holds.", Nope: "No such rule." } }, inspect);
    const data = pageData(compile(result, view).page!, { spec: "Gen.tla", config: "Gen.cfg", engine: "TLC" }).data;
    expect(data.rules.map((r) => [r.name, r.says])).toEqual([["Inv", "It holds."]]);
  });
});

// Requirement: the map is checked against the data. A start arrow inside a parent that Pele draws in another
// parent's box (here, the box of a state that is no parent) gives no page.
describe("a drawing whose mapping is wrong gives no page", () => {
  const s = { n: 3, extra: [], broken: [false, false, false, false, false, false], shape: "parents", names: ["a", "b", "c", "d", "e", "f"], parents: [0, 0, 0, 0, 0, 0], steps: ["go", "back"], grouped: false, lasso: false, rulesSay: false, title: undefined, ungroup: false } as Scenario;
  const { result, view } = build(s);
  const compiled = compile(result, view);
  const mmd = `${mermaidLines(compiled.page!.chart).join("\n")}\n`;
  const built = () => pageData(compiled.page!, { spec: "Gen.tla", config: "Gen.cfg", engine: "TLC" });
  type G = { graph: { nodes: { id: string }[]; edges: { id: string; start: string; end: string }[] } };
  const withGraph = (real: Pele, change: (g: G["graph"]) => void): Pele => ({
    parse: (x, o) => {
      const g = structuredClone(real.parse(x, o)) as unknown as G;
      change(g.graph);
      return g as unknown as ReturnType<Pele["parse"]>;
    },
    render: (x, o) => real.render(x, o),
  });
  test("the real drawing maps, with a start arrow inside a parent", async () => {
    expect(mmd).toMatch(/^ {4}\[\*\] --> s\d+/m);
    expect(contractErrors(withDrawings(mmd, built(), await lazyPele()))).toEqual([]);
  });
  test("a start arrow inside a parent drawn in the wrong box", async () => {
    const real = await lazyPele();
    const top = built().data.states.find((x) => x.parent === null && !x.composite)!.id;
    const wrong = withGraph(real, (g) => {
      const e = g.edges.find((x) => x.start.endsWith("_start") && x.start !== "root_start")!;
      e.start = top + "_start";
    });
    expect(() => withDrawings(mmd, built(), wrong)).toThrow(/Pele's edge .* goes s\d+_start to s\d+, chart\.mmd has \[\*\] in s\d+ to s\d+/);
  });
  test("two edges swapped", async () => {
    const real = await lazyPele();
    const swapped = withGraph(real, (g) => {
      const i = g.edges.findIndex((x, k) => k > 0 && (x.start !== g.edges[0].start || x.end !== g.edges[0].end));
      [g.edges[0], g.edges[i]] = [g.edges[i], g.edges[0]];
    });
    expect(() => withDrawings(mmd, built(), swapped)).toThrow(/Pele's edge/);
  });
  test("a node dropped", async () => {
    const real = await lazyPele();
    const dropped = withGraph(real, (g) => void g.nodes.splice(g.nodes.findIndex((n) => /^s\d+$/.test(n.id)), 1));
    expect(() => withDrawings(mmd, built(), dropped)).toThrow(/Pele did not draw the state/);
  });
});

// Owner decision 2026-12-07: loadPele reads only STATECHART_PELE; each refusal names the variable and the version.
describe("loading Pele", () => {
  const withEnv = async (value: string | undefined) => {
    const saved = process.env.STATECHART_PELE;
    try {
      if (value === undefined) delete process.env.STATECHART_PELE;
      else process.env.STATECHART_PELE = value;
      return await loadPele().then(() => undefined, (e: unknown) => e);
    } finally {
      if (saved === undefined) delete process.env.STATECHART_PELE;
      else process.env.STATECHART_PELE = saved;
    }
  };
  test("the Nix folder loads", async () => {
    expect(await withEnv(peleFolder())).toBeUndefined();
  });
  test("unset, a folder without dist/pele.js, or another version is an Error that names STATECHART_PELE and 1.9.0", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "statechart-loadpele-"));
    try {
      mkdirSync(join(tmp, "wrong", "dist"), { recursive: true });
      writeFileSync(join(tmp, "wrong", "package.json"), JSON.stringify({ name: "pele", version: "1.10.0" }));
      writeFileSync(join(tmp, "wrong", "dist", "pele.js"), "export const parse = 1;\n");
      for (const value of [undefined, "", join(tmp, "missing"), tmp, join(tmp, "wrong")]) {
        const error = await withEnv(value);
        expect(error, String(value)).toBeInstanceOf(Error);
        expect((error as Error).message, String(value)).toMatch(/STATECHART_PELE/);
        expect((error as Error).message, String(value)).toMatch(/1\.9\.0/);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// Requirement (owner, 2026-11-30): a group may not be named like one of the tool's state ids (s and digits),
// so that an ungrouped state under its own id in the overview never collides with a group.
describe("the view's groups", () => {
  test("a group named like a state id is a view error that names the group", () => {
    expect(() => checkView({ state: () => "a", group: () => "s3", colors: { s3: "blue", Open: "teal" } }, inspect)).toThrow(
      /The view's colors name the group "s3"/,
    );
    expect(() => checkView({ state: () => "a", group: () => "s3x", colors: { s3x: "blue", S3: "teal" } }, inspect)).not.toThrow();
  });
});

const BASE = { n: 3, extra: [], broken: [false, true, false, false, false, false], shape: "flat", partial: false, pairs: false, names: ["a", "b", "c", "d", "e", "f"], parents: [0, 0, 0, 0, 0, 0], steps: ["go", "back"], grouped: false, lasso: false, rulesSay: false, title: undefined, ungroup: false } as Scenario;

// Requirement (contract: "Follow references/render.md for the version and options"): a chart inside the budget of
// 500 states whose Mermaid text is longer than Pele's default parse limit of 50,000 characters still gets a page.
describe("a long chart inside the budget", () => {
  test("more than 50,000 characters of Mermaid text under 500 states gets both maps", async () => {
    const long = (c: string) => c.repeat(1500);
    const page = await pageOf({ ...BASE, n: 45, names: ["a", "b", "c", "d", "e", "f"].map(long) });
    expect(page).toBeDefined();
    expect(page!.mmd.length).toBeGreaterThan(50_000);
    expect(page!.data.states.length).toBeLessThan(500);
    expect(contractErrors(page!.data)).toEqual([]);
  }, 60_000);
});

// Requirement (contract: the command "keeps writing report.md, chart.mmd and tlc.out exactly as today"): a failure
// while writing chart.json or chart.html is a page failure: one warning, no page file left, and no throw, so the
// worker still publishes the checker's files.
describe("a page write that fails", () => {
  for (const blocked of ["chart.json", "chart.html"])
    test(`writing ${blocked} fails`, async () => {
      const { result, view } = build(BASE);
      const compiled = compile(result, view);
      const tmp = mkdtempSync(join(tmpdir(), "statechart-badwrite-"));
      try {
        for (const [name, parts] of compiled.files) writeFileSync(join(tmp, name), [...parts].join("") + "\n");
        const before = readdirSync(tmp).sort();
        // A folder in the way: the write of that file fails (EEXIST), as a full disk would.
        mkdirSync(join(tmp, blocked));
        const said = await writePage(tmp, compiled.page!, { spec: "Gen.tla", config: "Gen.cfg" }, lazyPele);
        expect(said).toMatch(/^No chart\.html or chart\.json: .*report\.md and chart\.mmd are written\.$/);
        rmSync(join(tmp, blocked), { recursive: true });
        expect(readdirSync(tmp).sort()).toEqual(before);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    });
});

// Requirement (A-5): counts.modelStates and the partial sentence give the count of the checked graph, as report.md
// does, never the count of a verdict search that stopped early; no sentence says a smaller number exceeds the budget.
describe("the model count", () => {
  const dataOf = (change: (r: CheckResult) => void, s = BASE) => {
    const { result, view } = build(s);
    change(result);
    return pageData(compile(result, view).page!, { spec: "Gen.tla", config: "Gen.cfg", engine: "TLC" }).data;
  };
  test("a full chart counts the checked graph, not a verdict search that stopped at 2", () => {
    const d = dataOf((r) => (r.states = { ...r.states, distinct: 2 }));
    expect(d.counts.modelStates).toBe(3);
    expect(d.partial).toBeNull();
  });
  test("a partial chart whose verdict search stopped at 3 never says 3 states exceed the budget", () => {
    const d = dataOf((r) => (r.states = { distinct: 3, initial: 1, complete: false, cut: false }), { ...BASE, partial: true });
    expect(d.partial).not.toBeNull();
    expect(d.partial).not.toMatch(/\b3 states/);
    expect(d.counts.modelStates).toBeGreaterThan(500);
  });
  test("a partial chart with a complete count gives that count", () => {
    const d = dataOf((r) => (r.states = { distinct: 777, initial: 1, complete: true, cut: false }), { ...BASE, partial: true });
    expect(d.counts.modelStates).toBe(777);
    expect(d.partial).toMatch(/777 states, more than/);
  });
  test("a drawing run that stopped early says so", () => {
    const d = dataOf((r) => (r.drawing = { status: 12 }));
    expect(d.partial).toMatch(/stopped the drawing run with exit 12/);
  });
});

// Requirement (contract v2, point 4): with the mark "breaks" every model state behind the chart state breaks each
// rule in breaks; with "mayBreak" some do. Here 0 -> 1 -> 2, with 1 breaking {A} and 2 breaking {A, B}, and the view
// merging 1 and 2: A is broken in both, B only in one.
describe("marks and breaks from the checker", () => {
  const A: Rule = { kind: "invariant", name: "A" };
  const B: Rule = { kind: "invariant", name: "B" };
  const dataFor = (breaks: Rule[][], state: (x: number) => string) => {
    const { result } = build(BASE);
    for (const [i, b] of breaks.entries()) result.graph.states.get(String(i))!.breaks = b;
    result.spec = { ...result.spec, invariants: ["A", "B"] };
    result.rules = [A, B].map((rule) => ({ rule, outcome: breaks.some((b) => b.includes(rule)) ? "broken" : "holds", messages: undefined }));
    const view = checkView({ state: (v: { x: number }) => state(v.x) }, inspect);
    return pageData(compile(result, view).page!, { spec: "Gen.tla", config: "Gen.cfg", engine: "TLC" }).data;
  };
  test("a leaf whose model states all break A, and one breaks B, has the mark breaks for A alone", () => {
    const d = dataFor([[], [A], [A, B]], (x) => (x ? "on" : "off"));
    const on = d.states.find((s) => s.label === "on")!;
    expect({ marks: on.marks.filter((m) => m === "breaks" || m === "mayBreak"), breaks: on.breaks }).toEqual({ marks: ["breaks"], breaks: ["A"] });
  });
  test("a leaf where only some model states break a rule has the mark mayBreak", () => {
    const d = dataFor([[], [], [B]], (x) => (x ? "on" : "off"));
    const on = d.states.find((s) => s.label === "on")!;
    expect({ marks: on.marks.filter((m) => m === "breaks" || m === "mayBreak"), breaks: on.breaks }).toEqual({ marks: ["mayBreak"], breaks: ["B"] });
  });
  test("a parent over the same model states agrees", () => {
    const d = dataFor([[], [A], [A, B]], (x) => (x ? (["P", "c" + x] as unknown as string) : "off"));
    const p = d.states.find((s) => s.composite)!;
    expect({ marks: p.marks, breaks: p.breaks }).toEqual({ marks: ["breaks"], breaks: ["A"] });
  });
});

// Requirement (A-7, owner decision of 2026-11-30): a path step names every page step its move takes, one for each
// region that changes, in the order of the regions (steps); step stays the first of them, or null. Here both regions
// change on the move 0 -> 1, and the move 1 -> 2 stays inside both labels.
/** The whole data with both drawings, for a result and a view. */
async function fullData(result: CheckResult, view: ReturnType<typeof checkView>) {
  const page = compile(result, view).page!;
  const built = pageData(page, { spec: "Gen.tla", config: "Gen.cfg", engine: "TLC" });
  return withDrawings(`${mermaidLines(page.chart).join("\n")}\n`, built, await lazyPele());
}
describe("a move that changes two regions", () => {
  test("names the step of each region, and none for a move that stays", async () => {
    const { result } = build({ ...BASE, broken: [false, false, true, false, false, false] });
    const view = checkView({ state: (v: { x: number }) => ({ One: v.x ? "a1" : "a0", Two: v.x ? "b1" : "b0" }) }, inspect);
    const d = await fullData(result, view);
    const path = d.paths.find((p) => p.rule === "Inv")!;
    const id = (region: string, from: string, to: string) =>
      d.steps.find((t) => [t.from, t.to].join() === [from, to].map((l) => d.states.find((s) => s.region === region && s.label === l)!.id).join())!.id;
    expect(path.steps.map((s) => s.steps)).toEqual([[], [id("One", "a0", "a1"), id("Two", "b0", "b1")], []]);
    expect(path.steps.map((s) => s.step)).toEqual([null, id("One", "a0", "a1"), null]);
    expect(contractErrors(d)).toEqual([]);
  });
});

// Requirement (A-10, owner decision of 2026-11-30): two rules with one name (an INVARIANT and a PROPERTY) each have
// their own path, told apart by ruleKind.
describe("two rules with one name", () => {
  test("each has a path with its own kind", async () => {
    const { result } = build({ ...BASE, lasso: true });
    result.properties = result.properties.map((p) => ({ ...p, rule: { kind: "property", name: "Inv" } }));
    const view = checkView({ state: (v: { x: number }) => String(v.x) }, inspect);
    const d = await fullData(result, view);
    expect(d.paths.map((p) => [p.rule, p.ruleKind, p.kind])).toEqual([
      ["Inv", "invariant", "to a break"],
      ["Inv", "property", "repeats forever"],
    ]);
    expect(contractErrors(d)).toEqual([]);
  });
});

// Requirement (A-8, contract v3 point 8: "Both mappings are exact and checked"): the map is checked against the
// role-bearing elements the page addresses (a node or cluster group per state, an edge group per arrow), each exactly
// once, in both directions, for both maps and the overview. A drawing that fails gives no page.
describe("a drawing whose role-bearing elements do not match gives no page", () => {
  const svgChange = (real: Pele, change: (svg: string) => string): Pele => ({ parse: (x, o) => real.parse(x, o), render: (x, o) => ({ svg: change(real.render(x, o).svg) }) });
  const inputs = (s: Scenario) => {
    const { result, view } = build(s);
    const page = compile(result, view).page!;
    return { mmd: `${mermaidLines(page.chart).join("\n")}\n`, built: pageData(page, { spec: "Gen.tla", config: "Gen.cfg", engine: "TLC" }) };
  };
  const extra = (tag: string) => (svg: string) => svg.replace(/<\/svg>$/, tag + "</svg>");
  for (const [what, change] of [
    ["the edge groups lost their role class (labels kept)", (svg: string) => svg.replaceAll('class="pele-edge pele-transition"', 'class="pele-transition"')],
    ["a state's group drawn twice", extra('<g class="pele-node pele-state" data-id="s1"></g>')],
    ["an extra state the data does not have", extra('<g class="pele-node pele-state" data-id="s99"></g>')],
    ["an edge group drawn twice", extra('<g class="pele-edge pele-transition" data-id="edge1"></g>')],
    ["an extra edge", extra('<g class="pele-edge pele-transition" data-id="edge99"></g>')],
  ] as const)
    test(what, async () => {
      const { mmd, built } = inputs({ ...BASE, shape: "parents" });
      expect(contractErrors(withDrawings(mmd, built, await lazyPele()))).toEqual([]);
      expect(() => withDrawings(mmd, built, svgChange(pele, change))).toThrow(/The chart page cannot be built/);
    });
  test("an overview box that lost its role class", async () => {
    const { mmd, built } = inputs({ ...BASE, n: 4, grouped: true });
    expect(built.data.groups.length).toBeGreaterThan(1);
    const real = await lazyPele();
    // Only the overview's drawing (the one with boxes g0, g1) changes.
    const bad = svgChange(real, (svg) => (svg.includes('data-id="g0"') ? svg.replaceAll('class="pele-node pele-state', 'class="pele-state') : svg));
    expect(() => withDrawings(mmd, built, bad)).toThrow(/The chart page cannot be built/);
  });
});
