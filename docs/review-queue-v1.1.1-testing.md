# Review Queue v1.1.1 — Manual Test Matrix

Use a development audit with valid login sessions for Admin, Supervisor, and Auditor.

## 1. Source grouping

- Confirm GPS stop cases appear under **GPS & Geofence**.
- Confirm video cases with compatible GPS/video scope appear under **Video Evidence**.
- Confirm short visit records appear under **Short Visit**.
- Confirm video records blocked by GPS/video date or LEN mismatch appear under **Data Mismatch**.
- Confirm category counts are database-wide counts, not merely the number of rows currently visible on the page.
- Confirm the status filter (Open, Needs Evidence, Decided) combines correctly with the selected source category and search term.

## 2. Scope mismatch safety

- Use an audit whose GPS date and video recording date differ.
- Confirm affected videos appear under Data Mismatch and preserve their original video evidence.
- Confirm the UI explains that source files must be corrected and Final Audit rerun.
- Confirm the decision form is unavailable for Data Mismatch cases.
- As an Admin or Supervisor, call `POST /api/review-cases/:caseId/decision` directly for a scope mismatch case and confirm the API rejects it with HTTP 400.

## 3. Manual decision permissions

- As Admin, record each decision type: Confirmed Violation, Excused, Dismissed, and Needs Evidence.
- As Supervisor, record a decision and confirm reviewer identity/role are recorded.
- As Auditor, confirm the UI is read-only and direct API decision attempts are rejected with HTTP 403.
- Confirm notes shorter than 10 characters and unknown reason codes are rejected.
- Confirm Needs Evidence moves the case to `NEEDS_EVIDENCE` without setting a final `humanDecision`.
- Confirm subsequent decisions append events rather than replacing prior decision history.

## 4. Deduplication and archive lifecycle

- Run Review Queue synchronization twice without changing source artifacts. Confirm no duplicate `(audit_id, subject_type, subject_id)` cases are created.
- Change a source artifact so a previously generated case no longer exists, then synchronize. Confirm the case is marked inactive and a `CASE_SUPERSEDED` event is appended rather than deleting the case.
- Enable **Tampilkan kasus arsip** and confirm the old case can still be opened, but cannot receive a new manual decision.
- Restore the source finding and synchronize. Confirm the same case is reactivated rather than duplicated, and a `CASE_REACTIVATED` event is appended.
- Change the underlying finding/payload and synchronize. Confirm the source fingerprint changes, the case reopens, stale decision fields are cleared, and prior decision events remain visible.
- Temporarily make a source artifact unavailable. Confirm that missing source data alone does not archive cases belonging to that artifact family.

## 5. Regression checks

- Confirm source GPS/AI fields and `final-audit.json` are unchanged by manual decisions.
- Confirm Audit History, Visit Investigation, Map Viewer, video streaming, and PostgreSQL/Redis ports remain unchanged.

## 6. Expected categories for the supplied Kurniawan test artifacts

For the supplied GPS audit dated 21 November 2026 and Final Audit whose 20 video timestamps are dated 2 September 2026, source scope is not compatible. With the current synchronization rules, the expected unique case grouping is:

- GPS & Geofence: 8 cases (non-factory Main Stops requiring attention)
- Short Visit: 13 cases
- Data Mismatch: 20 affected video records
- Video Evidence with compatible scope: 0 cases
- Total: 41 unique active cases

The 20 mismatched video records must not be manually approved as visits. The 8 GPS findings and 13 short candidates may still be inspected as GPS-only evidence, but cannot be linked to those 20 videos.
