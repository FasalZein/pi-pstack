import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("vendor script fetches both pins, replaces stale files, and prints upstream changes", () => {
  const root = mkdtempSync(join(tmpdir(), "pstack-vendor-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "sync"));
  mkdirSync(join(root, "vendor/pstack"), { recursive: true });
  writeFileSync(join(root, "vendor/pstack/stale.md"), "stale\n");
  const pin = "a".repeat(40);
  const next = "b".repeat(40);
  writeFileSync(join(root, "sync/manifest.json"), JSON.stringify({ sources: { pstack: { repo: "https://example.invalid/plugins", path: "pstack", commit: pin } } }));
  const script = join(root, "scripts/vendor.sh");
  copyFileSync(join(import.meta.dir, "../scripts/vendor.sh"), script);
  const command = (name: string, source: string) => writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${source}\n`, { mode: 0o755 });
  command("git", `printf '%s\\n' "$*" >> "$VENDOR_GIT_LOG"
case "$*" in
  *' diff --name-status '*) echo 'M pstack/skills/a/SKILL.md' ;;
  *' diff --raw --no-abbrev '*) echo ':100644 100644 ${"1".repeat(40)} ${"2".repeat(40)} M pstack/skills/a/SKILL.md' ;;
  *' diff '*) echo '-old'; echo '+new' ;;
esac`);
  command("tar", `mkdir -p "$3/pstack/skills/a"
printf 'new\\n' > "$3/pstack/skills/a/SKILL.md"`);
  command("rsync", `rm -rf "$4"
mkdir -p "$4"
cp -R "$3"/. "$4"/`);
  const log = join(root, "git.log");
  const result = spawnSync("bash", [script, "pstack", next], {
    encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, VENDOR_GIT_LOG: log },
  });
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(join(root, "vendor/pstack/skills/a/SKILL.md"), "utf8")).toBe("new\n");
  expect(existsSync(join(root, "vendor/pstack/stale.md"))).toBe(false);
  expect(readFileSync(log, "utf8")).toContain(`fetch -q --depth 1 origin ${next} ${pin}`);
  expect(readFileSync(log, "utf8")).toContain(`archive --format=tar ${next} pstack`);
  expect(readFileSync(log, "utf8")).toContain(`diff --name-status ${pin} ${next} -- pstack`);
  expect(result.stdout).toContain("M pstack/skills/a/SKILL.md");
  // Bump review needs new blob ids and full diffs; the temp clone is gone after exit.
  expect(readFileSync(log, "utf8")).toContain(`diff --raw --no-abbrev ${pin} ${next} -- pstack`);
  expect(result.stdout).toContain(`${"2".repeat(40)} M pstack/skills/a/SKILL.md`);
  expect(readFileSync(log, "utf8")).toContain(`diff ${pin} ${next} -- pstack`);
  expect(result.stdout).toContain("-old\n+new");
});
