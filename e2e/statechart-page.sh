#!/usr/bin/env bash
# End to end on the designer's page (assets/chart.html), opened from disk in agent-browser with real clicks and
# key presses: the rule's sentence, a click on a state, f and Esc for full screen with the same state selected,
# a path played forward and back with the state of every region lit, the overview by phase, a chart of more than
# 40 states that opens folded, phase counts on a chart with grouped parents, a malformed address that still opens the page, a hostile drawing that runs nothing and fetches nothing; no console error, no page error and no request besides the page.
# Also: a move that changes two regions lights both arrows, two rules with one name play their own paths, and a run
# that stays in its last state for ever marks that state.
# Usage: e2e/statechart-page.sh SCREENSHOT-DIR   (FLOWS="name ..." runs only those flows, for debugging one)
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
shots=$1
corpus=$repo/vendor/pstack/skills/statechart/scripts/test/corpus
out=$(mktemp -d)
session=
trap 'agent-browser --session "$session" close >/dev/null 2>&1 || true; rm -rf "$out"' EXIT
mkdir -p "$shots"
chart() { "$repo/skills/statechart/scripts/statechart" "$@" >/dev/null || [ $? -eq 1 ]; }
flow() { # flow NAME CHART-DIR
  if [ -n "${FLOWS:-}" ] && [[ " $FLOWS " != *" $1 "* ]]; then return 0; fi
  echo "== $1"
  # A fresh browser for each page, so that no full-screen state or log carries over.
  [ -z "$session" ] || agent-browser --session "$session" close >/dev/null 2>&1 || true
  session=statechart-page-$$-$1
  sed -e "s|PAGE_URL|file://$2/chart.html|" -e "s|SHOT-|$shots/$1-|" "$repo/e2e/$1.json" | agent-browser --session "$session" batch --bail || {
    agent-browser --session "$session" eval "(() => JSON.stringify({ url: location.href, html: document.documentElement.className, lit: [...document.querySelectorAll('.map-svg [data-state].lit')].map((n) => n.dataset.state), sel: [...document.querySelectorAll('.map-svg [data-state].sel')].map((n) => n.dataset.state), focus: document.activeElement?.dataset?.k ?? document.activeElement?.tagName, y: scrollY, panel: document.getElementById('panel')?.textContent.slice(0, 120) }))()" >&2
    exit 1
  }
  local errors console listing requests others
  errors=$(agent-browser --session "$session" errors)
  console=$(agent-browser --session "$session" console)
  # A failed or empty listing is no observation: only a listing that holds the page's own document counts.
  if ! listing=$(agent-browser --session "$session" network requests); then echo "FAIL $1: the request listing failed" >&2; exit 1; fi
  # A here-string, not a pipe: grep -q stops at the first match, and with pipefail the writer's SIGPIPE would fail the check.
  if ! grep -q "GET file://$2/chart.html (Document)" <<<"$listing"; then echo "FAIL $1: the request listing does not hold the page itself" >&2; exit 1; fi
  # data: URLs (the page's own fonts and icons) are not requests over the network.
  requests=$(printf '%s\n' "$listing" | grep -v "^$" | grep -v "] GET data:" || true)
  printf 'errors: %s\nconsole: %s\nrequests: %s\n' "$errors" "$console" "$requests"
  if grep -qi error <<<"$errors"$'\n'"$console"; then echo "FAIL $1: console or page error" >&2; exit 1; fi
  # Only file:// loads of the chart pages; anything else is a request the page must not make.
  others=$(grep -v "GET file://$out/[a-z]*/chart.html (Document)" <<<"$requests" || true)
  if [ -n "$others" ]; then echo "FAIL $1: a request besides the page" >&2; exit 1; fi
}
chart "$corpus/TwoPhase/TwoPhase.tla" --view "$repo/e2e/twophase-flat.mjs" --out "$out/flat"
flow statechart-page "$out/flat"
# A malformed address (a truncated or mistyped link) still opens the page.
flow statechart-badhash "$out/flat"
# The same page with hostile drawings: nothing in a drawing may run code or fetch.
bun "$repo/e2e/hostile.mjs" "$out/flat/chart.html" "$out/hostile/chart.html"
flow statechart-hostile "$out/hostile"
chart "$corpus/TwoPhase/TwoPhase.tla" --view "$repo/e2e/twophase-groups.mjs" --out "$out/groups"
flow statechart-overview "$out/groups"
chart "$repo/e2e/JobQueue.tla" --view "$repo/e2e/jobqueue-view.mjs" --out "$out/large"
flow statechart-large "$out/large"
# Fit on a phone-sized screen fits the whole drawing.
flow statechart-small "$out/large"
# Phases with grouped parents: the phase buttons, the phase panel and the fold count states as the overview does.
chart "$repo/e2e/JobQueue.tla" --view "$repo/e2e/jobqueue-parents.mjs" --out "$out/parents"
flow statechart-parents "$out/parents"
# Leaving a phase by "Show all states", a cleared address or a new address restores the whole place.
flow statechart-phase-leave "$out/parents"
chart "$repo/e2e/Sync.tla" --view "$repo/e2e/sync-view.mjs" --out "$out/sync"
flow statechart-sync "$out/sync"
chart "$repo/e2e/Dup.tla" --out "$out/dup"
flow statechart-dup "$out/dup"
# Phase names with a line break and with nothing at all round-trip through the address.
chart "$repo/e2e/Dup.tla" --view "$repo/e2e/phase-names-view.mjs" --out "$out/names"
flow statechart-phase-names "$out/names"
chart "$corpus/HiddenClock/HiddenClock.tla" --out "$out/stutter"
flow statechart-stutter "$out/stutter"
# Login draws parents: a step split by a parent entry, and a parent's own arrows.
chart "$corpus/Login/Login.tla" --view "$corpus/Login/view.mjs" --out "$out/login"
flow statechart-login "$out/login"
# A chart with no state: Explore does nothing harmful.
chart "$corpus/CounterInitPastHolds/CounterInitPastHolds.tla" --out "$out/empty"
flow statechart-empty "$out/empty"
# Rules that were not checked are not counted as checked. A partial chart (the drawing run stopped) counts only the chart states it draws.
chart "$corpus/CounterGuard/CounterGuard.tla" --out "$out/guard"
flow statechart-verdict "$out/guard"
echo PASS
