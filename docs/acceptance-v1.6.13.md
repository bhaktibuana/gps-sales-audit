# Acceptance checklist — v1.6.13

## Cluster detail

- Open a GPS Stop cluster with multiple matched customers.
- Verify each customer code, type, name, and allowance appears in the investigation detail without relying on the map.
- Verify a 2-store + 1-agent cluster shows 10 + 10 + 15 = 35 minutes.

## Investigation outcome

- Mark a GPS Stop VALID and verify it is excluded from the invalid-stop list and penalty calculation.
- Mark a GPS Stop INVALID and verify it appears in the invalid-stop list and contributes only the applicable violation minutes.
- Verify the investigation completion badge updates after each decision.

## Missing visit

- Use a customer with no valid linked video; verify one `Kunjungan tanpa video valid` case is created.
- Mark it INVALID; verify it appears as a confirmed unvisited-customer violation.
- Mark it VALID with reason `Kondisi lapangan / antrean toko`; attach a video that belongs to the same audit and add notes; verify the customer remains counted as not visited but is excluded from violation count.
- Try the same field-condition exception without a video; verify the API rejects it.
- Manually correct a video to VALID and link it to a customer that had a missing-visit case; verify that missing-visit case is automatically resolved.

## Final report

- Verify date, sales name, LEN, vehicle, and Audit ID are displayed.
- Verify total customers, valid visits, and unvisited customers.
- Verify invalid video/customer visit list and confirmed-invalid stop list.
- Verify stop penalty examples: 90m = Rp0; 92m = Rp5,000; 120m = Rp5,000; 125m = Rp10,000; 151m = Rp15,000.
- Verify report cannot be issued while any active case is pending or GPS/video scope is not MATCH.
- Verify report becomes available after all active cases are decided.
