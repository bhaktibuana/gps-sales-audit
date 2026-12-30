# v1.7.46 — Reopen Published Audit

## Changes
- Added a controlled `POST /api/audits/:auditId/reopen` action for Admin and Supervisor.
- Published (`FINALIZED`) audits can be reopened to editable `DRAFT` status.
- Reopening clears `completed_at` and records an `AUDIT_REOPENED` event with actor identity and role.
- Investigation UI switches between `Terbitkan Final Audit` and `Buka Kembali untuk Koreksi` according to audit status.
- Re-publication continues to use the existing finalization checks, including unresolved investigation checks and final report artifact presence.

## Preserved
- Existing publication lock behavior remains unchanged until an authorized user reopens the audit.
- Existing investigation decisions, evidence, artifacts, and audit history are retained.
- Only Admin and Supervisor can reopen an audit.

## Validation
- Contracts package build passed.
- Full API/Web build not verified in this environment because workspace dependencies are not installed (`nest: not found`).
