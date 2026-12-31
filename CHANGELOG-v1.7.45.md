# v1.7.45 — FASE 2.3 AI Confidence Score

## Changes
- Added a per-finding confidence estimate (0.0–1.0) for Poster, Human, and Shop to the structured AI Review response.
- Confidence is validated and persisted as part of the existing AI review payload; no database migration is required.
- Added confidence display to Visit Investigation visual findings.
- Mock Reviewer emits 0 confidence and does not present it as a real model estimate.
- Confidence is explicitly a qualitative model self-assessment, not a calibrated probability.
- Confidence does not alter PASS/FAIL/REVIEW or any Final Audit rule.

## Preserved
- CV processing, Evidence Selection, Evidence Coverage, frame limits, references, and prompts for existing visual criteria.
- Existing final audit and customer/GPS matching logic.

## Validation
- Pending TypeScript/build validation.
