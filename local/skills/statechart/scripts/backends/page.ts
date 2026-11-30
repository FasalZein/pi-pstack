// The live chart page: the data of statechart/page@1 (chart.json) and the page made from
// assets/chart.html with that data (chart.html). An agent reads chart.json; a person opens chart.html.
import fs from "node:fs";
import path from "node:path";
import { drawnEdges, esc } from "./mermaid.ts";
import {
  append,
  type Bug,
  type Chart,
  type ChartState,
  type ChartStep,
  type CheckedView,
  type CheckResult,
  type Labels,
  must,
  show,
  tupleKey,
  unkey,
  type Walk,
} from "../ir.ts";
import { CHART_STATES } from "../ir.ts";

export const SCHEMA = "statechart/page@1";
export type Mark = "breaks" | "mayBreak" | "bugPath" | "repeats";
export type PageState = {
  id: string;
  label: string;
  /** A parent state: a cluster in the drawing that holds other states. */
  composite: boolean;
  parent: string | null;
  region: string | null;
  group: string | null;
  start: boolean;
  marks: Mark[];
  /** The rules that at least one model state behind this state breaks, as the checker found them. */
  breaks: string[];
  modelStates: number;
  /** One model state behind it, the first in the checker's order: variable name to value as TLC prints it. */
  example: { [variable: string]: string };
};
export type PageStep = { id: string; from: string; to: string; label: string; action: string };
/**
 * states: one id for each region, in the order of the regions (one id in a chart with no regions).
 * steps: every page step the move takes, one for each region that changes, in the order of the regions ([] on the
 * start and on a move that stays inside every label). step: the first of steps, or null.
 */
export type PathStep = { label: string | null; states: string[]; step: string | null; steps: string[] };
export type PagePath = {
  rule: string;
  /** The kind of the rule: two rules with one name (an invariant and a property) have two paths. */
  ruleKind: "invariant" | "deadlock" | "property";
  kind: "to a break" | "repeats forever";
  steps: PathStep[];
  loopsTo: number | null;
};
export type PageEdge = { id: string; from: string; to: string; steps: string[] };
export type PageMap = { svg: string; nodes: { [dataId: string]: string }; edges: PageEdge[] };
export type Overview = PageMap & { ungrouped: string[] };
export type PageData = {
  schema: typeof SCHEMA;
  title: string;
  spec: string;
  config: string;
  engine: string;
  counts: { modelStates: number; chartStates: number };
  partial: string | null;
  rules: {
    name: string;
    kind: "invariant" | "deadlock" | "property";
    outcome: "holds" | "broken" | "not checked";
    says: string | null;
  }[];
  groups: { name: string; color: string }[];
  states: PageState[];
  steps: PageStep[];
  paths: PagePath[];
  maps: { tall: PageMap; wide: PageMap };
  overview: Overview | null;
};
/** What compile() knows about a drawn chart; the worker adds the file names, TLC's first line and the drawing. */
export type PageParts = { result: CheckResult; chart: Chart; labels: Labels; walked: Walk; found: Bug[]; view: CheckedView };
export type Files = { spec: string; config: string; engine: string };
/** The part of Pele that the page uses: https://pele.run/api */
export type Pele = {
  parse(text: string, options?: { limit?: number; maxEdges?: number }): { graph: { nodes: { id: string }[]; edges: { id: string; start: string; end: string }[] } };
  render(text: string, options: object): { svg: string };
};
export const PELE_OPTIONS = { limit: 1_000_000, outputLimit: 8_000_000, maxEdges: 10_000 };
/** The options of parse: the limits of PELE_OPTIONS that parse takes (references/render.md). */
const PARSE_OPTIONS = { limit: PELE_OPTIONS.limit, maxEdges: PELE_OPTIONS.maxEdges };

const fail = (what: string): never => {
  throw new Error(`The chart page cannot be built: ${what}`);
};
const within = (parent: string[], p: string[]) =>
  p.length >= parent.length && parent.every((x, i) => p[i] === x);

// Each drawn step carries the ids of the page steps that it stands for (src).
type Traced = ChartStep & { src: string[] };
type TracedEdge = { from: string[]; start: boolean; to: string[]; label: string | undefined; src: string[] };
const union = (lists: string[][]) => [...new Set(lists.flat())];

/** liftToParents and the merge of lift(), as in passes/lift.ts, keeping the page steps behind each arrow. */
function liftTraced(states: ChartState[], steps: Traced[]): Traced[] {
  const depths = new Map<string, number>();
  const leaves = new Map<string, number>();
  for (const s of states)
    for (let i = 1; i < s.path.length; i++) {
      const prefix = tupleKey(s.path.slice(0, i));
      depths.set(prefix, i);
      leaves.set(prefix, (leaves.get(prefix) ?? 0) + 1);
    }
  let kept = steps;
  if (depths.size) {
    const leaving = new Map<string, Traced[]>();
    for (const s of steps) {
      let same = 0;
      while (same < s.from.length && s.from[same] === s.to[same]) same++;
      for (let i = 1; i < s.from.length; i++) {
        if (i <= same && i < s.to.length) continue;
        const prefix = tupleKey(s.from.slice(0, i));
        if (depths.has(prefix)) append(leaving, prefix, s);
      }
    }
    const removed = new Set<Traced>();
    const lifted: Traced[] = [];
    for (const [prefix] of [...depths].sort((a, b) => a[1] - b[1])) {
      const groups = new Map<string, Traced[]>();
      for (const s of leaving.get(prefix) ?? [])
        if (!removed.has(s)) append(groups, tupleKey([s.label, s.when, s.to]), s);
      const under = must(leaves, prefix);
      for (const group of groups.values()) {
        if (under < 2 || group.length < under) continue;
        for (const s of group) removed.add(s);
        lifted.push({ ...group[0], from: unkey(prefix), src: union(group.map((s) => s.src)) });
      }
    }
    kept = [...steps.filter((s) => !removed.has(s)), ...lifted];
  }
  const merged = new Map<string, Traced>();
  for (const s of kept) {
    const k = tupleKey([s.from, s.to, s.when ?? null]);
    const prior = merged.get(k);
    if (prior) {
      prior.label += ` or ${s.label}`;
      prior.src = union([prior.src, s.src]);
    } else merged.set(k, { ...s });
  }
  return [...merged.values()];
}

/** drawnEdges of backends/mermaid.ts, keeping the page steps behind each edge. */
function edgesTraced(states: ChartState[], steps: Traced[]): TracedEdge[] {
  let out: TracedEdge[] = [];
  for (const s of states) if (s.start) out.push({ from: [], start: true, to: s.path, label: undefined, src: [] });
  for (const s of steps)
    out.push({ from: s.from, start: false, to: s.to, label: s.label + (s.when ? ` [${s.when}]` : ""), src: s.src });
  const parents = new Map<string, string[]>();
  for (const s of states)
    for (let i = 1; i < s.path.length; i++) {
      const prefix = s.path.slice(0, i);
      parents.set(tupleKey(prefix), prefix);
    }
  const wayIn = (e: TracedEdge) => tupleKey([e.start, e.from]);
  for (const parent of [...parents.values()].sort((a, b) => a.length - b.length)) {
    const into = out.filter((e) => e.to.length > parent.length && within(parent, e.to) && !within(parent, e.from));
    if (!into.length || into.some((e) => wayIn(e) !== wayIn(into[0]))) continue;
    const one = into.length === 1;
    const at = out.indexOf(into[0]);
    out = out.filter((e) => !into.includes(e));
    out.splice(
      at,
      0,
      { ...into[0], to: parent, label: one ? into[0].label : undefined, src: union(into.map((e) => e.src)) },
      ...into.map((e) => ({ from: parent, start: true, to: e.to, label: one ? undefined : e.label, src: e.src })),
    );
  }
  return out;
}

const same = (what: string, a: unknown, b: unknown) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) fail(`${what} differ: ${JSON.stringify(a)} and ${JSON.stringify(b)}`);
};

type Marked = { marks: Mark[]; breaks: string[] };
/**
 * The bug mark of a chart state, from the model states behind it as the checker found them (contract v2, point 4):
 * "breaks" with the rules that every one of them breaks, when there is such a rule; otherwise "mayBreak" with the
 * rules that some of them break.
 */
function bugMarks(members: number[], walked: Walk): Marked {
  const count = new Map<string, number>();
  for (const i of members)
    for (const name of new Set(walked.states[i].breaks.map((r) => r.name))) count.set(name, (count.get(name) ?? 0) + 1);
  const some = [...count.keys()].sort();
  const every = some.filter((n) => count.get(n) === members.length);
  if (every.length) return { marks: ["breaks"], breaks: every };
  return { marks: some.length ? ["mayBreak"] : [], breaks: some };
}

const exampleOf = (members: number[], walked: Walk) => {
  if (!members.length) fail("a state stands for no model state");
  const example: { [variable: string]: string } = {};
  // The first model state in the checker's order.
  for (const [k, v] of Object.entries(walked.states[Math.min(...members)].vars)) example[k] = show(v);
  return example;
};

/** The data of the page, without the drawings. Throws when it cannot account for an arrow of the chart. */
export function pageData({ result, chart, labels, walked, found, view }: PageParts, files: Files) {
  const { from, to } = walked;
  const R = chart.regions.length;
  const loop = (j: number) => R === 1 && labels.pathSteps[j] === 1;
  // Ids: the ids of chart.mmd, assigned in the order of backends/mermaid.ts. Parents come before their children.
  let next = 0;
  const idAt: Map<string, string>[] = [];
  const states: PageState[] = [];
  const stateAt = chart.regions.map(() => new Map<number, string>());
  for (const [r, region] of chart.regions.entries()) {
    const ids = new Map<string, string>();
    const id = (p: string[]) => {
      const k = tupleKey(p);
      let s = ids.get(k);
      if (s === undefined) ids.set(k, (s = `s${next++}`));
      return s;
    };
    const regionName = R > 1 ? region.name : null;
    const tree = (prefix: string[], parent: string | null, below: ChartState[]) => {
      const heads = new Map<string, ChartState[]>();
      for (const s of below) append(heads, s.path[prefix.length], s);
      for (const [head, under] of heads) {
        const p = [...prefix, head];
        const inner = under.filter((s) => s.path.length > p.length);
        const leaf = under.find((s) => s.path.length === p.length);
        if (inner.length) {
          const members = inner.flatMap((s) => s.members);
          const groups = new Set(inner.map((s) => s.group));
          const entry: PageState = {
            id: id(p),
            label: head,
            composite: true,
            parent,
            region: regionName,
            group: groups.size === 1 && inner[0].group !== undefined ? String(inner[0].group) : null,
            start: inner.some((s) => s.start),
            ...bugMarks(members, walked),
            modelStates: members.length,
            example: exampleOf(members, walked),
          };
          states.push(entry);
          tree(p, entry.id, inner);
        } else if (leaf) {
          const sid = id(leaf.path);
          for (const i of leaf.members) stateAt[r].set(i, sid);
          const { marks, breaks } = bugMarks(leaf.members, walked);
          if (leaf.lead) marks.push("bugPath");
          if (leaf.repeats) marks.push("repeats");
          states.push({
            id: sid,
            label: head,
            composite: false,
            parent,
            region: regionName,
            group: leaf.group === undefined ? null : String(leaf.group),
            start: leaf.start,
            marks,
            breaks,
            modelStates: leaf.members.length,
            example: exampleOf(leaf.members, walked),
          });
        }
      }
    };
    tree([], null, region.states);
    idAt.push(ids);
  }
  // Steps: one for each arrow of the chart before lift() and each TLC action behind it.
  const steps: PageStep[] = [];
  const stepIds = new Map<string, string>();
  const stepOf: Map<number, string>[] = chart.regions.map(() => new Map());
  const traced: Traced[][] = [];
  for (const [r, region] of chart.regions.entries()) {
    const arrows = new Map<string, { step: Traced; when: string | undefined }>();
    const pre: Traced[] = [];
    for (const a of region.arrows) {
      const when = a.label.endsWith("]") ? undefined : a.when;
      const step: Traced = { from: unkey(a.from), to: unkey(a.to), label: a.label, when, src: [] };
      arrows.set(tupleKey([a.from, a.to, a.label]), { step, when });
      pre.push(step);
    }
    const key = labels.keys[r];
    for (const j of labels.sorted) {
      if (key[from[j]] === key[to[j]] && !loop(j)) continue;
      const text = labels.drawnLabels[j];
      const arrow = arrows.get(tupleKey([key[from[j]], key[to[j]], text])) ?? fail(`no arrow for the step ${text}`);
      const label = text + (arrow.when ? ` [${arrow.when}]` : "");
      const f = must(stateAt[r], from[j]);
      const t = must(stateAt[r], to[j]);
      const action = result.graph.steps[j].action;
      const k = tupleKey([f, t, label, action]);
      let id = stepIds.get(k);
      if (id === undefined) {
        stepIds.set(k, (id = `t${steps.length}`));
        steps.push({ id, from: f, to: t, label, action });
        arrow.step.src.push(id);
      }
      stepOf[r].set(j, id);
    }
    const lifted = liftTraced(region.states, pre);
    same("the arrows of the chart and of the page", region.steps, lifted.map(({ src: _, ...s }) => s));
    traced.push(lifted);
  }
  // Paths: TLC's shortest path to each rule that breaks, in the order of the report. Each step names the
  // state it is in for every region, so a path is a walk in steps in a regions chart too.
  const statesOf = (i: number) => stateAt.map((at) => must(at, i));
  const paths: PagePath[] = [];
  for (const b of found) {
    const out: PathStep[] = [{ label: null, states: statesOf(must(walked.index, b.start)), step: null, steps: [] }];
    for (const p of b.path) {
      const j = must(labels.pathStepIndex, p.step);
      const taken: string[] = [];
      for (let r = 0; r < R; r++) {
        const t = stepOf[r].get(j);
        if (t !== undefined) taken.push(t);
      }
      out.push({ label: labels.drawnLabels[j], states: statesOf(must(walked.index, p.state)), step: taken[0] ?? null, steps: taken });
    }
    paths.push({
      rule: b.rule.name,
      ruleKind: b.rule.kind,
      kind: b.loop === undefined ? "to a break" : "repeats forever",
      steps: out,
      loopsTo: b.loop ?? null,
    });
  }
  const says = view.rules ?? {};
  // The count of the checked graph, as report.md gives it. Over the budget, TLC's count when it counted every state;
  // when it stopped before that, the count is unknown and modelStates is the least it can be: the budget plus one.
  const st = result.states;
  const counted = st.complete && !st.cut && st.distinct > CHART_STATES;
  let drawnModel = 0;
  for (const s of result.graph.states.values()) if (!s.past && !s.excluded) drawnModel++;
  const modelStates = result.paths === undefined ? drawnModel : counted ? st.distinct : CHART_STATES + 1;
  const partial =
    result.paths !== undefined
      ? `TLC reached ${counted ? `${st.distinct} states, more than` : "more states than"} the chart's budget of ${CHART_STATES}, so the chart shows only the paths to the rules that break.`
      : result.drawing
        ? `TLC stopped the drawing run with exit ${result.drawing.status}, so the chart shows only the states that it reached before it stopped.`
        : null;
  const data: Omit<PageData, "maps" | "overview"> = {
    schema: SCHEMA,
    title: chart.title ?? result.spec.module,
    spec: files.spec,
    config: files.config,
    engine: files.engine,
    counts: { modelStates, chartStates: states.filter((s) => !s.composite).length },
    partial,
    rules: [...result.rules, ...result.properties].map(({ rule, outcome }) => ({
      name: rule.name,
      kind: rule.kind,
      outcome,
      says: Object.hasOwn(says, rule.name) ? says[rule.name] : null,
    })),
    groups: Object.entries(chart.colors).map(([name, color]) => ({ name, color })),
    states,
    steps,
    paths,
  };
  // The edges of chart.mmd, in its order, with the page steps behind each; a start edge (from null) also names the
  // parent it is drawn in (null at the top).
  const edges: { from: string | null; in: string | null; to: string; src: string[] }[] = [];
  for (const [r, region] of chart.regions.entries()) {
    const drawn = edgesTraced(region.states, traced[r]);
    same("the edges of chart.mmd and of the page", drawnEdges({ ...region, steps: traced[r] }), drawn.map(({ src: _, ...e }) => e));
    const idOf = (p: string[]) => idAt[r].get(tupleKey(p)) ?? fail(`no id for ${p.join(" / ")}`);
    const emitted = new Set<TracedEdge>();
    const emit = (e: TracedEdge) => {
      emitted.add(e);
      edges.push({ from: e.start ? null : idOf(e.from), in: e.start && e.from.length ? idOf(e.from) : null, to: idOf(e.to), src: e.src });
    };
    // Nested start edges come out inside their parent, after its children, as tree() writes them.
    const nested = (prefix: string[], below: ChartState[]) => {
      const heads = new Map<string, ChartState[]>();
      for (const s of below) append(heads, s.path[prefix.length], s);
      for (const [head, under] of heads) {
        const p = [...prefix, head];
        const inner = under.filter((s) => s.path.length > p.length);
        if (!inner.length) continue;
        nested(p, inner);
        for (const e of drawn) if (e.start && tupleKey(e.from) === tupleKey(p)) emit(e);
      }
    };
    nested([], region.states);
    for (const e of drawn) if (!e.start || !e.from.length) emit(e);
    if (emitted.size !== drawn.length) fail("an edge of the chart has no place in chart.mmd");
  }
  return { data, edges };
}

/** The edges of chart.mmd as Mermaid writes them: [from id or null for [*], to id]. */
export const mmdEdges = (mmd: string) =>
  [...mmd.matchAll(/^\s*(\[\*\]|s\d+) --> (s\d+)/gm)].map((m) => [m[1] === "[*]" ? null : m[1], m[2]] as const);

const LEGEND = /^ {2}state "Legend" as legend \{\n(?: {4}.*\n)* {2}\}\n|^ {2}class lg\d+ .*\n/gm;
// After the title's front matter, when the chart has a title.
const DIRECTION = /^(stateDiagram-v2\n)(?: {2}direction LR\n)?/m;
/** The two texts that Pele draws: chart.mmd without its legend (the page draws its own), top to bottom and left to right. */
export function drawings(mmd: string) {
  const plain = mmd.replace(LEGEND, "");
  if (!DIRECTION.test(plain)) fail("chart.mmd does not start with stateDiagram-v2");
  return { tall: plain.replace(DIRECTION, "$1"), wide: plain.replace(DIRECTION, "$1  direction LR\n") };
}

type Graph = ReturnType<Pele["parse"]>["graph"];
/** The groups of a drawing that the page addresses, by data-id: node or cluster groups, and edge groups. */
function roles(svg: string) {
  const nodes = new Map<string, number>();
  const edges = new Map<string, number>();
  for (const [tag] of svg.matchAll(/<g\b[^>]*>/g)) {
    const id = /\sdata-id="([^"]*)"/.exec(tag)?.[1];
    if (id === undefined) continue;
    const cls = (/\sclass="([^"]*)"/.exec(tag)?.[1] ?? "").split(/\s+/);
    if (cls.includes("pele-node") || cls.includes("pele-cluster")) nodes.set(id, (nodes.get(id) ?? 0) + 1);
    if (cls.includes("pele-edge")) edges.set(id, (edges.get(id) ?? 0) + 1);
  }
  return { nodes, edges };
}
/**
 * Both directions: each mapped node and each of Pele's edges is exactly one group of its role in the SVG, and each
 * such group is a mapped node, one of Pele's edges, or a node of Pele's own (a start node, a region box) that is
 * named like no state.
 */
function checkRoles(what: string, svg: string, graph: Graph, mapped: Iterable<string>) {
  const { nodes, edges } = roles(svg);
  const want = new Set(mapped);
  for (const id of want) if (nodes.get(id) !== 1) fail(`Pele did not draw ${id} once as a node of the ${what}: ${nodes.get(id) ?? 0} node groups`);
  const graphNodes = new Set(graph.nodes.map((n) => n.id));
  for (const [id, n] of nodes)
    if (!want.has(id) && (n !== 1 || !graphNodes.has(id) || /^s\d+$/.test(id))) fail(`Pele drew a node ${id} in the ${what} that the data does not have`);
  const graphEdges = new Set(graph.edges.map((e) => e.id));
  for (const id of graphEdges) if (edges.get(id) !== 1) fail(`Pele did not draw the edge ${id} once in the ${what}: ${edges.get(id) ?? 0} edge groups`);
  for (const id of edges.keys()) if (!graphEdges.has(id)) fail(`Pele drew an edge ${id} in the ${what} that its graph does not have`);
}

/** The map from Pele's drawing of one text to the data, checked against the data-ids of the SVG. A mismatch throws. */
export function pageMap(text: string, built: ReturnType<typeof pageData>, pele: Pele): PageMap {
  const { data, edges } = built;
  same("the edges of chart.mmd and of the page", mmdEdges(text), edges.map((e) => [e.from, e.to]));
  const { graph } = pele.parse(text, PARSE_OPTIONS);
  const svg = pele.render(text, PELE_OPTIONS).svg;
  checkRoles("drawing", svg, graph, data.states.map((s) => s.id));
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  const nodes: { [dataId: string]: string } = {};
  for (const s of data.states) {
    if (!nodeIds.has(s.id)) fail(`Pele did not draw the state ${JSON.stringify(s.label)} as ${s.id}`);
    nodes[s.id] = s.id;
  }
  if (graph.edges.length !== edges.length) fail(`Pele drew ${graph.edges.length} edges, chart.mmd has ${edges.length}`);
  const out: PageEdge[] = [];
  const covered = new Set<string>();
  for (const [i, e] of graph.edges.entries()) {
    const want = edges[i];
    // A start arrow begins at Pele's start node of the box it is in: <parent>_start inside a parent; at the top
    // (root_start, or r<i>_start for a region), a start node of no state.
    const parent = want.in;
    const topStart = (start: string) => start.endsWith("_start") && !data.states.some((s) => start === `${s.id}_start`);
    const startOk = want.from !== null ? e.start === want.from : parent === null ? topStart(e.start) : e.start === `${parent}_start`;
    if (!startOk || e.end !== want.to)
      fail(`Pele's edge ${e.id} goes ${e.start} to ${e.end}, chart.mmd has ${want.from ?? (parent ? `[*] in ${parent}` : "[*]")} to ${want.to}`);
    if (want.from === null && !want.src.length) continue;
    // A start edge inside a parent leaves the parent's cluster.
    const from = want.from ?? parent;
    if (from === null) fail(`the start arrow to ${want.to} carries steps but is in no parent`);
    for (const t of want.src) covered.add(t);
    out.push({ id: e.id, from, to: want.to, steps: want.src });
  }
  for (const t of data.steps) if (!covered.has(t.id)) fail(`no edge of the drawing shows the step ${t.id} (${t.label})`);
  return { svg, nodes, edges: out };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * The folded overview as Mermaid: one box per group (gN) with its count of chart states, each state with
 * no group as itself (its own id), and one arrow per ordered pair of boxes that some step crosses, with
 * its count of steps. Undefined when the chart has fewer than two groups.
 */
export function overviewText(data: Omit<PageData, "maps" | "overview">) {
  const leaves = data.states.filter((s) => !s.composite);
  const used = data.groups.filter((g) => leaves.some((s) => s.group === g.name));
  if (used.length < 2) return undefined;
  const boxOf = new Map(used.map((g, i) => [g.name, `g${i}`]));
  const nodeOf = new Map(leaves.map((s) => [s.id, s.group === null ? s.id : must(boxOf, s.group)]));
  const nameOf = new Map<string, string>();
  const lines = ["stateDiagram-v2"];
  const classes: string[] = [];
  const strongest = (members: PageState[]) =>
    members.some((s) => s.marks.includes("breaks")) ? "breaks" : members.some((s) => s.marks.includes("mayBreak")) ? "mayBreak" : undefined;
  for (const g of used) {
    const box = must(boxOf, g.name);
    const members = leaves.filter((s) => s.group === g.name);
    nameOf.set(box, g.name);
    lines.push(`  ${box}: ${esc(`${g.name} (${plural(members.length, "state")})`)}`);
    classes.push(`  class ${box} ${g.color}`);
    const mark = strongest(members);
    if (mark) classes.push(`  class ${box} ${mark}`);
  }
  const ungrouped = leaves.filter((s) => s.group === null);
  for (const s of ungrouped) {
    nameOf.set(s.id, s.id);
    lines.push(`  ${s.id}: ${esc(s.label)}`);
    for (const m of s.marks) classes.push(`  class ${s.id} ${m}`);
  }
  const crossings = new Map<string, { from: string; to: string; steps: string[] }>();
  for (const t of data.steps) {
    const a = must(nodeOf, t.from);
    const b = must(nodeOf, t.to);
    if (a === b) continue;
    const k = tupleKey([a, b]);
    let c = crossings.get(k);
    if (!c) crossings.set(k, (c = { from: a, to: b, steps: [] }));
    c.steps.push(t.id);
  }
  for (const c of crossings.values()) lines.push(`  ${c.from} --> ${c.to}: ${plural(c.steps.length, "step")}`);
  return { text: [...lines, ...classes].join("\n"), crossings: [...crossings.values()], nameOf, ungrouped: ungrouped.map((s) => s.id) };
}

/** The overview drawn by Pele, mapped exactly: box data-ids to group names, a state with no group to its id. */
export function overviewMap(data: Omit<PageData, "maps" | "overview">, pele: Pele): Overview | null {
  const o = overviewText(data);
  if (!o) return null;
  const { graph } = pele.parse(o.text, PARSE_OPTIONS);
  const svg = pele.render(o.text, PELE_OPTIONS).svg;
  checkRoles("overview", svg, graph, o.nameOf.keys());
  const nodes: { [dataId: string]: string } = {};
  for (const [id, name] of o.nameOf) {
    if (!graph.nodes.some((n) => n.id === id)) fail(`Pele did not draw the overview box ${id}`);
    nodes[id] = name;
  }
  if (graph.edges.length !== o.crossings.length) fail(`Pele drew ${graph.edges.length} overview arrows, the overview has ${o.crossings.length}`);
  const edges = graph.edges.map((e, i) => {
    const c = o.crossings[i];
    if (e.start !== c.from || e.end !== c.to) fail(`Pele's overview arrow ${e.id} goes ${e.start} to ${e.end}, the overview has ${c.from} to ${c.to}`);
    return { id: e.id, from: must(o.nameOf, c.from), to: must(o.nameOf, c.to), steps: c.steps };
  });
  return { svg, nodes, edges, ungrouped: o.ungrouped };
}

const SLOT = '<script id="chart-data" type="application/json"></script>';
/** The page: the template with the data in its one empty chart-data element; `<` is written as \\u003c. */
export function fillTemplate(template: string, data: PageData) {
  const parts = template.split(SLOT);
  if (parts.length !== 2) fail(`the template must hold ${SLOT} once, it holds it ${parts.length - 1} times`);
  const json = JSON.stringify(data).replaceAll("<", "\\u003c");
  // Plain concatenation: as a String.replace replacement, $& or $` in the data would be patterns.
  return parts[0] + SLOT.slice(0, -"</script>".length) + json + "</script>" + parts[1];
}

export const TEMPLATE = path.join(import.meta.dirname, "..", "..", "assets", "chart.html");

/** The data with both drawings and the overview. Throws when a drawing does not map onto the data. */
export function withDrawings(mmd: string, built: ReturnType<typeof pageData>, pele: Pele): PageData {
  const { tall, wide } = drawings(mmd);
  return {
    ...built.data,
    maps: { tall: pageMap(tall, built, pele), wide: pageMap(wide, built, pele) },
    overview: overviewMap(built.data, pele),
  };
}

/** The data and the page for the chart.mmd and tlc.out that compile() wrote into dir. Throws when it cannot build them. */
export function buildPage(dir: string, parts: PageParts, names: { spec: string; config: string }, pele: Pele) {
  const tlc = fs.readFileSync(path.join(dir, "tlc.out"), "utf8");
  const engine = tlc.slice(0, tlc.indexOf("\n") < 0 ? tlc.length : tlc.indexOf("\n")).replace(/\r$/, "");
  const mmd = fs.readFileSync(path.join(dir, "chart.mmd"), "utf8");
  const data = withDrawings(mmd, pageData(parts, { ...names, engine }), pele);
  return { data, html: fillTemplate(fs.readFileSync(TEMPLATE, "utf8"), data) };
}

const firstLine = (error: unknown) => (error instanceof Error ? error.message : String(error)).split("\n")[0];

/**
 * Writes chart.json and chart.html into dir, or neither. The page never costs the report: when Pele
 * cannot be installed or the page cannot be built, it prints one line with the cause and what to do,
 * and returns that line.
 */
export async function writePage(
  dir: string,
  parts: PageParts,
  names: { spec: string; config: string },
  load: () => Promise<Pele>,
): Promise<string | undefined> {
  let pele: Pele;
  try {
    pele = await load();
  } catch (error) {
    const line = `No chart.html or chart.json: ${firstLine(error)}. Connect to the network and run the command again; report.md and chart.mmd are written.`;
    console.error(line);
    return line;
  }
  // Writing is part of the page: a failed write removes the page files that this attempt created.
  const created: string[] = [];
  try {
    const page = buildPage(dir, parts, names, pele);
    for (const [name, text] of [["chart.json", `${JSON.stringify(page.data, null, 2)}\n`], ["chart.html", page.html]]) {
      const file = path.join(dir, name);
      fs.writeFileSync(file, text, { flag: "wx" });
      created.push(file);
    }
  } catch (error) {
    for (const file of created) fs.rmSync(file, { force: true });
    const line = `No chart.html or chart.json: ${firstLine(error)}. Show the user chart.mmd instead; report.md and chart.mmd are written.`;
    console.error(line);
    return line;
  }
  return undefined;
}
