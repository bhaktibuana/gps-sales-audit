# GPS Stop / GPS Gap classification — v1.6.10

## Rules

- GPS Stop cluster radius: 50 m.
- A telemetry interval of at least 300 seconds is evaluated using the distance between its bounding GPS samples.
- If the endpoint distance is <= 50 m and the midpoint is outside the 100 m factory geofence, create an inferred GPS Stop investigation case, not a GPS Gap.
- Consecutive same-area inferred intervals on the same track are merged when their timestamps are contiguous and their centers remain within 50 m.
- Inferred GPS Stops are marked LOW confidence. Endpoint proximity does not prove the device stayed at that location continuously; a supervisor must verify the case before deciding whether it is a violation.
- If the endpoint distance is > 50 m, keep a GPS Gap investigation case. It indicates missing telemetry and is not automatic proof of misconduct.
- If both endpoints are within the factory 100 m geofence, ignore the interval as before.

## UI behavior

- Same-area inferred stops are hidden from GPS Gap dashed map lines.
- They are rendered as GPS Stop markers and are searchable in Map Viewer.
- Manual customer association uses the inferred stop center; the customer connector line is rendered the same way as a regular GPS Stop.
- GPS Gap summary on the audit page also excludes same-area inferred stops.

## Regression examples

| Interval | Endpoint distance | Expected classification |
|---|---:|---|
| 10:00–10:06 | 12 m | Inferred GPS Stop (LOW confidence) |
| 10:00–10:12 | 48 m | Inferred GPS Stop (LOW confidence) |
| 10:00–10:06 | 51 m | GPS Gap |
| 10:00–10:06 at factory, both endpoints within 100 m | 8 m | Ignored factory interval |
| 10:00–10:03 | Any | Below GPS Gap threshold; no GPS Gap finding |
