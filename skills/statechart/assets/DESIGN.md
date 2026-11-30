# DESIGN: the live chart page (skills/statechart/assets/chart.html)

The page takes its look from the state-machine page of the implicit-to-explicit skill, whose DESIGN.md (at the root of the implicit-to-explicit repository) the owner approved on 2026-11-30. Taken over unchanged, copied into this file because the two pages live in two repositories:
- Direction: calm and exact; Instrument Sans with JetBrains Mono for ids, model values and rule names; a cool grey ramp (OKLCH, hue 260) with one blue accent; colour only on marks, each mark with an icon and words.
- Tokens, both themes, following the system setting: the same values (bg, surface, sunken, line, text, muted, faint, accent, red, amber, green).
- Type scale, weights 400/500/600, radius 6/8/12, the 4px spacing grid, the card, chip, button and copy-reference styles.
- The map: Pele's drawing in a framed card, pinned above 1000 x 700; zoom out, value, zoom in, fit; drag to pan; hover or focus on a state brings its arrows forward and fades the rest; Enter or a click shows it in the panel under the map; the camera brings a picked state or the current step to at least 85% and centres it.
- Path play: Back, Next, Restart, "Step i of n", the arrow keys, the path so far drawn on the map, steps not yet played in the faint colour.
- Fonts and icons inside the file (fonts OFL-1.1, Phosphor icons MIT); no network.

Specific to this page:
- Order of the page: the title and what was checked; a plain note when `partial` is set, with the two counts; the verdict; the chart. There is no side list: one chart per page.
- Verdict: one row per rule, broken first, on the red tint; a chip with icon and word (Broken, Holds, Not checked); the rule in words (split from its name until the data carries the reader's sentence) and its kind ("Must hold in every state", "The system never gets stuck", "Must happen in the end") with the name in mono; a broken rule's row holds "Play the path to the break" (the first one is the page's primary button).
- Marks on the map: breaks = red tint and border plus a red "!" badge; mayBreak = amber tint, dashed border plus an amber "!" badge; bugPath = solid accent border; repeats = dashed accent border. A legend under the map names each mark that the chart uses.
- Phases: the view's colour classes (blue, orange, purple, yellow, teal, tan, pink) become light tints in light mode and dark tints in dark mode; the text on them keeps the text colour. The phase buttons filter: the states of the pressed phases stay, the rest fade.
- Find: one search field; matching states stay, the rest fade; the first eight matches are listed as buttons; Enter opens the first.
- Panel: a state (its region and parent, its words, phase, marks, "Where it can go" and "How one gets here" as rows that open the step, "For an agent: model values" folded); a step (from, to, other steps on the same arrow, the model action folded); a path (the path picker when there are several, the rule, the controls, the numbered steps, the loop note: "The loop starts here" and "From here it goes back to step k and repeats for ever"; the looping arrow drawn dashed); a phase, when it is opened from the overview or is the one phase kept (its name with its colour swatch and its count of states in a chip, then "Its states" as rows that open each state, states with a mark first with their mark chips).
- Copy reference: a state `s4 "Open, but the lock is on"`, a step `t4 "you open the door" (s1 to s4)`, a path `path Rule: s0 > s1 > s4`.
- The address bar keeps the place: `#s4`, `#t4`, `#path/<rule>/<step>`, `#phase/<name>`.
- In a regions chart a path step lights one state in each region (`states` of the step).
- Rules read in the view's sentence (`says`); without one the name is split into words. A parent state is a state (`composite`, `parent`); the panel names it as "inside <parent>" and lists what is inside a parent.

Large charts (owner decision, 2026-11-30: "Both"; data: contract points 8 and 9):
- Two drawings: `maps.wide` pinned in a band across the top, `maps.tall` pinned as a column on the left (up to half the width, at least 360px, full height) with the panel beside it. Above 1000 x 700 the page takes the one that fits larger (a tie goes to the band); two icon buttons in the zoom bar switch, and the choice holds while the page is open. Below that, only the band.
- Folded: a chart with an `overview` and more than 40 states opens on the overview by phase (one box per phase with its count, arrows with their count of steps, a "!" on a phase that holds a break). A click or Enter on a phase opens the full drawing with that phase's states kept and the rest receded, at 85% to 100%. "Show every state" and "Overview by phase" switch between the two; play, search, a phase button and an address that names a place open the full drawing.
- Corner overview: while the view shows only part of the drawing, a copy of the whole (at most 180 x 130) with the view as an accent rectangle sits in a corner of the frame; a click or drag moves the view; it takes the first corner that leaves the selected state or current step free; hidden when the whole drawing is visible.

Full screen (owner, 2026-11-30: "I think we need a fullscreen for state charts"):
- Full screen: the zoom bar's last button (corners-out icon, "Full screen (f)") or the key f when no text field has focus; Esc, f or the same button (corners-in, "Leave full screen (Esc)") leave. Fit the whole map now has its own icon (bounding-box), so it no longer looks like full screen.
- The folded overview by phase works in full screen too.
- The page itself goes full screen: the browser's full-screen mode on the document where it is allowed, else an overlay that fills the window; one class (html.fs-map) lays both out the same. The page, not the map's container, is the full-screen element because a re-render replaces the container.
- Inside: the map card fills the screen with its tool rows, the corner overview and the legend; the details panel docks on the right (up to 440px, at most 38% of the width; at the bottom below 860px). A button in the zoom bar ("Hide the details" / "Show the details") and a close button in the panel close and reopen it; the map frame then takes the freed width, and the selection or current step is moved into view when it falls outside the free part.
- Leaving returns the same selection, the same zoom relative to the fitted size, the same page scroll, and focus on the full-screen button.
- Receded states and arrows keep the floors of the audit page: arrows at 40% opacity, states at 55%, also for states outside a phase filter or a search.
