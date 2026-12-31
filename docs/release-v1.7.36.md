# Release v1.7.36 — Audit History Video Reuse Dual Entry Mode

## Changes
- Audit History video reuse now offers two separate actions: reuse through completed Video Processing, or reuse through completed AI Review.
- Reuse creates a new independent batch manifest for the target audit while preserving the source batch manifest and audit history.
- Video and evidence assets are hard-linked into the new batch directory to avoid re-uploading or duplicating large media files.
- Processing-mode reuse preserves completed Computer Vision results and resets only AI Review state, allowing a fresh AI Review run with the currently configured model.
- AI Review-mode reuse preserves the completed AI Review payload and does not enqueue another AI request.
- Reuse readiness is split into Video Processing readiness and AI Review readiness.

## Safety
- Source batch is never reset or overwritten.
- Source and reused manifests have separate batch IDs.
- Evidence deletion from one batch unlinks that batch's files without deleting the source's hard-linked files.
- Reuse provenance is recorded in the new manifest and the target audit event.

## Validation
- Pending: run workspace typecheck and production builds in an environment with dependencies installed.
