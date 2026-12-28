# Final Audit and Investigation Policy — v1.6.13

## Customer visit compliance

- A customer is counted as visited only when at least one video is effectively `VALID` and linked to that customer with Customer Match `PASS`.
- Every Customer Master entry without a valid linked video creates a `CUSTOMER_VISIT` investigation case.
- `INVALID` on a customer-visit case means the customer was not visited and this is a violation.
- `VALID` / dismissed or excused means the non-visit is accepted as a field exception; it remains counted as not visited, but is not counted as a violation.
- For a field-access exception, the reviewer must attach a video evidence ID and enter notes. The API verifies that the evidence video belongs to the same audit.
- If a video is manually confirmed valid and linked to a customer, the corresponding missing-visit case is resolved automatically and an audit event is recorded.

## GPS stop compliance

- Only GPS Stop cases decided `CONFIRMED_VIOLATION` contribute to stop-violation time and penalty.
- A stop outside a customer geofence contributes its full duration.
- A stop at a customer contributes only the excess over its applicable allowance.
- A cluster stop contributes only the excess over the additive allowance already stored in `allowedDurationMinutes` (10 minutes per store, 15 minutes per agent).
- A stop decided `DISMISSED` or `EXCUSED` is excluded from penalty calculation.

## Penalty

Let `T` be the sum of violation minutes across confirmed-invalid GPS Stop findings.

- The first 90 minutes are tolerated.
- Each additional started 30-minute block incurs IDR 5,000.
- `penalty = 0` when `T <= 90`; otherwise `ceil((T - 90) / 30) * 5000`.

Examples: 92 minutes => IDR 5,000; 120 minutes => IDR 5,000; 125 minutes => IDR 10,000.

## Finalization

The report is ready only when all active investigation cases are decided and GPS/video scope compatibility is `MATCH`. System evidence remains preserved; human decisions are stored as separate, auditable outcomes and are used to derive the final report.
