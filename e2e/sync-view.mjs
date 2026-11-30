// e2e/Sync.tla in two regions with one label each for x = 0 and for x > 0: the move 0 -> 1 changes both regions.
export const state = (v) => ({ One: v.x ? "a1" : "a0", Two: v.x ? "b1" : "b0" });
export const step = () => "Next";
