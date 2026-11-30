// e2e/Dup.tla with two phases whose names hold a line break and nothing at all: an address must keep each.
export const state = (v) => String(v.x);
export const step = (action) => action;
export const group = (v) => (v.x < 2 ? "Two\nlines" : "");
export const colors = { "Two\nlines": "blue", "": "teal" };
