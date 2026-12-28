# Acceptance checks — v1.6.21

- Store stop at 8 minutes with a 10-minute threshold contributes 0 violation minutes.
- Store stop at exactly 10 minutes contributes 0 violation minutes.
- Store stop at 12 minutes with a 10-minute threshold contributes 12 violation minutes (not 2).
- Agent stop at 14 minutes with a 15-minute threshold contributes 0 violation minutes.
- Agent stop at 18 minutes with a 15-minute threshold contributes 18 violation minutes (not 3).
- For a customer cluster, compare actual duration with the summed cluster threshold; if exceeded, count the full actual cluster duration.
- Confirmed violations outside customer areas continue to count their full actual duration.
- The total counted minutes feed the existing 90-minute tolerance and penalty calculation.
