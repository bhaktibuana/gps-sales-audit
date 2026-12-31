# Changelog

## v1.7.47 — Video Date Validation & Correction

- Step 3 now uses the `auditDate` persisted by the active GPS Audit in Step 2 as the single date reference.
- ZIP entries with a parseable `YYYYMMDD` filename date that differs from the GPS date are skipped before extraction and CV queueing; filenames without a parseable date remain eligible.
- OCR timestamps are checked against the same GPS date after processing. Mismatches are held out of AI Review until corrected or deleted.
- Added an explicit GPS-date adjustment that preserves the original OCR timestamp and an explicit delete operation that removes the original video and its evidence directory before removing the manifest entry.
- Added audit events for date adjustments and mismatch deletions. Final Audit continues to consume the effective `recordingTimestamp`.

# v1.7.37

- AI Model Laboratory: selectable reviewer model per AI Review run.
- Per-job model pinning for deterministic queue execution.
- Model pricing catalog for estimated API cost.

## v1.7.34
- Make the navbar environment label configurable through `VITE_APP_ENV` at frontend build time (Development/Production).
- Leave the login username field empty by default.

## 1.7.32

- Redesigned GPS/geofence investigation modal into separate Detail, Form, collapsible History, and Map sections.
- Moved customer relationship editing into the Form card and removed the redundant source-audit footer.
- Preserved GPS detail, decision actions, history events, map, and existing video/visit layouts.

# v1.7.29 — Investigation video history full width

- Moved the video decision-history accordion out of the decision panel and made it a sibling of the detail and form cards.
- The history accordion now spans the full width beneath the two top cards and above the investigation map.
- Kept non-video investigation history and workflows unchanged.

# Changelog

## v1.7.2 — Audit History Pagination Scroll

- After an explicit Previous or Next pagination action in Audit History, smoothly scroll the main content container back to the top.
- The scroll behavior is limited to page navigation; search, filters, sorting, and page-size changes do not trigger it.
- Preserved the v1.7.1 Audit History search, filters, server-side pagination, sorting, and audit-opening behavior.

# Changelog

## v1.7.1 — Audit History UX

- Replaced the Audit History load-more list with a paginated data table.
- Added backend pagination with total-record counts.
- Added server-side search across audit ID, sales, LEN, vehicle, date, and source filenames.
- Added filters for workflow status, audit result, LEN, sales, and date range.
- Added sortable date, sales, LEN, status, and result columns.
- Added page-size options (10, 25, 50, 100), result range indicator, and previous/next controls.
- Kept audit-opening behavior and existing audit processing logic unchanged.

# Changelog

## v1.7.0

### Added
- Added URL-based page routing for Dashboard, Audit History, New Audit, Audit Results, Investigation, Map, Final Audit Report, and Settings.
- Added audit-scoped routes using `/audits/:auditId/...` so an audit can be opened directly by URL.
- Added browser Back/Forward handling and route restoration on refresh/direct navigation.
- Audit History selections now navigate to the selected audit's Results route.

### Notes
- Routing uses the browser History API and the existing Vite SPA fallback; no additional runtime dependency is required.
- The v1.6.40 source baseline remains preserved separately.

# Changelog

## 1.6.38
- AI Evidence Review sekarang memproses seluruh video eligible dalam satu kali perintah, bukan pilot 10 video.
- Keputusan investigasi video yang sudah tersimpan dapat dikoreksi selama audit belum diterbitkan; riwayat keputusan tetap dicatat.
- Menambahkan aksi Terbitkan Final Audit dengan validasi temuan investigasi yang belum selesai.
- Audit berstatus FINALIZED setelah diterbitkan; perubahan metadata, artifact, dan keputusan investigasi dikunci.
- Audit History menampilkan status FINALIZED sebagai Report diterbitkan.


- Investigated video findings now close the linked customer-visit-without-valid-video case for both manual VALID and manual INVALID decisions, provided the customer match is established.
- Video validity remains unchanged: an INVALID video remains INVALID; only the separate visit-presence finding is resolved.
- Final audit report counts a manually investigated INVALID video as an evidenced visit when its customer match is PASS.
- Renamed the investigation category to “Kunjungan tanpa video terhubung” to reflect that remaining cases are customers without a linked, investigated video.

# Changelog

## 1.6.36

- Added an AI coordinate-reading fallback inside the existing AI Evidence Review request, only when the original OCR/GPS extraction has no coordinate.
- The AI inspects only the evidence frames already selected and sent for the normal visual review; no additional frame extraction or separate AI request is performed.
- The fallback returns `FOUND` only for a clearly readable complete latitude/longitude pair with cited evidence frame IDs; otherwise it returns `NOT_FOUND` without guessing.
- When found, the coordinate is saved with source `AI_FRAME_READING` for downstream deterministic GPS/customer matching. Original OCR diagnostics remain unchanged in the video probe.
- Videos with an existing OCR/GPS coordinate return `NOT_REQUESTED` and retain the original coordinate source.


### Video processing and OCR
- Reordered the batch video pipeline so Computer Vision runs before metadata/OCR probing.
- Added an OCR callback inside the CV worker lifecycle. OCR now consumes the exact CV-extracted frame files before the worker cleans them up; normal processing no longer launches a second FFmpeg frame extraction for OCR.
- OCR samples at most 12 temporally distributed CV frames and preserves their original timestamps.
- Reduced per-frame OCR crop/segmentation attempts and added early stopping after three coordinate observations agree within 75 metres.
- If CV fails, the existing probe OCR path remains available as a fallback and can extract its own frames.
- Preserved the existing OCR output fields and attached shared-frame diagnostics (`frame_source`, `frames_available`).

### Validation
- Video-worker Python compileall passed.
- Video-worker unit tests: 30 passed, 3 subtests passed.
- Full real-video CV→OCR benchmark and API TypeScript build were not completed in this environment; performance improvement is not yet claimed.

## [1.6.32] - 2026-12-25

### Performance diagnostics
- Added poster-stage profiling for feature extraction and reference matching, including processed-frame and comparison counts.
- Added end-to-end `/computer-vision` request timings for upload/temp-file writing, CV processing, total request time, and unaccounted overhead.
- Added end-to-end `/probe` timings for upload/temp-file writing, FFprobe, overlay OCR, and total request time.
- Updated video-worker health version to 0.5.4.

### Safety
- Kept poster multi-scale matching, vehicle detection coverage, OCR parsing, and audit decision rules unchanged; this release measures bottlenecks before changing accuracy-sensitive sampling or detector behavior.

### Validation
- Video-worker unit tests: 30 passed, 3 subtests passed.
- Python compileall passed.
- Real-video end-to-end benchmark not run in this environment; compare the new pipeline timing fields on the same two-video batch before claiming a speed improvement.

## [1.6.31] - 2026-12-25

### Performance
- Added staged overlay OCR: common frames first use two likely crop windows and PSM 6/11; the remaining crop windows and PSM modes are used as fallback when coordinate or timestamp is still missing.
- Added OCR attempt count, fallback-frame count, and OCR processing duration to OCR diagnostics.
- Added per-stage computer-vision timings for frame extraction/loading, poster, human, shop, vehicle, and evidence processing.
- Updated video-worker health version to 0.5.3.

### Safety
- OCR fallback coverage remains available for difficult overlays. No coordinate parsing, consensus, or downstream audit decision rules were changed.

### Validation
- Video-worker unit tests: 30 passed.
- Python compileall passed. Real-video benchmark remains required to quantify end-to-end speedup and confirm VID-0002/VID-0007 regression behavior.

## [1.6.30] - 2026-12-25

### Fixed
- OCR coordinate parser now tolerates whitespace inserted immediately after decimal separators.
- OCR output now includes configured sample FPS, frame cap, and duration used, making runtime configuration mismatches diagnosable.
- Video-worker health endpoint reports version 0.5.2.

### Safety
- Parser deliberately does not infer missing latitude signs or reconstruct ambiguous/missing coordinate digits. Unreadable coordinates remain unresolved for downstream GPS-track/customer-master verification.
- Existing OCR consensus and downstream audit rules are unchanged.

### Validation
- Video-worker unit tests: 30 passed.
- Real-video end-to-end validation was not run because the original MP4 test videos are not present in this source package.

## [1.6.29] - 2026-12-25

### Fixed
- Increased default GPS overlay OCR sampling to 3 FPS (up to 90 frames), including Docker Compose defaults so the runtime no longer silently remains at 1 FPS.
- Expanded overlay OCR to six crop windows and Tesseract PSM 6/11/12/13 with autocontrast, contrast, and sharpening preprocessing.
- Kept robust coordinate consensus behavior: majority observations can survive OCR outliers and a single coordinate remains available as an unverified candidate.

### Notes
- Coordinate candidates still require downstream validation against GPS track/customer data; OCR alone does not establish a valid visit.

## [1.6.28] - 2026-12-25

### Fixed
- Strengthened video overlay GPS OCR: six crop regions cover wider/lower overlay layouts, including multi-line address overlays.
- Run Tesseract with both page segmentation modes 6 and 11 per crop so sparse/multi-line overlay text can be recognized.
- Normalize common OCR punctuation substitutions in coordinates (apostrophe/colon decimal marks and `#`/apostrophe longitude sign).
- Continue searching all crop variants even after timestamp detection; coordinate and timestamp may be captured by different crop regions.
- Added regression tests for OCR punctuation substitutions.

# Changelog

## [1.6.27] - 2026-12-25

### Fixed
- Return stored upload, Video Processing + CV, and AI Evidence Review timing data from the video batch status API.
- Show only Video Processing + CV and AI Evidence Review in the process-time panel, including start/end timestamps when available.

## v1.6.26 — OCR Coordinate Consensus Hardening

- Replaced all-observation median selection with a 75 m consensus-cluster selector so OCR outliers cannot drag the accepted coordinate.
- OCR coordinates are no longer promoted to the final GPS extraction result when there is only one observation or when observations do not reach an 80% consensus.
- Preserved per-frame OCR diagnostic text and parse flags, including frames where OCR text exists but coordinate/timestamp parsing fails.
- Added regression tests for majority-with-outlier, fully inconsistent, insufficient, and consistent coordinate observations.

## v1.6.23
- Fixed the internal workspace dependency version for `@gps-audit/contracts`; npm now resolves the local workspace instead of requesting the unpublished package from npm registry.

# Changelog

## 1.6.13 — 22 December 2026

- Added explicit `CUSTOMER_VISIT` findings for every Customer Master entry without a valid, customer-linked video. These cases must be resolved before the audit report can be finalized.
- Customer visit findings can be marked VALID / not a violation or INVALID / violation; field-access exceptions can include a video evidence reference and explanatory notes.
- A video manually confirmed VALID and linked to a customer automatically resolves that customer's missing-visit finding, with an audit-trail event.
- GPS Stop cluster details now list each matched customer, type, and individual time allowance directly in the investigation detail panel.
- Reframed non-video investigation decisions as clear finding outcomes and wired decisions into final reporting and the audit completion counter.
- Rebuilt Final Audit Report with sales/LEN/vehicle metadata, customer visit coverage, invalid visits, confirmed invalid stops, total violation-stop minutes, and tiered penalty calculation.
- Penalty rule: first 90 violation minutes are tolerated; every additional started 30-minute block incurs IDR 5,000.
- Video and GPS investigation decisions are reflected in the final report; system findings and raw evidence remain preserved separately.

## 1.6.12 — 22 December 2026

- Cluster GPS Stop now uses an additive customer allowance: 15 minutes per agent and 10 minutes per store.
- Mixed agent/store clusters are evaluated using the sum of each matched customer's allowance; they no longer receive `REVIEW_MIXED_CUSTOMER_TYPES`.
- GPS Stop investigations are limited to stops outside customer geofences and stops whose duration exceeds the applicable individual or cluster allowance.
- Compliant customer stops and compliant customer clusters are excluded from Investigasi Temuan and treated as valid for stop-compliance purposes.
- Investigation details show the per-customer cluster allowance breakdown.

## v1.6.11 — GPS Gap consolidation into GPS Stop
- GPS gaps of 5 minutes or longer are converted into GPS Stop segments when their endpoints are within the 50 m stop radius, or when either endpoint falls within a customer geofence.
- A GPS Gap interval is converted into GPS Stop when its endpoints are within the 50 m stop radius OR either endpoint is inside a customer geofence. Customer-area gap stops are anchored to the customer-side endpoint.
- Converted GPS Gap intervals are merged with overlapping/nearby GPS Stop segments on the same track; same-customer segments can merge when their time windows overlap or touch the configured merge window. The resulting stop uses the earliest start and latest end time and receives one sequential STOP ID.
- GPS Gap investigation cases and map gap lines are suppressed for intervals converted to GPS Stop, avoiding duplicate stop/gap findings.
- Converted intervals retain LOW GPS confidence and a warning that the elapsed interval includes missing samples; the interval is treated as a stop for investigation workflow, not as proof of a violation.

# Changelog

## v1.6.10 — GPS Stop / GPS Gap classification refinement

- Set GPS Stop clustering radius to 50 meters.
- Reclassify GPS sampling gaps of at least 5 minutes whose endpoint coordinates are within 50 meters as low-confidence inferred GPS Stop findings, not GPS Gap findings.
- Keep gaps with endpoint distance above 50 meters as GPS Gap findings; this remains an indication of missing telemetry, not automatic proof of misconduct.
- Hide same-area inferred stops from GPS Gap map lines and render them as GPS Stop markers, including manual customer relation links.
- Keep inferred stops explicitly marked LOW confidence and require human verification; endpoint proximity alone does not prove continuous stationary activity.


## [1.6.9] - 2026-12-16

### Fixed
- Reuse Previous Audit now normalizes the reused AI Review result against the current GPS audit identity at the exact Final Audit request boundary, while retaining the source LEN ID and source audit/batch provenance.
- Fixed the New Audit video upload workspace grouping and responsive layout.
- Preserved the operator-entered sales name instead of overwriting it with a name parsed from the GPS track.

### Added
- GPS Stop findings include duration-limit exceedances even when the stop is otherwise customer-matched or has linked video evidence.
- Supervisors/Admins can manually associate GPS Stop and GPS Gap findings with a Customer Master record, or explicitly mark them as not related to any customer.
- GPS customer associations are stored as audited manual overrides without modifying source GPS data or automatically deciding the violation status.
- GPS Stop and GPS Gap findings can be manually decided as confirmed violation, excused, or dismissed using the existing investigation decision flow.
- Map Viewer draws a dashed connector from manually associated GPS Stop/GPS Gap locations to the selected customer and reflects manual decision status in map markers/popups.
- Customer selectors for video, GPS Stop, and GPS Gap investigations are searchable using browser suggestions.
- Final Audit Result displays sales name, LEN, vehicle, audit date, and audit ID.
- Audit report uses manual GPS Stop decisions when listing confirmed duration violations.

### Safety
- Original GPS points, system classifications, and raw stop compliance remain unchanged; manual decisions are stored separately with actor, timestamp, notes, and audit events.

## [1.6.8] - 2026-12-16

### Added
- Reuse Previous Audit: pilih batch video dari Audit History untuk audit baru tanpa upload ulang.
- Endpoint pemeriksaan kelayakan reuse yang memvalidasi status Video Processing, status akhir AI Review, serta keberadaan file video dan frame evidence.
- Metadata provider/model AI Review diambil dari hasil per-video yang tersimpan, bukan konfigurasi provider saat ini, sehingga reuse tetap deterministik setelah konfigurasi berubah.
- Audit event `VIDEO_BATCH_REUSED` untuk mencatat audit sumber dan batch yang digunakan.

### Changed
- VideoBatchPanel mendukung mode `reused`, melewati pencocokan LEN ID hanya untuk batch yang telah lolos pemeriksaan reuse.
- Batch reuse tidak menampilkan kontrol untuk menjalankan AI Review ulang atau mengunggah ZIP pengganti.
- Video, metadata, Computer Vision, dan AI Review menggunakan batch sumber yang sama; Final Audit tetap dihitung ulang menggunakan GPS dan Customer Master audit baru.

### Safety
- File dan manifest batch sumber tidak disalin atau dimodifikasi.
- Audit History sumber tetap independen; manual corrections dan hasil Final Audit lama tidak ikut disalin.

## v1.6.7 — Manual Customer Linking

- Added an optional Customer Master selector to manual video review corrections.
- Persisted the selected customer code, type, and name in `manual_overrides.manualCustomerMatch` (JSONB; no database migration required).
- When Customer Match is manually set to PASS and a customer is selected, the effective Final Audit video receives that customer identity so Map Viewer can draw the video-to-customer connector and show the linked customer in its popup.
- If no customer is selected, a manually corrected PASS remains unlinked rather than inventing a customer association.
- Kept original system findings separate from manual corrections and included the manual customer association in the review event audit trail.

## v1.6.6 — Faster Poster Sampling & Audit Identity

- Computer Vision poster sampling defaults to 2 FPS (0.5-second interval), with up to 240 sampled frames; longer clips adapt the effective FPS to respect the cap. OCR remains independently sampled at 1 FPS.
- New audit setup captures sales name, LEN label, and vehicle identity. The system generates a unique Audit ID and reuses it as the internal GPS/video batch linkage key; users no longer type a LEN ID.
- Added persistent `len_name` and `vehicle_name` columns with safe `ADD COLUMN IF NOT EXISTS` schema upgrades. Existing audit records remain compatible.
- Updated audit history labels and video upload messaging to distinguish operational LEN from generated Audit ID.

## v1.6.5 — Easier Poster Detection

- Increase default Computer Vision sampling from 1 FPS to 2 FPS (up to 48 frames) so short poster appearances are less likely to be missed.
- Relax the single-frame strong-match threshold while retaining minimum feature count, geometric consistency, visible area, appearance correlation, and vehicle-overlap protection.
- Preserve higher-resolution, higher-quality JPEG evidence frames (up to 1280px / quality 86) so GPT Vision can inspect small posters and logos more reliably.
- Keep official-reference matching independent for `banner_pb`, `poster_pb`, and `poster_pl`; this change does not automatically turn uncertain placement or vehicle branding into a qualifying shop poster.

## v1.6.3
- Final Audit auto VALID now depends only on Poster PASS, Shop PASS, and Customer Match PASS.
- Human PASS/REVIEW/FAIL is diagnostic only and never gates VALID/INVALID.
- GPS stop-match REVIEW is retained as diagnostic and no longer blocks VALID when the three required criteria pass.

# Changelog

## 1.5.1
- Poster references with exceptionally strong single-frame geometric and appearance evidence can now be marked DETECTED without requiring a second sampled frame.
- Weak single-frame candidates remain REVIEW. Vehicle-overlap protection remains mandatory and is applied after poster matching.
- Added regression coverage for strong single-frame poster matches.

# Changelog

## v1.5.0
- Improve poster matching with CLAHE preprocessing to better handle uneven lighting and low-contrast frames.
- Add 1.5x multi-scale frame feature extraction to improve matching of small or distant posters.
- Keep one strongest match per reference per timestamp so multi-scale passes cannot inflate repeated-frame evidence.
- Preserve existing vehicle-overlap guard and REVIEW behavior for single-frame candidates.
- Add oblique-perspective poster regression test using the official Putra Langit reference.


## v1.4.9
- Fix critical OCR recording timestamp selection: use majority date consensus and sampled-frame timeline continuity instead of selecting the minimum OCR timestamp.
- Isolate single-frame date OCR errors as outliers; expose timestamp selection diagnostics and per-frame OCR confidence.
- If OCR has insufficient consensus, fall back to container metadata rather than trusting a conflicting single-frame OCR date.


## v1.4.8
- Fix: review-case fingerprint no longer includes system reason text. Reason/payload refreshes and manual override-derived wording cannot reopen a human-decided case; only a change in the system status reopens it.

- Separate immutable system finding status from human final decision.
- A human VALID or INVALID decision closes the investigation case and removes it from the active queue.
- Review-case synchronization preserves human-closed cases when the underlying system finding fingerprint is unchanged; materially changed system findings reopen the case.

# Changelog

## 1.4.6
- Fix: review-case synchronization fingerprints only material finding fields; evidence payload refreshes no longer reset recorded human decisions to OPEN.
- Preserve manual criteria and supervisor decision across page reload and repeated audit synchronization unless the system finding itself changes.

## 1.4.4
- GPS anomaly navigation now prioritizes GPS-gap endpoints over the case subject ID, waits for Map Viewer layout readiness, zooms directly to the gap, and opens its highlighted popup.
- Added Google Maps links for both GPS-gap boundary points in map popups.
- GPS gaps with both boundary samples inside the 100 m factory geofence are excluded from investigation candidates and map anomaly display.

# Changelog

## 1.4.3
- GPS anomaly cases display VALID / INVALID / REVIEW based on recorded human decisions.
- GPS gap cases include the nearest customer and map navigation highlights both endpoints and the gap segment.
- Final report omits visits still under review and lists only GPS anomalies confirmed INVALID.

# Changelog

## v1.4.2
- GPS gap minimal 5 menit ditampilkan di Map Viewer dengan garis putus-putus dan dua marker: titik GPS terakhir sebelum gap serta titik pertama setelah GPS kembali.
- Audit History dan Final Audit Result menggunakan status progres In Progress / Completed berdasarkan kasus investigasi aktif yang belum diputuskan.
- Final Audit Report dapat diterbitkan setelah seluruh kasus investigasi ditangani; hasil sistem REVIEW tidak otomatis menghalangi laporan bila kasus terkait sudah diputuskan.

## 1.4.1
- Perapihan seluruh native select controls dengan panah konsisten, ruang kanan, border, focus ring, dan option styling.
- GPS gap di bawah 5 menit tidak lagi dibuat sebagai temuan investigasi; ambang minimum menjadi 300 detik.
- Temuan jeda GPS dari Investigasi Temuan dapat membuka Map Viewer dan memusatkan peta ke koordinat anomali.
- Semua perpindahan halaman mengembalikan scroll halaman ke posisi atas; navigasi fokus peta tetap ditangani Map Viewer.
- Alasan koreksi dan catatan keputusan menjadi opsional di frontend dan backend.
- Dropdown koreksi kriteria menggunakan hasil sistem sebagai nilai awal, dengan opsi PASS/FAIL/REVIEW.
- Audit Results menampilkan ringkasan anomali GPS dari track, termasuk gap >=5 menit, koordinat berulang, akurasi rendah, mock-location flag, dan lonjakan koordinat.


- Memperbaiki interaksi marker video dengan pane khusus yang interaktif, z-index di atas marker pelanggan, dan event click yang menghentikan bubbling ke peta.
- Menambahkan Final Audit Report per audit terpilih, dengan ringkasan valid/invalid/review, daftar kunjungan invalid, temuan review, jeda GPS, pelanggaran durasi, dan opsi cetak / simpan PDF melalui browser. Penerbitan dinonaktifkan selama masih ada kasus investigasi terbuka atau video REVIEW.
- Menambahkan temuan investigasi GPS untuk jeda sampel di atas 60 detik (jeda di atas 240 detik ditandai prioritas tinggi), koordinat berulang/frozen, mock location yang ditandai sumber, lonjakan kecepatan antar-sampel di atas 45 m/s, dan horizontal accuracy di atas 100 meter.
- Temuan anomali GPS menyertakan waktu, track, koordinat, metrik, dan alasan. Semuanya harus ditinjau manusia; anomali tidak otomatis dinyatakan sebagai kecurangan.
- Memperluas siklus arsip kasus agar temuan anomali GPS lama diarsipkan ketika tidak lagi muncul pada sinkronisasi audit.

## v1.3.2 — Investigation UX & Reliable Manual Corrections

- Investigasi Temuan hanya memuat kasus dari audit yang sedang dipilih; tanpa audit aktif tampil keadaan kosong dengan ajakan memulai audit atau membuka histori.
- Daftar investigasi default hanya menampilkan kasus OPEN; kasus yang sudah dikoreksi dan diputuskan keluar dari antrean aktif, tetap tersedia melalui filter status.
- Koreksi manual dibatasi ke Poster, Human, Shop, dan Customer Match. Coordinate Quality serta GPS Stop Match ditampilkan sebagai informasi sistem yang tidak dapat diubah user.
- Status penyelesaian kasus ditentukan dari empat kriteria yang dapat diverifikasi user.
- Tombol dari temuan video membuka Map Viewer dan memusatkan peta pada marker video terkait.
- Marker video pada Map Viewer dapat dipilih untuk membuka detail video, koordinat, customer match, dan bukti terkait.
- Penyimpanan koreksi menunggu pembaruan Final Audit dan refresh antrean selesai agar status tidak tampak stale.

# Changelog

## v1.3.1 — Video-First Auto Pass & Remove Short-Visit Findings
- Menghapus Short Visit Candidate dari temuan investigasi; aktivitas singkat di bawah ambang stop KMZ diabaikan sebagai noise.
- Kunjungan Auto Pass jika scope cocok, Poster/Human/Shop PASS, dan Customer Match PASS.
- Coordinate Quality tetap disimpan sebagai metadata diagnostik, tetapi tidak memblokir Auto Pass ketika Customer Match sudah PASS.
- Durasi KMZ yang tidak tersedia tidak memblokir Auto Pass.
- Jika stop KMZ yang cocok secara eksplisit menunjukkan `TIME_EXCEEDED`, hasil menjadi REVIEW untuk investigasi manual.
- Durasi maksimal tetap 15 menit untuk agen A/S/WS dan 10 menit untuk toko.


## v1.3.0 — Unified Investigation & Manual Criteria Corrections
- Menggabungkan Review Queue ke satu workspace Investigasi Temuan per batch audit.
- Menyediakan koreksi manual per kriteria video: Poster, Human, Shop, Coordinate Quality, Customer Match, dan GPS Stop Match.
- Koreksi manual disimpan terpisah dari hasil sistem, disertai alasan, identitas pemeriksa, waktu, dan event audit trail.
- Hasil Final Audit di workspace diperbarui dari Effective Result setelah koreksi disimpan.
- Scope mismatch tetap tidak dapat di-override.
- Redis tetap menggunakan port 6379.


## v1.2.1 — Video-Based Visit Matching & Redis Port

- Added `VIDEO_LOCATION` as an independent visit-match source: when all required visual checks pass, coordinate quality passes, and the video coordinate matches exactly one customer within the configured geofence, `gpsStopMatch.status` becomes `PASS` even when KMZ has no detected stop.
- Preserved `KMZ_STOP` matching as a separate source. Visit matching no longer depends on the KMZ minimum stop duration; the 3-minute threshold remains only for classifying KMZ stop candidates versus main stops.
- Added separate Final Audit summary counters for all matched visits, video-location matches, and actual KMZ stop links.
- Updated Map Viewer, Visit Investigation, Review Queue, and Final Audit table labels to distinguish video-location matches from KMZ stop links.
- Changed Redis host port mapping and default `REDIS_URL` from 6380 to 6379.

## v1.2.0 — Real AI Review Pilot & Cost Tracking

- Enabled the existing OpenAI Responses API reviewer with `gpt-6-luna` as the default model when OpenAI mode is selected and no model override is provided.
- Added a 10-video pilot limit and an explicit action to continue with all remaining videos after the pilot.
- Reduced per-video evidence payload to five selected visit frames by default (configurable up to eight); official poster reference images use low detail while visit evidence remains high detail.
- Recorded API-reported input/output token counts and estimated GPT-6 Luna cost per video and per batch.
- Kept Mock as the default provider; Mock-generated video rows are excluded from the operational Review Queue when GPS/video scope matches. Scope mismatches remain blockers.
- Added pilot configuration and acceptance checks to README.

## v1.1.1 — Review Queue Grouping & Case Lifecycle

- Grouped Review Queue by source: GPS & Geofence, Video Evidence, Short Visit, and Data Mismatch.
- Added server-side category filtering and database-wide queue summaries by category and human-review status.
- Added an explicit archive toggle for superseded cases; cases no longer present after a successful artifact sync are archived instead of duplicated or deleted.
- Added case reactivation and source-change events while preserving prior decision history; changed source fingerprints reopen the case for a fresh decision.
- Consolidated duplicate candidates by audit, subject type, and subject ID before synchronization; the database unique key remains the final duplicate guard.
- Added protection against manually approving archived cases and source-scope mismatches. Date/LEN mismatches must be corrected in source data and re-audited, not overridden by a manual approval.
- Added clear UI messaging for system finding vs human-review status and source-mismatch blockers.

## v1.1.0 — Human Review & Approval Workflow

- Added Admin, Supervisor, and Auditor roles with initial Admin bootstrap from `.env`.
- Added salted scrypt password hashes and expiring bearer sessions stored as token hashes in PostgreSQL.
- Added admin-only User Management: create accounts, change role, and deactivate/reactivate accounts without deleting attribution history.
- Added automatic review-case generation after Final Audit and synchronization when reopening older audits.
- Added Review Queue for GPS stop findings, short-visit candidates, and video findings requiring human attention.
- Added Supervisor/Admin decisions: confirmed violation, excused/waived, dismissed, and needs evidence. Decisions require a reason code and explanatory notes.
- Kept system findings separate from human decisions; added source fingerprints so changed system findings reopen cases instead of silently inheriting outdated decisions.
- Added append-only decision history with reviewer identity, role, reason, notes, previous/new decision, and timestamp.
- Added login dialog, active-account indicator, Review Queue navigation, and User Management settings UI.
- Added documentation for initial admin configuration and the current security scope.


- Moved Audit History directly below Overview in the primary sidebar navigation for faster access to saved audits.

## v1.0.0 — Visit Investigation & Evidence Timeline

- Added a dedicated Visit Investigation workspace for GPS stops, customer clusters, short visit candidates, outside-area stops, factory stops, and standalone video evidence.
- Added chronology combining GPS stop timestamps, video recording, video processing, AI review, and Final Audit generation where source timestamps are available.
- Added video playback, location/source details, Google Maps links, coordinate quality, visual finding summaries, and evidence-frame references.
- Linked video evidence to a GPS stop only when Final Audit explicitly reports a successful GPS stop match and source scope compatibility is MATCH.
- Preserved SIMULATED and scope mismatch warnings; simulated visual findings remain REVIEW and mismatched sources remain separate.
- Restored video-processing and video-validation artifacts when reopening an audit from Audit History.
- Local service ports: PostgreSQL host 5433 and Redis host 6379.
- Final Audit accepts a fully validated video with verified customer-geofence coordinates as visit evidence even when KMZ does not produce a minimum-duration stop. KMZ stop matching remains available as a separate evidence source.


## v0.9.1 — Fixed Navigation & Collapsible Sidebar

- Fixed the left navigation sidebar to the viewport so it remains stationary while the main content scrolls.
- Fixed the top navigation bar and made it align with the active sidebar width.
- Added an accessible collapse/expand control with tooltips and icon-only navigation when collapsed.
- Added an independently scrollable main content region; sidebar navigation remains available throughout long pages.
- Improved small-screen behavior: the sidebar becomes a compact icon rail and expands over the content when requested.
- Kept the Docker PostgreSQL host port at 5433 to avoid conflicts with a local macOS PostgreSQL service; the container port remains 5432.

## v0.9.0 — Persistent Audit & History

- Added PostgreSQL-backed audit records with automatic schema initialization (`audit_runs`, `audit_artifacts`, and `audit_events`).
- Added local JSON artifact storage under `storage/audits/<AUDIT-ID>/artifacts/`, including GPS Track, Customer Master, GPS Audit, video processing, Computer Vision, video validation, and Final Audit results.
- Linked persisted audit records to existing Video Batch IDs; original video, manifest, and evidence-frame storage remains under `storage/video-batches/`.
- Added Audit History endpoints for create, search/list with offset pagination, detail, metadata updates, artifact save/recovery/deletion, and event logging.
- Added Audit History UI with server-side search, load-more pagination, status/decision labels, reopen flow, and restoration of draft, GPS-completed, and finalized audit data.
- Workflow now saves both imported source artifacts even when one source file is replaced after an earlier run.
- Final Audit artifacts and decisions are invalidated when GPS analysis is rerun, LEN scope is edited, or a new Video Batch replaces the prior batch, preventing stale results from reappearing in history.
- Added PostgreSQL startup instructions, schema SQL, storage/backup guidance, and versioned the app to 0.9.0.

## v0.8.3 — Map search coverage and accessibility

- Replaced the store-only search with a global map search across customers (agents and stores), video coordinates, GPS stops, short-visit candidates, the factory, and all raw GPS Track points.
- Search selection reveals the corresponding layer, focuses the map, and opens location details; raw route points use a temporary highlighted marker and detail panel.
- Customer IDs are displayed as `[code][type]` (for example, `BJ0478T`) without changing source JSON fields.
- Geofence circles, route polylines, and match connectors no longer capture pointer events intended for location markers.
- Increased dense helper text and map/audit typography, and improved spacing around Audit Results actions.
- Map Viewer now surfaces the actual scope mismatch reason instead of a generic warning.

## v0.8.2 — Fix Fetch/Express Response type collision

- Aliased the Express response type as `ExpressResponse` for the NestJS streaming route.
- Typed the Video Worker `fetch()` result as `globalThis.Response`, restoring access to Fetch API members (`json()`, `ok`, and numeric `status`).
- No runtime behavior or API contract changed; this fixes the TypeScript compilation errors in `videos.controller.ts`.


## v0.8.1 — Map usability and video playback

- Increased the visible video queue height so more video rows can be inspected without repeated scrolling.
- Refined spacing, padding, and responsive layout in the Final Audit Result card.
- Added a store search field to Map Viewer with map focus and customer detail selection.
- Added a secure batch/video lookup and HTTP byte-range streaming endpoint for original video playback from the video-location detail panel.


## v0.8.0 — Guided Audit & Investigation Experience

- Reworked New Audit into a guided five-step workflow: source import, GPS Audit, video ZIP processing, AI Evidence Review, and Final Audit.
- Moved the LEN ID into the source-preparation stage and reused the same value for GPS Audit and video batch submission.
- Separated video ZIP processing from AI Evidence Review with distinct next actions and readiness checks.
- Added progress indicators, stage-specific instructions, validation summaries, and contextual continuation controls.
- Integrated Final Audit video coordinates into Map Viewer as a separate Actual Visit Location layer.
- Added customer/video coordinate connectors only when GPS and video scope compatibility is verified and a customer match is confirmed.
- Added customer and video marker status colors, map layer toggles, coordinate/source detail panels, and Google Maps links.
- Preserved backend processing and audit rules; this release focuses on frontend UX and investigation views.

## v0.7.0 — Audit Dashboard, Interactive Map & Source Compatibility Guard

- Added dashboard KPI for GPS points, customer master, stop counts, and video batch/final audit status.
- Added interactive Leaflet Map Viewer with OpenStreetMap tiles, GPS route polyline, customer markers, stop markers, short-stop candidates, factory marker/geofence, and layer visibility controls.
- Route polyline is sampled to a maximum of approximately 2,200 positions in the browser to reduce rendering load while the source GPS JSON remains unchanged.
- Added optional GPS LEN ID input and retained the video batch LEN ID for strict source identity checks.
- Final Audit now requires both GPS date/video recording dates and GPS/video LEN IDs to match before any customer, GPS stop, or missing-video linking is attempted.
- Date/LEN mismatch or unverified identity forces `REVIEW`; customer-stop-without-video is not computed for incompatible source files.
- Nearest customer outside the geofence or an ambiguous customer is now reported as `nearestCustomerCandidate`, not as a successful customer match.
- Updated README with the new workflow, validation behavior, and external map dependencies.

## v0.6.0 — Mock Evidence Reviewer & Final Audit Engine

- Added `AI_PROVIDER=mock` as the free, safe default. No OpenAI API key is required and no external API call is made in mock mode.
- Mock Reviewer is explicitly labeled `SIMULATED`; it does not inspect image content and cannot produce visual PASS/FAIL outcomes.
- Final Audit Engine combines `gps-audit.json` and `video-validation.json`, including deterministic customer geofence and timestamp-to-GPS-stop matching.
- Added OCR coordinate quality gate: overlay coordinates with outliers, fewer than three inliers, or incomplete consistency metadata are `REVIEW`.
- Added per-customer matching for clustered GPS stops, so a video for one nearby customer does not count as evidence for every customer in the cluster.
- Final Audit is locked to `REVIEW` when any batch is marked simulated; unfinished reviewer jobs are rejected.
- Added JSON download and Final Audit summary panel in Audit Runs.
- Removed the implicit OpenAI model-name default; OpenAI mode now requires the operator to set an available vision model explicitly.


## v0.5.0 — GPT Evidence Reviewer

- Added OpenAI Responses API integration using server-side `OPENAI_API_KEY`; the key is never exposed to the React frontend.
- Added one BullMQ GPT review job per video with retry, concurrency and rate limiting.
- GPT receives Computer Vision JSON, up to eight selected JPEG evidence frames, and the three official PB/PL poster reference images; the original MP4 is never sent.
- Added strict Structured Outputs JSON Schema for poster, human, and shop findings with `PASS`, `FAIL`, `REVIEW`, evidence frame IDs, visual signals, and explanations.
- Added explicit rules to reject vehicle livery, logos/stickers on vehicles, screen images, and loose printed images as qualifying shop poster evidence.
- GPT does not decide location or geofence; result records `locationCheck: NOT_EVALUATED`.
- Minimized GPT request data: no LEN ID, customer identity, original filename, recording timestamp, or GPS coordinates are sent.
- Added application-side consistency guards: poster PASS requires an official reference, `STORE_FIXTURE` placement, and cited evidence; human/shop PASS require corresponding positive signals and cited frames.
- Added `video-validation.json` download and per-video GPT review progress in the dashboard.
- Added context frame selection to reach 5–8 frames for videos long enough while preserving detector evidence.
- Updated UI messaging: Places365 is optional; GPT Vision can review shop context from selected frames.
- Updated project version to 0.5.0.

## v0.4.3

- Improved independent poster matching and readable dashboard typography.

## 0.4.3 - Poster Multi-Reference Fix & Typography Readability

- Keep independent results for `banner_pb`, `poster_pb`, and `poster_pl`; a stronger vehicle-branding match no longer suppresses a genuine poster candidate elsewhere in the same video.
- Confirmed poster feature matching on the supplied `TimeVideo_20260902_111856.mp4`: `poster_pl` is matched at 2.00s and 3.00s; banner candidates remain isolated at 6.00s.
- Preserve secondary poster candidates and their vehicle-context reason in the API/dashboard output.
- Increase dashboard typography from the prior 8–11px micro-text scale to a more readable scale (base 15px; supporting text generally 12–14px).
- Add responsive typography adjustments for mobile and larger evidence thumbnails.
- Run Python regression suite: 17 tests passed.

## 0.4.2 - Multi-reference Poster Evaluation

- Fixed a poster-selection bug where the highest-scoring reference in one frame suppressed other official references found elsewhere in the same video.
- Evaluate `banner_pb`, `poster_pb`, and `poster_pl` independently, then apply vehicle-context checks independently to each candidate.
- A genuine multi-frame shop poster can now remain `DETECTED` even when another reference matches a truck livery and is separately marked `REVIEW / REJECTED_VEHICLE_SURFACE`.
- Preserve per-reference status, timestamps, confidence, context result, and reason in `cv-detection.json`.
- Evidence frames now retain both accepted poster evidence and rejected vehicle-branding candidates.
- Dashboard shows secondary poster candidates and their vehicle-context reasons.
- Added regression test reproducing the supplied video pattern: a real `poster_pl` on a shop wall plus a stronger `banner_pb` match on a truck.

## 0.4.1 - Poster Context Guard / Vehicle Livery False-Positive Fix

- Changed SIFT behavior so a poster candidate detected in only one sampled frame remains `REVIEW`, not `DETECTED`.
- Added optional OpenCV Zoo YOLOX-S COCO vehicle detector for car, motorcycle, bus, and truck context.
- Added overlap guard: when a poster candidate bounding box overlaps a detected vehicle by the configured threshold, it is marked `REVIEW` with `POSTER_CANDIDATE_OVERLAPS_VEHICLE`; it is not accepted as shop-poster evidence.
- When the vehicle detector is unavailable or errors, poster candidates are conservatively downgraded to `REVIEW`.
- Added candidate timestamps and visible bounding boxes to preserve diagnostic evidence without presenting it as accepted poster proof.
- Added dashboard notices and per-video context reason for missing vehicle model / vehicle overlap.
- Added model downloader option `--vehicle-only` and SHA-256 validation for the official OpenCV Zoo YOLOX-S ONNX model.
- Added regression tests for vehicle overlap, model-unavailable downgrade, single-frame candidate downgrade, and visible-box overlap.

## 0.4.0 - Computer Vision Evidence Detection

- Added poster/banner reference matching for `banner_pb`, `poster_pb`, and `poster_pl` using SIFT, homography geometry, and warped appearance correlation.
- Added synthetic regression coverage for all three official poster references and blank-frame rejection.
- Added optional OpenCV Zoo MediaPipe ONNX person detection; HOG remains a diagnostic-only fallback and never returns a definitive PASS.
- Added optional Places365 GoogLeNet scene classification as a shop-environment hint.
- Fixed Places365 category parsing to remove the official alphabetical path prefix (for example `/g/general_store/indoor` becomes `general_store/indoor`).
- Added model availability guidance in the Video Visit Batch UI.
- Persisted selected visual evidence frames and exposed `cv-detection.json`.
- Added model download script and third-party notices; model weights are downloaded explicitly and are not bundled.
- Fixed API response typing for evidence thumbnails and filename validation for combined evidence categories.
- Added explicit Places365 category-path parsing regression tests and fallback-state diagnostics.

## 0.3.0 - Video ZIP Orchestrator

- Added ZIP batch upload with disk-based temporary upload handling (up to 2 GB).
- Added streaming ZIP extraction using yauzl; rejects unsafe paths, absolute paths, symbolic links, oversized files, excessive entries, and excessive extracted size (checked against actual decompressed bytes).
- Added BullMQ/Redis queue with one independent job per video, configurable concurrency, and up to two attempts with exponential backoff.
- Added NestJS endpoints for batch creation, recent batch listing, status polling, and `video-processing.json` result retrieval.
- Added Python Video Worker dispatch using the FFprobe + OCR `/probe` endpoint.
- Added per-video manifest state and local storage under the monorepo `storage/video-batches/` directory.
- Added React Video Visit Batch panel with LEN ID, ZIP input, polling progress, per-video status, coordinate preview, and JSON download.
- Added root `.env` loading before environment-dependent API providers are imported.
- Resolved relative `APP_DATA_DIR` from the monorepo root.
- Added bounded Redis reconnect behavior and consistent failure status if job enqueueing fails.

## 0.2.0 - GPS Audit Engine

- Added deterministic GPS stop detection, customer geofence matching, duration compliance, factory-zone handling, short candidates, and GPS-quality indicators.
- Added self-contained `gps-audit.json` output.
- Preserved Geo Tracker track metadata arrays during KMZ parsing.

## 0.1.3 - Video Metadata and OCR

- Added FFprobe metadata extraction and fallback coordinate/timestamp OCR via FFmpeg and Tesseract.
- Added per-frame OCR observations and coordinate/timestamp consistency checks.

## 0.1.2 - ESM and TypeScript compatibility

- Migrated NestJS API workspace to native ESM and NodeNext TypeScript settings.
- Added ExcelJS Buffer typing compatibility bridge.

## 0.1.1 - Dependency compatibility

- Updated TypeScript to 6 for NestJS 12 schematics compatibility.


## v1.4.5
- Unified video investigation inputs into Poster, Human, Shop, Customer Match (PASS/FAIL), final visit decision (VALID/INVALID), and optional reason.
- Supervisor final decision now directly determines effective visit status, even when one or more criteria are FAIL (for example, a legitimate additional customer).
- Strengthened Map Viewer anomaly focus: wait for Leaflet readiness/layout, use animated focus to the target or GPS-gap bounds, and open the anomaly popup after map movement.

## v1.6.0 — Investigation workspace and ignored findings

- Investigasi Temuan now orders VIDEO findings by ascending numeric video ID (VID-0001 first), followed by non-video findings.
- Embedded the Map Viewer in the investigation workspace so selected evidence and geospatial context can be reviewed together.
- Added an explicit IGNORED finding decision for video cases, with reasons for wrong upload / another LEN and non-visit media such as promotion or camera testing.
- Ignored video cases are archived in the review-case audit trail and removed from the active Final Audit video list and its counts. Original video files and source evidence remain stored.
- Scope-mismatch video cases may be ignored when they are the wrong upload; they still cannot be manually approved as valid/invalid.


## v1.6.1 — Investigation map focus and workspace polish

- Fixed first-open investigation selection to follow the sorted finding list (VID-0001 first).
- Map focus now immediately selects/opens the matching video marker, zooms to the location, and scrolls the integrated map into view.
- Removed delayed map invalidation and double animation-frame focus scheduling.
- Reduced map startup work by simplifying GPS route polylines to a bounded sample while retaining GPS-gap segmentation.
- Simplified Audit Results actions: removed redundant JSON download and duplicate investigation buttons; retained the relevant Final Audit action and one investigation entry point.


## v1.6.2 — Decisive AI evidence review and mandatory validity criteria

- Strengthened the visual reviewer decision policy: one clear evidence frame is sufficient for PASS; REVIEW is reserved for genuinely indeterminate evidence rather than cautious uncertainty.
- Added explicit category guidance for Human, Poster, and Shop to reduce unnecessary manual-review cases while preserving evidence-frame citations and anti-false-positive guards.
- Increased the default maximum selected evidence frames from 5 to 8 per video (still configurable up to 8).
- Made all four automatic validity criteria explicit and mandatory: Poster PASS, Human PASS, Shop PASS, and Customer Match PASS. A non-PASS Human result can never be compensated for by the other three criteria.
- Added per-video `validityCriteria` diagnostics, including `autoPassEligible`, so the Final Audit explains exactly which mandatory gate is not satisfied.


## v1.6.14 — Final Audit Report layout and PDF print fixes

- Redesigned the Final Audit Report layout with responsive metadata/KPI grids, controlled widths, readable section hierarchy, and wrapping table cells.
- Removed the duplicate report action: only one `Cetak / Simpan PDF` button remains because the app uses the browser print dialog for PDF output.
- Reworked print CSS for A4 portrait output, hiding application navigation and controls, allowing report content to paginate, and preventing wide tables from overflowing page boundaries.
- Formatted audit dates and all report timestamps using Indonesian (`id-ID`) locale and Asia/Jakarta timezone.
- No audit calculation or business-rule changes.


## v1.6.15
- Fixed the internal `@gps-audit/contracts` workspace dependency version so npm links the local package instead of attempting to fetch `@gps-audit/contracts@1.0.0` from the public npm registry.

## 1.6.16
- Reordered Final Audit Report metadata and separated audit date from visit date (audit creation date vs GPS visit date).
- Removed the final conclusion section and reordered audit summary metrics.
- Removed recorded stop duration from the stop recap.
- Counted only confirmed missing-visit violations in the not-visited total/list; excluded cases are not listed as unvisited.
- Added Copy JPG and Download JSON report actions.


## v1.6.17
- Copy JPG now copies the report image to the clipboard only; it no longer falls back to downloading a file.
- Refined Final Audit Report wording, capitalization, and minimum text sizes.
- Reduced the audit summary to Total Pelanggan, Tidak Dikunjungi, and Kunjungan Tidak Valid.
- Removed explanatory paragraphs from sections 2 and 3.
- Updated section 3 and 4 table headings, status wording, and column order.


## v1.6.18
- Fixed the internal `@gps-audit/contracts` workspace dependency version so it matches the local contracts package and is resolved by npm workspaces instead of the public npm registry.


## v1.6.19
- Memadatkan format tanggal dan periode tracking; jika tanggal awal dan akhir sama, tanggal hanya ditampilkan sekali.
- Mengganti judul rekap dan daftar pemberhentian menjadi Rekap Pelanggaran Waktu dan Daftar Pelanggaran Waktu.
- Menggabungkan GPS Gap yang diputuskan sebagai pelanggaran ke daftar pelanggaran waktu serta memasukkan durasinya ke total waktu pelanggaran dan perhitungan penalti.
- Menghapus bagian Finalisasi dari dokumen laporan.


## v1.6.20

- Fixed Copy JPG clipboard action: render report as PNG for broad Async Clipboard API compatibility.
- Start clipboard write during the user click and pass the image blob promise directly to ClipboardItem to preserve transient user activation.
- Improved clipboard availability and permission error messages.


## v1.6.21

- Changed customer-area stop violation accounting: 10-minute store and 15-minute agent limits (or the applicable cluster allowance) are thresholds only. When actual stop duration exceeds the threshold, the full actual duration is counted toward the 90-minute tolerance and penalty; at or below the threshold, zero minutes are counted. Stops outside customer areas continue to count their full actual duration when confirmed as violations.


## v1.6.22
- Added manual customer relinking for every Final Audit video, including PASS/VALID videos.
- Preserves the original AI customer match separately as `aiCustomerMatch`; stores the effective manual assignment, reason, actor, timestamp, and per-video relink history.
- Persists the updated `final-audit.json` artifact and appends an audit event.
- Final Audit Result, Map Viewer, and Final Audit Report consume the updated effective `customerMatch` from the same final-audit state; no CV or AI Review rerun is required.


## 1.6.24
- Final Audit Report: kolom "Stop / Temuan" diganti menjadi "Temuan" pada bagian 5.
- Menghapus kolom "Durasi aktual" dari daftar pelanggaran waktu; kolom batas, waktu pelanggaran, periode, dan keputusan tetap ditampilkan.


## v1.6.25 — Evidence Lifecycle & Processing Duration

- Added upload start/completion timestamps and upload duration to video batch manifests.
- Added end-to-end Video Processing + Computer Vision duration.
- Added AI Evidence Review start/completion timestamps and duration.
- Added guarded evidence deletion endpoint: requires a FINALIZED audit, zero active unresolved investigations, and no other audit referencing the batch.
- Evidence deletion removes original video files and stored frame files while retaining manifests, CV/AI results, and audit records.
- Added evidence availability indicator to Audit History and a guarded Hapus Evidence action in the video batch panel.
- Recorded evidence deletion as an audit event.

## v1.7.25 — Investigation modal visual refinement
- Redesigned the investigation detail modal shell with a wider, controlled viewport and cleaner header/content separation.
- Increased backdrop stacking priority so it covers the application navigation and sidebar, with a stronger dim/blur treatment.
- Moved scrolling into the modal content area while keeping the header stable.
- Improved spacing, card surfaces, video sizing, evidence facts, visual checks, and mobile layout.
- No audit decision rules, API contracts, database schema, or persistence behavior changed.

## 1.7.31
- Tombol "Lihat lokasi di Map Viewer" kini mengisi kolom pencarian peta dengan video terkait dan memilih titik melalui perilaku pencarian peta yang sama.
- Navigasi dari detail video ke peta menggunakan scroll posisi awal section agar peta tidak terlewati.

## v1.7.32 — Customer visit investigation layout
- Reorganized CUSTOMER_VISIT investigation details into a single left-side detail card.
- Placed the investigation decision form in a separate right-side card.
- Moved decision history into a full-width collapsed card below the detail/form row.
- Kept the investigation map full-width beneath history and preserved existing behavior.
- Responsive layouts stack detail and form cards on narrower screens.

## [1.7.36] - 2026-12-29
### Added
- Dual-action Audit History video reuse: reuse through completed Video Processing to run a fresh AI Review, or reuse through completed AI Review with its saved result.
- Independent reuse batch manifests with hard-linked source video/evidence assets, preserving source audit and batch results.
- Separate readiness checks for Video Processing reuse and completed AI Review reuse.

## v1.7.49
- Added deletion of audits that are not Completed; Completed audits are protected.
- Audit deletion removes the audit's artifacts and its video batch storage only when no other audit references that batch. Reused evidence in another audit is preserved.
- Removed PASS/FAIL/REVIEW result column and result filter from Audit History.
- Removed final outcome labels/counts from the Audit Result view while retaining operational evidence details.
- Synchronized application package versions and UI footer to v1.7.49.
