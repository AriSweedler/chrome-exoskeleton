# github-autoscroll

Keyboard help for reviewing pull requests on github.com.

One file of the pull request is **active**: ringed in soft light yellow. It
is the review cursor. It follows what you are looking at as you scroll (the
file just under the sticky chrome), marking a file Viewed moves it to the
next unviewed file, `J` / `K` step it between unviewed files, and `h` / `l`
and `v` act on it.

| key        | where             | does                                                                                                                                                                                    |
| ---------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `a`        | PR pages          | toggle autoscroll: marking a file Viewed moves the cursor to the next unviewed file and pins its header to the top of the viewport (wrapping around; a toast when everything is viewed). Off and on again flips quiet review (below) |
| `h` / `l`  | PR pages          | close / open the active file (vim: left folds, right unfolds), then pin it back to the top; `l` on an open file is how you scroll the cursor back into view                             |
| `U`        | PR pages          | switch the diff layout, unified ⇄ split, through GitHub's diff view settings (GitHub keeps the choice)                                                                                  |
| `c` / `f`  | PR pages          | jump to the Conversation / Files changed tab                                                                                                                                            |
| `d`        | PR pages          | mark the auto-hidden files (generated, deleted) Viewed and scroll down a viewport; hold it to sweep a huge PR                                                                           |
| `D`        | PR pages          | undo `d`: show those files again (files viewed before the page loaded are out of reach: GitHub drops a viewed file's body, which is what identifies it)                                 |
| `]`        | PR pages with the side panel | open / close the docked side panel (GitHub's own Escape also closes it) |
| `gs` / `gd` / `gc` | side panel open | show the Merge status / Description / Comments view (matched by a word of the view's name) |
| `g1`…`g9`  | side panel open  | show the panel menu's 1st…9th view, in the menu's own order |
| `gg` / `G` | every GitHub page | scroll to the top / bottom (this swallows GitHub's own `g` prefix; Ctrl+V passes a literal `g` through)                                                                                 |

Autoscroll starts on its own when a Files changed page has rendered its
files; the popup tab turns that off (stored as `exorun-github-autoscroll`).

## Quiet review

While autoscroll runs, the engine's "exo keystroke" toasts are muted (the
`keystroke` toast family): a run of marks, steps and folds leaves nothing to
dismiss, and the ring moving is the feedback. The outcome toasts (`Closed
src/a.ts`, `Wrapped to the first unviewed file`, the sweep's counts) still
show; they replace one another instead of stacking. A fresh tab starts quiet.
Turning autoscroll off and on again — the key or the popup button — flips it
for the rest of the tab's life, and the "Autoscroll enabled" toast says which
way it went: `Keystroke toasts muted` or `Keystroke toasts on`. The auto-run
and the implicit starts (stepping or marking while autoscroll is off) never
flip it. Anything else can be muted for good from the popup's "Muted toasts"
list; every toast here is tagged `github.<feature>.<outcome>`
(`github.fold.opened`, `github.sweep.marked`, `github.autoscroll.on`, …).

## How it scrolls

GitHub renders diffs lazily (`content-visibility: auto`) and collapses a file
a beat after it is marked viewed, so a scroll animated toward a position
measured once lands wrong. Every scroll aimed at a file therefore jumps
instantly to put the header just below whatever sticky chrome covers the top
of the viewport (measured, not configured — GitHub stacks two bars there, so
the whole stack counts), then holds it there: a
ResizeObserver on the file and its ancestors re-pins after every layout
shift above it (a diff above finishing its lazy render, a neighbor
collapsing late), and a frame loop covers the first second for shifts that
resize nothing. The hold ends when the user scrolls, clicks or types, or
when the page scrolls somewhere by itself. The pin follows the file by
GitHub's anchor id, so a region GitHub re-renders stays pinned.

## Layout

| module           | owns                                                                      |
| ---------------- | ------------------------------------------------------------------------- |
| `files.ts`       | the DOM model: every GitHub selector, viewed / folded / auto-hidden state |
| `cursor.ts`      | the active file (one CSS rule on GitHub's region id), pinning, folds      |
| `autoscroll.ts`  | detecting viewed flips by state diff, moving the cursor                   |
| `auto-hidden.ts` | the `d` / `D` sweep and its memory                                        |
| `scroll.ts`      | page jumps and the holding pin                                            |
| `panel.ts`       | the docked side panel: open / closed, current view, picking a view        |
| `url.ts`         | PR URL parsing and tab navigation                                         |
| `page.ts`        | keys, auto-run, SPA navigation, popup messages                            |
| `test-dom.ts`    | a GitHub-shaped fixture with click emulation, for unit and e2e tests      |

Real-DOM tests read saved snapshots from `examples/*.html` (gitignored,
machine-local): open a PR's Files changed view, copy the DOM, and save it as
`examples/ghpr-<what-it-shows>.html`. Overview-page snapshots of the side
panel are `examples/ghpr-overview-panel-<closed|view-slug>.html` (e.g.
`ghpr-overview-panel-merge-status.html`); the panel suite reads its
expectation from the name.
