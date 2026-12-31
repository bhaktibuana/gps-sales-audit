# v1.7.47 — Video Date Validation & Correction

## GPS date source
Step 3 reads `auditDate` from the active Audit Run created/updated after Step 2. The date is stored on the video batch as `gpsAuditDate` and is the sole comparison date for upload filename validation and OCR timestamp validation. Upload is rejected safely if the active Audit Run has no valid date.

## Upload validation
- Filenames containing a valid `YYYYMMDD` date are compared before extraction. Mismatched entries are recorded in `ignoredEntries` and never written to batch storage or queued for CV.
- Filenames without a parseable date are accepted for OCR fallback.
- Video IDs are assigned only to accepted videos.

## OCR mismatch handling
- Mismatch is shown in Video Processing and blocks AI Review eligibility.
- “Sesuaikan tanggal dengan GPS” changes only the effective `recordingTimestamp`; `originalRecordingTimestamp` is retained.
- “Hapus video” removes the original MP4 and the per-video evidence directory, verifies the targets are gone, then removes the video from the manifest.
- Both actions append an event to the active Audit Run.

## Verification
- TypeScript transpile/syntax check passed for the modified controller, service, types, and React component.
- Full npm build/typecheck could not be completed in this environment because `npm ci` timed out and the dependency tree remained incomplete. Run `npm ci` and `npm run build` in the project build environment before deployment.

## Fix — Copy JPG fallback on HTTP/IP access

- Copy JPG tetap menggunakan Clipboard API pada secure context (HTTPS/localhost).
- Jika browser tidak mendukung clipboard gambar karena aplikasi dibuka melalui HTTP/IP, sistem otomatis membuat dan mengunduh file JPG laporan sebagai fallback.
- Jika penyalinan clipboard gagal karena izin/browser, sistem juga mencoba fallback unduh JPG.
