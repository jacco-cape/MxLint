# MxLint

Studio Pro 11.12+ web extension that lints and fixes the layout of microflows and nanoflows.

## Rules

| Flow | Rule |
|---|---|
| Happy flow (normal flow, `true` outcome, continuation of a branch) | Leaves the right side, enters the left side, horizontally aligned, edge-to-edge gap = arrow length. May be longer when it enters a decision whose unhappy flow drops straight into a merge |
| Unhappy flow (error handler, `false` outcome) | Straight down (bottom → top), or straight up when down is not possible, gap = arrow length |
| Branch whose line crosses another line or runs through an object | Moves down a row at a time, or flips to straight above its decision (further up a row at a time); of those, the spot where the fewest lines cross or run through or close past objects wins, and of equal ones the shortest arrow (down when that is as short). The arrow into it is then longer than the arrow length |
| Branch that ends (reaches no merge) after a branch on the same row that still has to go back to a merge not on the row after it | Goes up, so the row below stays free for that branch and its merge; down when up is taken. Once everything is placed, it goes back down where the spot right under its decision turns out to be free (past that merge and what follows it) |
| Decision straight below its unhappy flow's origin, with an outcome that goes up | Moves right, next to the origin, so that outcome clears it; the unhappy flow leaves the origin's bottom and enters the decision's left side |
| Short branch (`false` outcome, error handler, or enumeration / object type outcome, then at most `shortBranchActions` actions and an end event) | The flows inside it continue straight down (or up) as well, end event included. After an enumeration or object type outcome only when its first object was drawn straight below or above the decision; drawn to the side, it continues to the side. A branch that finds no room within a few rows below goes below everything else before it goes up |
| Input parameters (only with `fixParameters`, off by default) | Stacked straight above the start event, centered on it, in the order they were in from top to bottom. The stack moves further up when an object of the flow stands in its way. Off: they stay where they are |
| Enumeration / inheritance outcomes | Not checked; the fixer keeps their offset from the decision |
| Flows into a merge | Direction and length not checked (rejoins and loop-backs). A flow back to a merge further left becomes a U-turn under (or over) what is in between |
| Happy flow between two objects with branches | May be longer when that lets both branches stand on their first row next to each other (decisions in a row, or an activity's error handler next to the branch of the decision after it, whose branches are wider than the gap between them) |
| Any flow except enumeration outcomes | May not run through another object (for curved lines, the curve as Studio Pro draws it) |
| Loop | Sized around its contents with 20px padding, and around the annotations in it when `keepAnnotationsInLoops` is on. Compact (default): the contents stand beside or below the iterator, whichever makes the loop smaller. With `centerLoopContent`: the iterator stands at the top and the contents below it, with the first row of the loop on the loop's middle line, so the loop is as tall above that row as below it and lines up with the flow around it |

Activities keep Studio Pro's default height of 60px: the fixer sets any other height back to 60, and the check reports
it.

Activities whose caption has underscores in it (a custom caption, or the name a microflow or nanoflow call shows) get
the closest width, within 30px narrower or 60px wider, at which every line break in the caption falls before or after an
underscore and the whole caption shows. When no such width exists, the width is left alone.

Activities that show the name of the variable they create (retrieve, create, calls that use their return value, ...)
get `variableLabelGap` extra space underneath: vertical arrows out of them start below the label. A name wider than its
activity makes the arrow next to it longer only when needed to keep it 8px from the neighbouring label.
Like Studio Pro, the label is two lines: the variable name and its type (e.g. "List of Order"); the wider one counts,
measured in the editor's 11px Segoe UI, so the visible texts end up 8px apart. When a type cannot be worked out, the longest likely text is assumed. Other
objects only need to keep clear of a label, not a full arrow length.

Settings live in two files in the app directory. `mxlint.json` holds the settings of the whole project: commit it, so
everyone formats the same way. `mxlint.user.json` holds your personal settings (auto-fix and its delay): add
`/mxlint.user.json` to the app's `.gitignore`, next to `/project-settings.user.json`.

For example, `mxlint.json`:

```json
{ "arrowLength": 20, "decisionArrowLength": 50, "tolerance": 2, "variableLabelGap": 30, "centerLoopContent": false, "keepAnnotationsInLoops": true, "fixHappyPath": true, "shortBranchActions": 3, "entityFirstVariables": true }
```

And `mxlint.user.json`:

```json
{ "arrowLength": 20, "decisionArrowLength": 50, "tolerance": 2, "autoFix": true, "autoFixDelay": 1.5, "variableLabelGap": 30, "keepAnnotationsInLoops": true, "fixHappyPath": true, "fixParameters": false, "shortBranchActions": 3 }
```

A value that is missing from a file falls back to its default. `autoFix` and `autoFixDelay` are only read from
`mxlint.user.json`, so a value left in `mxlint.json` has no effect.

## Names

The MxLint pane checks the open document against the naming conventions (Plegt-Vos's, on top of
[Mendix's](https://docs.mendix.com/refguide/naming-convention-best-practices/)) and lists what does not follow them,
with a suggested name where one can be worked out. It checks again when you open another document or change this one.
Variables are renamed from the pane. A document's suggested name can be copied, to rename it in the App Explorer (F2):
the extension API cannot rename a document the way Studio Pro does, updating everything that uses it.

- **Microflows and nanoflows:** `{Prefix}_{Entity}_{Purpose}` with a known prefix in capitals (ACT_, SUB_, DSS_, DSL_,
  FOC_, VAL_, OCH_, OEN_, OLE_, BCO_/ACO_/BDE_/ADE_, ... and Mendix's others). IVK_ becomes ACT_; DS_ becomes DSS_ or
  DSL_ depending on what the flow returns. A flow a scheduled event runs gets SE_, which wins over ACT_ and SUB_. Where the flow is used decides between ACT_ and SUB_: ACT_ when a button or
  menu item runs it (ACT_ wins over SUB_), SUB_ when only other flows call it. The extension API cannot read the
  Navigation, so a flow used only there (and by other flows) is suggested as SUB_; keep ACT_ for those.
- **Pages** end with what they do: a suffix such as _Overview, _NewEdit or _View (any suffix is accepted).
  **Snippets** start with SN_, **document templates** with DT_, **scheduled events** with SE_.
- **Variables** in a flow start with their entity, optionally followed by List, then _Purpose (OrderList_Open), and
  are never numbered (Order2). Loop iterators are not checked. Renaming a variable updates its uses in the flow's expressions and XPath. The setting
  "Variables start with their entity" (`entityFirstVariables` in mxlint.json) turns the entity rule off; numbering is
  still checked.
- **Parameters** and **constants** (a URL ending with '/') are only reported: callers use parameters, and constants
  are changed with the lead developer.
- Documents in Marketplace modules are left alone.

## Usage

- **Auto-fix** (on by default): Studio Pro has no save event for extensions, so the flow in the active editor is
  fixed once you have not changed it for `autoFixDelay` seconds (default 1.5). Undo/redo does not trigger a fix, so an undone fix stays undone until
  your next edit. Objects that are not connected yet are left where they are.
- **Fix by hand**: right-click a microflow, nanoflow or rule in the App Explorer and choose *Fix layout*; or
  *Extensions > MxLint > Fix layout of active flow*, or the button in the settings panel. Undo reverts a fix.
  Studio Pro does not show extension menus when right-clicking inside the microflow editor.
- **Settings panel**: *Extensions > MxLint > Settings* — auto-fix switch and delay, arrow lengths, variable name space, tolerance, tall loops, and a reset to the defaults.

The Studio Pro extension API has no way to register keyboard shortcuts, so there is none.

The fixer keeps the start event in place, walks the happy path to the right, puts each unhappy branch below its origin
(further down past anything in the way, and above only when nothing below fits), places merges where their lines are straightest and clear
of other objects, lowers a branch row when its line back into a merge would pass under a loop or other object, shapes curved arrows along
that route (hugging its corners), and sizes loops tightly (20px padding, contents beside or below the iterator, whichever
is smaller), or with `centerLoopContent` the iterator at the top and the first row on the loop's middle line. Annotations and enumeration outcomes (and parameters, unless `fixParameters` is on) keep their
position relative to the flow.

## Build & install

```sh
npm install
MX_APP_DIR="C:/path/to/MyApp" npm run build   # copies dist/mxlint into <app>/extensions/mxlint
npm test
```

Start Studio Pro with `--enable-extension-development` (or enable *Extension Development* in Preferences) and open the app.
