# Acceptance v1.6.25

## Evidence lifecycle
- [ ] Evidence deletion is blocked unless audit status is FINALIZED.
- [ ] Evidence deletion is blocked while any active investigation is not DECIDED.
- [ ] Evidence deletion is blocked if another audit references the same batch.
- [ ] Delete removes original videos and evidence frames only.
- [ ] Manifest, CV output, AI Review output, and audit report remain available.
- [ ] Audit event records deletion timestamp, batch ID, file count, and actor label.
- [ ] Audit History shows evidence available/deleted state.

## Processing duration
- [ ] Upload start time is captured in the browser and upload completion is recorded by API.
- [ ] Video Processing duration spans first worker start to final terminal video state.
- [ ] AI Review duration spans run start to terminal state of queued review jobs.
- [ ] Durations remain available in the batch manifest and UI.

## Regression
- [ ] Reuse readiness is false after evidence deletion.
- [ ] Audit Result, Map, and Report remain viewable after evidence deletion; video playback is unavailable.
