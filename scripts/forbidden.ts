// Denylist for shipped skills: Cursor primitives and model references.
// A shipped skill never picks a model; the running agent's roster entry owns it (spec #1, decision 4).

export type Rule = "subagent_type" | "readonly" | "mdc" | "cursor-home" | "cursor-dir" | "model-slug" | "model-ref";

export type Hit = { rule: Rule; line: number; match: string };

const MODEL_FAMILY = "claude|gpt|grok|gemini|composer|opus|sonnet|haiku|fable";
const PROVIDER = "anthropic|openai|google|xai|grok-cli|cpa|openrouter|azure|bedrock|vertex|mistral|deepseek|groq";

const LINE_RULES: [Rule, RegExp][] = [
  ["subagent_type", /\bsubagent_type\b/g],
  // Cursor's Ask-mode flag and prose about it ("readonly judge", "Readonly strips MCPs").
  // Exempt: TypeScript modifiers `readonly name:` and `readonly T[]` (typescript-best-practices).
  ["readonly", /\breadonly\b(?!\s+[\w$]+\??\s*:)(?!\s+[\w$]*\s*\[)/gi],
  ["mdc", /\.mdc\b/g],
  ["cursor-home", /~\/\.cursor\b/g],
  // Workspace `.cursor/` paths such as `.cursor/skills/`; `~/.cursor` is reported by cursor-home.
  ["cursor-dir", /(?<![~\w/])\.cursor\//g],
  ["model-slug", new RegExp(`\\b(?:${MODEL_FAMILY})-[0-9a-z][\\w.]*(?:-[\\w.]+)*`, "gi")],
  ["model-ref", new RegExp(`\\b(?:${PROVIDER})/[\\w.:-]+`, "gi")],
];

// Frontmatter keys that pin a model inside a skill.
const FRONTMATTER_MODEL_KEY = /^(?:model|allowed-models|thinking)\s*:.*$/;

export function findForbidden(text: string): Hit[] {
  const hits: Hit[] = [];
  const lines = text.split("\n");
  const fmEnd = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  lines.forEach((line, i) => {
    for (const [rule, re] of LINE_RULES) {
      for (const m of line.matchAll(re)) hits.push({ rule, line: i + 1, match: m[0] });
    }
    if (i > 0 && i < fmEnd && FRONTMATTER_MODEL_KEY.test(line)) hits.push({ rule: "model-ref", line: i + 1, match: line });
  });
  return hits;
}
