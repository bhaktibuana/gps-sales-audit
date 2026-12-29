# v1.7.44 — FASE 2.2 Evidence Coverage

## Changes
- Improved evidence-frame cap selection to preserve category coverage before filling remaining slots.
- When the worker has more than eight candidates, it now reserves representation for confirmed poster evidence, shop, human, and vehicle context before adding remaining detector/context frames.
- Poster candidates can no longer crowd out the only shop, human, or vehicle evidence frame merely because they occur earlier in the video.
- Added regression test proving all four detected categories remain represented under the eight-frame cap.
- Updated workspace/package versions to 1.7.44.

## Validation
- `python -m unittest tests.test_computer_vision -v`: 16 tests passed.
- ZIP integrity and package JSON validation passed.
- Full Docker/npm build not run in this environment (dependencies not installed).
