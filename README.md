[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/fkresna45/diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/fkresna45/diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

# diff-speed

Built for the [Make.fun bounty "Diff two texts faster, 27 November 2026"](https://make.fun/bounty/diff-speed-01-run-20261126).

A faster drop-in for makefun-diff 1.0.0: `solve.js` answers every case with
byte-identical output to the reference, on every input. It implements the
same rule — lines split on `\n` only, common prefix then common suffix,
Myers's greedy search with deletion preferred over insertion on ties, no
edge pruning, every snake followed to its end — but on flat typed arrays:
lines are interned to integer ids, the search keeps one flat trace of
furthest-x values per diagonal (depth `d` at `[d*d, d*d + 2d]`, stored as
`x+2` in a `Uint16Array`, 0 = no path), and the edit script is rebuilt by
backtracking instead of jsdiff's linked-list paths. The patch is then built
from the runs exactly the way the reference builds it.

    MAKEFUN_INPUT_DIR=<input> MAKEFUN_OUTPUT_DIR=<output> node main.ts

It reads `/input/cases.json`, answers each case with `run()` from
`solve.js`, and writes `/output/answers.json`. No dependencies, no I/O in
`solve.js`, no clock, no randomness, nothing cached between cases.

Practice set (kit): 4/4 cases exact, ~0.53s CPU per set vs ~1.63s for the
house baseline makefun-diff 1.0.0 (~3.1x), plus 358/358 fuzz cases exact
against the reference.
