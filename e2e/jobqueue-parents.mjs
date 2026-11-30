// e2e/JobQueue.tla with grouped parents: each stage is a parent (and a phase) with an early and a late parent
// inside it. 39 states and 9 parents: more than 40 boxes, but not more than 40 states, so the page opens unfolded.
export const state = (v) => [v.stage, v.done < 6 ? "early" : "late", String(Math.min(v.done, 12))];
export const step = (action) => action;
export const group = (v) => ({ waiting: "Waiting", running: "Running", retrying: "Retrying" })[v.stage];
export const colors = { Waiting: "blue", Running: "teal", Retrying: "orange" };
