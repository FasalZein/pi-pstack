// Pele draws chart.mmd for the page. Like everystate through npx, the first run installs the pinned
// version with npm into a cache folder outside the repo and needs the network; later runs reuse it.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Pele } from "./backends/page.ts";

export const PELE = "pele@1.9.0";

export const peleDir = () =>
  path.join(
    process.env.STATECHART_CACHE ||
      path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "statechart"),
    PELE.replace("@", "-"),
  );

export async function loadPele(): Promise<Pele> {
  const dir = peleDir();
  const entry = path.join(dir, "node_modules", "pele", "dist", "pele.js");
  if (!fs.existsSync(entry)) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    // Install beside the target and rename, so that two runs at once never see half an install.
    const stage = fs.mkdtempSync(`${dir}.install-`);
    try {
      const r = spawnSync("npm", ["install", "--no-audit", "--no-fund", "--no-save", "--prefix", stage, PELE], {
        encoding: "utf8",
        shell: process.platform === "win32",
      });
      if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
        throw new Error(`npm install ${PELE} failed: npm is not on PATH. Install Node.js with npm, or put npm on PATH`);
      if (r.status !== 0)
        throw new Error(
          `npm install ${PELE} failed (${r.error?.message ?? `exit ${r.status}`}): ${(r.stderr ?? "").split("\n").find((l) => /ERR!/.test(l)) ?? (r.stderr ?? "").trim().split("\n")[0] ?? ""}`,
        );
      try {
        fs.renameSync(stage, dir);
      } catch (error) {
        if (!fs.existsSync(entry)) throw error;
      }
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
  return import(pathToFileURL(entry).href);
}
