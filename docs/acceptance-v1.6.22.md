# Acceptance checklist — v1.6.22

1. A PASS/VALID video can be reassigned to any customer in the active Customer Master.
2. A non-empty reason is required; cancelling the prompt makes no change.
3. The AI match is retained in `aiCustomerMatch`; effective `customerMatch` points to the manually selected customer.
4. Manual assignment includes actor, reason, and timestamp; each change is appended to `customerRelinkHistory`.
5. Updated `final-audit.json` is persisted and an audit event is appended.
6. Final Audit Result, Map Viewer, and Final Audit Report read the effective customer assignment from the same updated final-audit object.
7. Reassigning one video does not alter the final status or visual checks, and other videos for the previous customer remain linked.
8. No CV or AI Evidence Review job is started by relinking.

Full end-to-end verification with a live database and browser is still required.
