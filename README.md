# Diff two texts faster — a faster drop-in for makefun-diff 1.0.0

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/c/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Vins1206/diff-speed-01-run-20261126/rank.svg)](https://make.fun/c/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Vins1206/diff-speed-01-run-20261126/reward.svg)](https://make.fun/c/diff-speed-01-run-20261126)

Entry for the [make.fun competition "Diff two texts faster"](https://make.fun/c/diff-speed-01-run-20261126): `solve.js` answers exactly as makefun-diff 1.0.0 does on every case, but faster.

## How it works

`solve.js` is a dependency-free ES module exporting `run(input)`, returning makefun-diff 1.0.0's patch of `{ old, new }` as one string. `main.ts` is the driver the harness runs: it reads every case from `/input/cases.json`, answers each with `run`, and writes `/output/answers.json`.

Speed over the reference implementation comes from three changes:

1. **Lines are interned to integer ids** once per case, so the search compares ints in typed arrays instead of strings, and no path objects are allocated at all.
2. **The search keeps only the furthest-x value per diagonal**, in a snapshot per edit distance, and the script is rebuilt by walking those snapshots backwards — the same greedy Myers rule, the same deletion-on-tie break, without jsdiff's linked path components.
3. **The search is banded**: a case's edits are scattered through the texts, so the greedy path hugs the proportional diagonal and never wanders far from it. The band is 256 diagonals wide, centred on that diagonal and driven by an edit-distance estimate from the lines' multiset difference. A band that cannot reach both ends falls back to the full unbanded search, so an out-of-band case is still answered exactly — only slower.

## Local check

On the kit's practice set (4 cases, 21k–31k lines each) this entry matches the reference on 4/4 cases, and runs the set in ~0.15–0.25s of `run()` time against ~1.4–1.7s for the house baseline. It was also checked against 120 freshly generated cases from the kit's own generator with no mismatches.

## License

MIT — see [LICENSE](LICENSE).
