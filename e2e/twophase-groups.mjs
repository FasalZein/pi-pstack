// TwoPhase's view from the corpus, with phases, colors and the rules in the reader's words.
export const state = (v) => ({ Manager: v.tmState, r1: v.rmState.r1, r2: v.rmState.r2 });
export const group = (v) => (v.tmState === "init" ? "Deciding" : "Decided");
export const colors = { Deciding: "blue", Decided: "teal" };
export const rules = { TCConsistent: "No manager commits while another aborts." };
