# Changelog

## 1.1.0

Settings per project, and an optional tall loop layout.

### Added

- **Tall loops.** The new setting `centerLoopContent` (off by default) sizes a loop with the iterator at the top and the
  first row of the loop on the loop's middle line, in line with the flow around it. Off keeps the compact loops of
  before.

### Changed

- **Settings are per project.** `mxlint.json` holds the settings of the whole project and should be committed, so
  everyone formats flows the same way. `autoFix` and `autoFixDelay` are personal and moved to `mxlint.user.json`
  (add it to the app's `.gitignore`). To migrate: remove `mxlint.json` from the app's `.gitignore`, add
  `mxlint.user.json`, commit `mxlint.json`, and have colleagues delete their own untracked `mxlint.json` before they
  pull. A value of `autoFix` or `autoFixDelay` left in `mxlint.json` is ignored.

## 1.0.2

Layout fixes for rows of decisions with short branches, and for decisions that start a branch.

### Changed

- **A branch that ends goes up when it would take the row an earlier branch needs.** On a row of decisions, a short
  branch that ends (it reaches no merge) used to hang down. It then took the row below that an earlier branch on the same row
  needs to get back to its merge. Those branches went far down, and their lines ran over each other into the merge. Now
  such a branch goes up when it stands above that way back. When everything is placed, it goes back down if the spot
  right under its decision turns out to be free. That is the case past the merge and what follows it. Elsewhere, short
  branches still go down as usual.
- **A decision below whose outcome goes up is entered from the left.** When a false branch starts with a decision whose
  outcome goes up, its line ran through the decision above it. That decision now moves one place to the right, next to
  the decision above. The false flow leaves the bottom of the decision above and enters the left side of the moved
  decision. The merge it leads to finds its spot again. The check accepts this bend in this case only.

### Fixed

- **Curves no longer overshoot their corner.** Since 1.0.1, a line with one bend could run up to 17px past the merge it
  goes into and hook back. Curves now stay within 1px of their corner. A long line cuts the corner a little more than in
  1.0.1, and the layout keeps that space clear of objects.
- **A branch row is lowered past an object that starts right at its line.** The line of a branch row back into a merge
  could run along the top edge of an object below it. It then turned into a wide curve underneath. The row now moves
  below everything that reaches to within an arrow length under the line. It then checks again for what is in the way
  there.

## 1.0.1

Layout fixes for flows with several branches that rejoin the main row.

### Fixed

- **A branch no longer goes down past something its line runs through.** When the spot straight below a decision was
  taken, the branch moved further down without checking the line to it. That line could run through an activity in
  between, such as the activity on the true outcome of an earlier branch. Spots the line can reach freely now come
  first, so the branch goes up when no such spot exists below.
- **Long curved lines no longer cut through the activity before a merge.** Studio Pro draws a line with one bend as a
  curve. On a long line, that curve started turning far before the corner. The fixer planned with a right angle, so a
  line rising into a merge could clip the corner of the activity next to it. Lines are now planned as the curve
  Studio Pro draws, and curves follow their corner closely.
- **Lines no longer cross each other where a branch can move out of the way.** A long line back into a merge could
  cross the vertical line of another decision's branch. The branch the line comes from now moves down a row at a time,
  or flips to straight above its decision. Of those spots, it takes the one where the fewest lines cross, run through
  or run close past objects. On a tie it takes the shortest arrow, and down when that is as short. The arrow into a
  branch moved this way is longer than the arrow length, and the check reports that.
- **A U-turn no longer runs right along another line.** It now takes the other side (over instead of under, or the
  reverse) when a line runs within an arrow length of it, not only when a line crosses it. It also picks its side by
  the final shape of the other lines.
