// Pele draws chart.mmd for the page. A check downloads nothing: Pele comes only from the folder that STATECHART_PELE
// names (on the owner's machine the Nix package), the unpacked pele package that holds package.json and dist/pele.js.
// Any other case throws, and writePage turns that into one warning with no page; the verdict and exit stay the same.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Pele } from "./backends/page.ts";

export const PELE_VERSION = "1.9.0";

export async function loadPele(): Promise<Pele> {
  const dir = process.env.STATECHART_PELE;
  const want = `set STATECHART_PELE to the folder of the unpacked pele ${PELE_VERSION} package (the one with package.json and dist/pele.js)`;
  if (!dir) throw new Error(`Pele ${PELE_VERSION} not found: ${want}`);
  const entry = path.join(dir, "dist", "pele.js");
  if (!fs.existsSync(entry)) throw new Error(`Pele ${PELE_VERSION} not found: STATECHART_PELE=${dir} has no dist/pele.js; ${want}`);
  let version: unknown;
  try {
    version = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version;
  } catch (error) {
    throw new Error(`Pele ${PELE_VERSION} not found: cannot read package.json in STATECHART_PELE=${dir} (${(error as Error).message}); ${want}`);
  }
  if (version !== PELE_VERSION)
    throw new Error(`Pele ${PELE_VERSION} not found: STATECHART_PELE=${dir} holds pele ${JSON.stringify(version)}; ${want}`);
  return import(pathToFileURL(entry).href);
}
