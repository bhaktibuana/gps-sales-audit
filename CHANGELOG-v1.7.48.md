# v1.7.48 — Automatic decision for customers with no nearby video

## Changes
- Differentiate customers with no video evidence inside their customer geofence from customers who have nearby video that is not yet linked/validated.
- When GPS/video scope is verified and customer coordinates are valid, automatically decide the no-nearby-video finding as `DECIDED` / `CONFIRMED_VIOLATION` (INVALID), reason `INSUFFICIENT_EVIDENCE`, note `Tidak ada video kunjungan.`, and no attached field-condition video.
- Keep the finding active and editable in Review Queue under the `Sudah diputuskan` filter.
- Preserve manual decisions during subsequent synchronization unless the material system finding changes.
- Keep nearby-video cases in the existing manual investigation flow.

## Safety conditions
- Automatic decision is not applied if GPS/video scope is not verified, customer coordinates are unavailable, or geofence radius is invalid.
- Nearby video is determined from each final-audit video's actual coordinate and the customer's master coordinate using the configured customer geofence radius (default 50 m).
