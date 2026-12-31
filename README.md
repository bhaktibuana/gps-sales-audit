# GPS Sales Audit

**Current version: v1.6.11**

## AI coordinate fallback — v1.6.36

The OCR pipeline is unchanged. During the existing AI Evidence Review request, videos without a coordinate from OCR/GPS extraction receive an additional instruction for the model to inspect only the already-sent evidence frames for a clearly visible GPS overlay. The model must not infer or guess coordinates. It returns `FOUND` with cited frame IDs only when a complete latitude/longitude pair is readable; otherwise it returns `NOT_FOUND`. No extra frames are extracted and no second AI request is made. When a coordinate is found, it is stored with source `AI_FRAME_READING` and remains subject to the normal deterministic GPS/customer matching rules. Videos with an existing coordinate skip this fallback.

## v1.3.0 — Investigasi Temuan & Manual Corrections

- Review Queue and Visit Investigation navigation are consolidated into one Investigasi Temuan workspace scoped to the active audit batch.
- Supervisors/Admins can correct Poster, Human, Shop, Coordinate Quality, Customer Match, and GPS Stop Match individually for video findings.
- Original system findings remain unchanged; manual overrides, reason, reviewer identity, timestamp, and audit events are stored separately.
- Effective video statuses and Final Audit summary/report artifact are refreshed after a manual correction.
- Scope mismatch remains a hard blocker and cannot be manually overridden.

## v1.2.1 — Video-Based Visit Matching & Redis Port

v1.3.0 unifies human review into one Investigasi Temuan workspace and adds audited per-criterion manual corrections. v1.2.1 allows a fully validated visit video with verified customer-geofence coordinates to establish a visit match without requiring a KMZ stop of at least three minutes. KMZ stop evidence remains separately available, and Redis now uses host port 6379 by default.

## v1.2.0 — Real AI Review Pilot & Cost Tracking

v1.2.0 enables the existing OpenAI Responses API reviewer for a controlled pilot and records actual token usage per video. Mock remains the default safe mode.

### OpenAI pilot configuration

Copy `.env.example` to `.env`, then configure the API key on the backend only:

```env
AI_PROVIDER=openai
OPENAI_API_KEY=your_openai_api_key
OPENAI_MODEL=gpt-6-luna
AI_REVIEW_MAX_FRAMES=8
AI_REVIEW_QUEUE_CONCURRENCY=1
```

`OPENAI_MODEL` defaults to `gpt-6-luna` when omitted. The AI Review action queues every eligible video in the selected batch in one run. Ensure API capacity and usage budget are sufficient before starting. Mock mode remains available with `AI_PROVIDER=mock` and never calls OpenAI.

### Cost and image handling

- The reviewer sends up to 5 selected visit frames per video (configurable from 1 to 5), not the original MP4.
- The three official poster references (`banner_pb.jpeg`, `poster_pb.jpeg`, `poster_pl.jpeg`) are uploaded to OpenAI once per video batch/audit and their `file_id` values are reused by every video review in that batch. A new batch uploads a new reference packet.
- Official poster references and selected visit evidence frames are both sent at high image detail. Reusing `file_id` avoids re-uploading image bytes; it does not by itself guarantee prompt-cache discounts or eliminate image processing/token charges.
- The application records API-reported input/output tokens and estimates cost for `gpt-6-luna` using the standard published rates ($0.10 / 1M input tokens and $0.50 / 1M output tokens). Check current pricing before production; cached/background rates and price changes may differ.
- The UI displays batch and per-video token usage and estimated API cost. Cost is an estimate based on usage returned by the API, not a separate billing statement.
- API keys stay in the backend `.env`; never put them in frontend variables or commit them to source control.

### AI decision policy and automatic validity

The visual reviewer evaluates all selected frames together and should choose PASS/FAIL when evidence supports a decision; REVIEW is reserved for genuinely indeterminate evidence. One clear frame is sufficient for a visual PASS. The default maximum is 8 selected frames per video (`AI_REVIEW_MAX_FRAMES=8`).

Automatic video VALID requires all four mandatory criteria to be PASS: **Poster PASS + Human PASS + Shop PASS + Customer Match PASS**. Human REVIEW or FAIL can never be compensated for by the other criteria. A measured GPS stop duration violation or another location blocker can still prevent automatic VALID. Each Final Audit video now includes `validityCriteria` diagnostics and `autoPassEligible`.

### Investigasi Temuan behavior

Mock visual results are simulations, not operational findings. When GPS/video scope matches, simulated video rows are excluded from operational investigation. Scope mismatch remains a hard data blocker. Only unresolved GPS findings and video findings that need a human decision are shown. Short stationary activity is ignored as market/traffic noise and is not a finding.

### Pilot acceptance checks

1. Confirm reviewer metadata says `provider=openai`, `model=gpt-6-luna`, and `simulated=false`.
2. Check that each completed video contains poster, human, and shop findings with cited evidence frame IDs.
3. Compare all 10 outputs against manual review, especially vehicle stickers versus posters physically mounted in a shop.
4. Review actual token totals and estimated cost before processing the rest of the batch.
5. Final Audit remains blocked until every eligible video has a completed or failed reviewer status; a 10-video pilot is not a completed 55-video audit.

---

## v1.1.1 — Review Queue Grouping & Case Lifecycle

v1.1.1 organizes Human Review by source category and gives review cases an explicit active/archive lifecycle. The source finding, human decision, and case lifecycle remain separate values.

### Review Queue categories

- **GPS & Geofence** — GPS stop findings such as outside-area stops, customer clusters, low-confidence GPS, and customer matches still awaiting verified video.
- **Video Evidence** — video findings requiring human review when the GPS/video source scope is compatible.
- Short stationary activity below the Main Stop threshold is ignored as market/traffic noise and is not queued for investigation.
- **Data Mismatch** — video records affected by GPS/video date or LEN ID mismatch. These are source-data blockers, not approval cases; the reviewer must correct the source files and rerun Final Audit. The manual decision endpoint rejects attempts to approve a scope mismatch.

The queue displays database-wide counts by category and human-review status, and supports server-side category/status filters. Search, category counts, and status counts are scoped consistently.

### Case lifecycle and duplicate protection

- Candidate cases are consolidated by `(audit_id, subject_type, subject_id)` before synchronization. The database unique constraint remains in place as the final duplicate guard.
- After a successful sync, cases no longer present in the latest source artifacts are marked inactive/archived rather than deleted. The **Tampilkan kasus arsip** toggle exposes these records.
- If a case reappears, it is reactivated and an event is appended. If the source fingerprint has changed, the case reopens and its previous active decision fields are cleared while its prior decision events remain in history.
- If a source artifact is unavailable during synchronization, existing cases for that source family are not archived based on missing input alone.
- Archived cases cannot receive a new manual decision. Scope-mismatch cases cannot be manually decided because the correct action is to fix the GPS/video source pairing and rerun Final Audit.

## v1.1.0 — Human Review & Approval Workflow

v1.1.0 adds a role-based manual review layer. System findings from GPS, Computer Vision, and Final Audit remain immutable from the reviewer UI; human decisions are stored separately with reviewer identity, reason, notes, and an append-only decision history.

### Roles

- **ADMIN** — manage users, inspect all review cases, and record decisions.
- **SUPERVISOR** — inspect and decide review cases.
- **AUDITOR** — inspect cases and decision history; cannot record decisions or manage users.

### Initial Admin setup

Set these values in the root `.env` before starting the API. Use a unique password with at least 12 characters. The password is salted and hashed with Node.js scrypt; sessions are random bearer tokens whose SHA-256 hashes are stored in PostgreSQL.

```env
INITIAL_ADMIN_USERNAME=admin
INITIAL_ADMIN_PASSWORD=replace-with-a-unique-password-12-chars-or-more
INITIAL_ADMIN_NAME=System Administrator
AUTH_SESSION_HOURS=8
```

When PostgreSQL is available, the API creates the initial Admin only if no active Admin exists. If the API starts before PostgreSQL, it retries the bootstrap path when the first login is attempted. After login, an Admin can add Supervisor and Auditor accounts from **Settings → User Management**. User accounts are deactivated rather than deleted, preserving attribution in decision history.

### Review cases and decisions

- Final Audit artifact saving automatically prepares review cases for outside-area / ambiguous / low-confidence GPS stops and production video findings that are not fully valid. Mock simulation rows are excluded from the operational queue in v1.2.0; scope mismatches remain visible. Reopening an older audit also synchronizes its review cases.
- The queue is available to all authenticated roles. Only Admin and Supervisor can record decisions.
- Decisions: `CONFIRMED_VIOLATION`, `EXCUSED`, `DISMISSED`, and `NEEDS_EVIDENCE`. Every decision requires a reason code and notes of at least 10 characters.
- `EXCUSED` records an operational exception without changing the original GPS/AI finding. `DISMISSED` records that the finding was not a violation. `CONFIRMED_VIOLATION` records a confirmed violation. `NEEDS_EVIDENCE` returns the case to a follow-up state. Human decisions are stored separately and do not rewrite `final-audit.json` or the system-generated audit decision in this milestone.
- A case has a source fingerprint. If its underlying system finding changes after a rerun, the prior human decision is reopened rather than silently carried over.
- Reviewer decisions and revisions are appended to `audit_review_case_events`, including actor, role, previous/new decision, reason, notes, and timestamp. The original system result remains in the case payload.

### Security scope

Human Review, login/session, and User Management endpoints are protected by bearer-session authentication and role checks. The rest of the pre-existing audit/import/video endpoints retain their earlier local-development access model in this milestone. Before exposing the application to a shared network or the public internet, add organization-wide authentication/authorization to all API routes, HTTPS, CSRF/origin protections as appropriate, and a formal secret-management policy. Do not treat the local-development API as production-hardened.

## v1.0.1 — Navigation Order Adjustment

- Moved Audit History directly below Overview in the primary sidebar navigation.

## v1.0.0 — Visit Investigation & Evidence Timeline

Visit Investigation menyatukan GPS Stop, Customer Match, Customer Cluster, Outside Customer Area, Factory, dan video evidence dalam satu halaman kronologi. Short Visit Candidate tidak lagi dibuat sebagai temuan investigasi karena aktivitas singkat di pasar/traffic diperlakukan sebagai noise. Video dapat memperoleh Visit Match dari GPS Stop KMZ atau dari bukti video yang lolos seluruh pemeriksaan visual dan koordinatnya cocok dengan satu pelanggan. Kecocokan berbasis video tidak memerlukan deteksi stop KMZ atau durasi minimal 3 menit. Relasi ke GPS Stop KMZ tetap hanya dibuat jika `gpsStopMatch.source = KMZ_STOP` dan `stopId` tersedia. Pada mode Mock, finding visual tetap `REVIEW`; ketika tanggal/LEN tidak cocok, GPS dan video tampil terpisah tanpa relasi customer/stop.

## v0.9.1 — Fixed Navigation & Collapsible Sidebar

v0.9.1 keeps the application header and sidebar fixed while only the main content panel scrolls. The sidebar can be collapsed on desktop and expands as an overlay rail on small screens.



## v0.9.0 — Persistent Audit & History

v0.9.0 menambahkan penyimpanan audit permanen dan halaman **Audit History**.

### Apa yang disimpan

- PostgreSQL menyimpan metadata audit, LEN ID, nama sales (jika dapat dibaca dari nama track), tanggal audit, status, keputusan, relasi Video Batch, daftar artifact, dan event aktivitas.
- File JSON hasil import dan proses disimpan di `storage/audits/<AUDIT-ID>/artifacts/`.
- Video asli, manifest batch, dan frame bukti tetap disimpan oleh Video Batch di `storage/video-batches/`.
- File artifact yang dikelola audit: `gps-track.json`, `data-pelanggan.json`, `gps-audit.json`, `video-processing.json`, `cv-detection.json`, `video-validation.json`, dan `final-audit.json`.

### Audit History dan pemulihan

- Halaman **Audit History** menyediakan pencarian berdasarkan Audit ID, LEN ID, nama sales, tanggal, nama file sumber, dan status/keputusan.
- Audit yang sudah menjalankan GPS dapat dibuka kembali ke Audit Results dan Map Viewer tanpa menjalankan ulang GPS Audit.
- Draft yang belum menjalankan GPS Audit dapat dipulihkan ke New Audit dari artifact sumber yang tersimpan.
- Final Audit, Video Batch ID, dan file video tetap terhubung sehingga video evidence dapat dibuka selama folder batch masih tersedia.
- Perubahan status dan pembukaan ulang audit dicatat pada `audit_events`.
- Jika GPS Audit dijalankan ulang atau Video Batch diganti, Final Audit sebelumnya dihapus dari artifact dan keputusan lama dikosongkan agar histori tidak menampilkan hasil yang sudah kedaluwarsa.

### Database dan konfigurasi

Isi `.env` di root project (nilai contoh untuk development lokal):

```env
DATABASE_URL=postgresql://audit:audit@localhost:5433/gps_audit
AUDIT_DB_POOL_SIZE=5
APP_DATA_DIR=./storage
```

Jalankan PostgreSQL sebelum memulai API:

```bash
docker compose up -d postgres redis video-worker
docker compose ps
npm install
npm run dev
```

Saat endpoint Audit History pertama kali digunakan, API otomatis membuat tabel `audit_runs`, `audit_artifacts`, dan `audit_events`. File schema juga tersedia di `apps/api/src/audits/schema.sql`.

**Penting:** PostgreSQL dan folder storage harus dicadangkan bersama. Database menyimpan referensi relatif ke file artifact dan Video Batch. Jika hanya database atau hanya folder storage yang dipulihkan, sebagian histori bisa kehilangan file terkait. Kredensial default Docker Compose hanya untuk development; ubah password dan batasi akses jaringan sebelum deployment produksi.

### Backup

Di macOS/Linux, jalankan:

```bash
bash scripts/backup-audit-data.sh
```

Script membuat dump PostgreSQL dan arsip folder audit/video storage ke folder `backups/`.

## v0.8.3 — Map search coverage and accessibility

- Mengubah pencarian Map Viewer menjadi pencarian global untuk seluruh pelanggan (agen dan toko), lokasi video, GPS stop utama, pabrik, serta setiap titik mentah GPS Track.
- Hasil pencarian memusatkan peta dan membuka detail/popup lokasi. Titik GPS mentah yang tidak digambar sebagai marker permanen ditampilkan sebagai highlight saat dipilih.
- Format ID pelanggan pada UI menjadi gabungan kode dan tipe, misalnya `BJ0478T`, tanpa mengubah struktur data sumber.
- Geofence dan garis rute dibuat non-interaktif agar tidak menutupi klik marker. Marker lokasi ditempatkan pada pane yang lebih tinggi.
- Meningkatkan ukuran teks kecil di seluruh UI dan menambah jarak antar tombol pada halaman Audit Results.
- Menampilkan alasan mismatch tanggal/LEN secara eksplisit pada Map Viewer.

## v0.8.2 — TypeScript compilation fix

## v0.8.2 — TypeScript compilation fix

Memperbaiki benturan nama tipe `Response` antara Fetch API dan Express pada `videos.controller.ts`. Respons `fetch()` sekarang menggunakan `globalThis.Response`, sedangkan parameter HTTP response NestJS menggunakan alias `ExpressResponse`. Tidak ada perubahan perilaku endpoint.


## v0.8.1 — Map usability and video playback

- Tinggi area antrean video ditingkatkan agar lebih banyak item terlihat sekaligus.
- Spacing dan padding pada Final Audit Result dirapikan untuk desktop dan mobile.
- Map Viewer menyediakan pencarian toko berdasarkan kode atau nama dan memusatkan peta ke hasil pilihan.
- Detail lokasi video dapat memutar file asli dari batch melalui endpoint streaming yang mendukung byte-range.


## Guided Audit & Investigation Experience — v0.8.0

Milestone 8 mengubah dashboard menjadi alur audit terpandu dan mengintegrasikan koordinat video ke Map Viewer.

### Guided workflow

1. **Persiapan data:** import KMZ dan Customer Master XLSX, validasi ringkasan, lalu isi satu LEN ID yang digunakan bersama oleh GPS dan video.
2. **GPS Audit:** jalankan stop detection, customer matching, pemeriksaan durasi, dan kualitas GPS.
3. **Upload video:** unggah ZIP untuk LEN yang sama; tahap ini menampilkan progres ekstraksi dan Computer Vision.
4. **AI Evidence Review:** jalankan reviewer visual setelah pemrosesan video selesai. Hasil reviewer bukan keputusan Final Audit.
5. **Final Audit:** gabungkan GPS Audit dan video validation; hasilnya membuka Audit Results.

### Location investigation map

- Customer Location ditampilkan sebagai marker pelanggan dari XLSX dengan geofence 50 meter.
- Actual Visit Location ditampilkan sebagai marker `V` berdasarkan koordinat yang diekstrak dari video.
- Garis penghubung hanya ditampilkan jika scope GPS/video berstatus `MATCH` dan `customerMatch.status` adalah `PASS`.
- Warna status video: hijau `VALID`, merah `INVALID`, oranye `REVIEW`. Marker pelanggan mengikuti status video terkait jika scope cocok; jika belum ada Final Audit, agen dan toko dibedakan dengan warna sumber.
- Detail marker menampilkan koordinat, sumber koordinat, timestamp, customer match, jarak, alasan audit, serta tautan Google Maps.
- Jika tanggal/LEN ID tidak cocok atau belum terverifikasi, koordinat video tetap dapat dilihat tetapi tidak dihubungkan ke pelanggan.

Catatan historis v0.8.0: saat milestone ini dirilis, import dan hasil GPS Audit masih disimpan di React state. Penyimpanan permanen ditambahkan pada v0.9.0.

## Audit Dashboard, Interactive Map & Source Compatibility Guard — v0.7.0

Milestone 7 menambahkan peta operasional dan mengamankan proses penggabungan GPS dengan batch video.

### Dashboard & Map Viewer

- Overview menampilkan jumlah GPS points, jumlah pelanggan, jumlah stop, dan ringkasan batch video/Final Audit yang tersedia.
- Map Viewer menampilkan rute GPS (disampling maksimal sekitar 2.200 titik untuk menjaga responsivitas), customer markers beserta geofence 50 meter, stop utama, kandidat stop singkat, titik awal/akhir, dan factory geofence 100 meter.
- Layer dapat dinyalakan/dimatikan: Rute GPS, Pelanggan, dan Stop Utama.
- Marker stop menampilkan waktu, durasi, pelanggan yang berada pada cluster, kepatuhan stop, dan GPS confidence.
- Base map menggunakan Leaflet 1.9.4 dari unpkg CDN dan tile OpenStreetMap. Browser membutuhkan koneksi internet untuk memuat library dan peta. Jika CDN gagal dimuat, Map Viewer menampilkan pesan, sedangkan fitur audit lainnya tetap dapat dipakai. Tile OpenStreetMap publik sesuai untuk pengujian/pemakaian ringan; gunakan penyedia tile khusus untuk volume produksi yang tinggi.

### Source Compatibility Guard

Final Audit sekarang hanya menjalankan customer matching, timestamp-to-stop matching, dan perhitungan stop tanpa video jika **tanggal GPS sama dengan seluruh tanggal video** dan **LEN ID GPS sama dengan LEN ID batch video**.

1. Isi LEN ID GPS pada panel Identitas Audit GPS sebelum menjalankan GPS Audit.
2. Isi LEN ID yang sama pada panel Video Visit Batch saat mengunggah ZIP.
3. Jika tanggal atau LEN ID berbeda, Final Audit berstatus `REVIEW`, tidak mencari customer/stop, dan `customerStopsWithoutVideo` bernilai `null` dan `customerStopsWithoutVideoEvaluated` bernilai `false` (Tidak dihitung), karena tidak dapat dievaluasi dari sumber yang berbeda.
4. Jika salah satu LEN ID belum diisi atau timestamp tanggal tidak lengkap, status scope `UNVERIFIED`; pencocokan juga ditahan.
5. Scope `MATCH` hanya diberikan saat tanggal dan LEN ID keduanya cocok. Mode Mock tetap mengunci keputusan akhir menjadi `REVIEW`.

### Candidate is not a match

Jika koordinat video berada di luar geofence pelanggan terdekat, data tersebut kini diletakkan di `nearestCustomerCandidate` dan `customerMatch.customerCode` tetap `null`. UI menandai kandidat secara eksplisit sebagai **bukan customer match**. Kasus pelanggan yang ambigu di dalam geofence juga tidak ditetapkan sebagai match.

## Mock Evidence Reviewer & Final Audit Engine — v0.6.0

Milestone 6 menambahkan provider Mock gratis dan Final Audit Engine. Dengan konfigurasi default ini, pengembangan dapat diteruskan tanpa OpenAI API key atau biaya API.

### Mode reviewer

Pada `.env` di root monorepo:

```env
AI_PROVIDER=mock
OPENAI_API_KEY=
OPENAI_MODEL=
AI_REVIEW_QUEUE_CONCURRENCY=1
```

- `mock` adalah default jika `AI_PROVIDER` tidak diisi. Tidak ada request ke OpenAI dan tidak ada biaya API.
- Mock Reviewer tidak memeriksa gambar dan bukan AI sungguhan. Ia hanya menguji antrean, alur data, dan format output berdasarkan metadata Computer Vision.
- Mock tidak boleh menghasilkan keputusan visual `PASS` atau `FAIL`. Finding visual tetap `REVIEW`, diberi label `SIMULATED`, dan Final Audit dikunci `REVIEW`.
- Untuk mengaktifkan OpenAI nanti, set `AI_PROVIDER=openai`, isi `OPENAI_API_KEY`, dan isi `OPENAI_MODEL` dengan nama model vision yang tersedia pada project API Anda. Model tidak di-hardcode agar tidak memakai nama model yang sudah tidak tersedia.

### Menjalankan Mock Evidence Reviewer

1. Jalankan Redis dan Video Worker, lalu `npm run dev`.
2. Import Customer Master dan GPS KMZ, lalu jalankan GPS Audit.
3. Upload ZIP video dan tunggu semua video selesai diproses.
4. Pada panel Video Visit Batch, klik **Jalankan Mock Evidence Reviewer**.
5. Tunggu semua job selesai, kemudian download `video-validation.json`.
6. Kembali ke **Audit Runs** dan klik **Jalankan Final Audit**.
7. Download `final-audit.json` untuk memeriksa hasil pencocokan pelanggan, geofence, timestamp, GPS stop, serta status simulasi.

### Final Audit Engine

`POST /api/audit/final` menggabungkan `gps-audit.json` dengan hasil `video-validation.json`.

- Koordinat video dicocokkan secara deterministik ke Customer Master dengan geofence yang dikonfigurasi (default 50 meter).
- Timestamp video dicocokkan ke stop GPS yang relevan, dengan toleransi default ±180 detik.
- OCR overlay dengan outlier, observasi inlier kurang dari tiga, atau kualitas koordinat tidak lengkap diturunkan menjadi `REVIEW`.
- Stop GPS berconfidence `LOW` tidak otomatis menghasilkan kecocokan lokasi `PASS`.
- Stop cluster diperiksa per pelanggan; satu video tidak dianggap membuktikan semua pelanggan dalam cluster telah dikunjungi.
- Jika reviewer masih mock, hasil final selalu `REVIEW` walaupun pencocokan GPS berhasil. Mode ini hanya untuk menguji integrasi dan tidak boleh menjadi keputusan audit operasional.

Output final: `final-audit.json`, dengan jumlah video, customer matching, GPS stop matching, stop pelanggan tanpa video, alasan, serta limitations.

API endpoint tambahan:

- `GET /api/videos/ai-review/config` — provider, model, dan status simulasi.
- `POST /api/videos/batches/:batchId/ai-review` — jalankan Mock Reviewer atau OpenAI Reviewer.
- `GET /api/videos/batches/:batchId/ai-review-result` — hasil `video-validation.json`.
- `POST /api/audit/final` — gabungkan GPS Audit dan Video Validation.

## OpenAI Evidence Reviewer (opsional)

Provider produksi OpenAI masih tersedia sebagai pilihan, tetapi tidak dibutuhkan untuk mengembangkan atau menguji aplikasi. Default project adalah `AI_PROVIDER=mock`; pengguna dapat menjalankan pipeline dan Final Audit tanpa API key atau biaya OpenAI.

Untuk mengaktifkan OpenAI nanti, isi `.env` pada root monorepo:

```env
AI_PROVIDER=openai
OPENAI_API_KEY=your_api_key_here
OPENAI_MODEL=nama-model-vision-yang-tersedia-di-project-anda
OPENAI_REVIEW_TIMEOUT_MS=180000
AI_REVIEW_QUEUE_CONCURRENCY=1
```

Nama model sengaja tidak ditetapkan secara otomatis. Operator harus mengisi model vision yang memang tersedia pada project API miliknya. Restart NestJS API setelah mengubah `.env`; API key hanya dibaca backend dan tidak dikirim ke frontend.

Saat provider OpenAI aktif, satu job per video mengirim konteks JSON Computer Vision, maksimal delapan frame JPEG terpilih, serta tiga poster resmi (`banner_pb`, `poster_pb`, `poster_pl`). **File MP4 utuh dan audio tidak dikirim.** Request menggunakan `store: false`, tetapi pengaturan ini bukan pengganti kebijakan privasi dan retensi data organisasi.

GPT memberikan penilaian visual poster, manusia, dan toko (`PASS`, `FAIL`, `REVIEW`) dengan alasan dan frame IDs. GPT tidak memutuskan geofence, jarak pelanggan, atau validitas koordinat; hasil `locationCheck` pada jawaban reviewer tetap `NOT_EVALUATED`. Pencocokan lokasi dilakukan Final Audit Engine secara deterministik.

Saat `AI_PROVIDER=mock`, tidak ada frame yang dikirim ke OpenAI, tidak ada request eksternal, dan seluruh temuan visual diberi label simulasi. Mock tidak memeriksa gambar dan tidak boleh digunakan untuk keputusan audit operasional.

## Computer Vision — v0.4.3

- Poster/banner candidate matching for `banner_pb`, `poster_pb`, and `poster_pl` using SIFT features, homography geometry, and warped-image appearance correlation. Each reference is evaluated independently; a strong match for a vehicle banner no longer suppresses a real shop poster from another reference. A single-frame match remains `REVIEW`.
- Vehicle-context guard is applied independently to each poster reference. Vehicle-overlapping branding is retained as a separate `REVIEW` candidate, while a genuine non-vehicle poster elsewhere in the same clip can still be detected. Uses the optional OpenCV Zoo YOLOX-S COCO model. Strong overlap between a poster candidate and a car/motorcycle/bus/truck bounding box changes the poster result to `REVIEW` (`POSTER_CANDIDATE_OVERLAPS_VEHICLE`). If the vehicle model is unavailable, poster candidates are conservatively downgraded to `REVIEW`.
- Human detection with the optional OpenCV Zoo MediaPipe ONNX model. If unavailable, OpenCV HOG is diagnostic-only and produces `REVIEW`/`INCONCLUSIVE`, never a definitive detection result.
- Shop-scene hints from the Places365 GoogLeNet classifier. Missing weights are reported as `MODEL_UNAVAILABLE`.
- Evidence frame thumbnails are persisted per video and exposed through the batch API.
- Dashboard shows per-video poster context, vehicle, human, and shop statuses plus evidence-frame previews.
- Download `cv-detection.json` after batch processing. This is detection evidence, not final visit validation.
- Model weights are not bundled; download them explicitly from the worker container using `docker compose exec video-worker python scripts/download_cv_models.py`. Restart the worker afterward.


### Poster multi-reference evaluation and false-positive handling — v0.4.3

- Each official reference (`banner_pb`, `poster_pb`, `poster_pl`) is evaluated independently across the whole video. A high-scoring vehicle livery match for one reference cannot suppress another reference that appears on a shop wall in other frames.
- Poster matching on the supplied real video `TimeVideo_20260902_111856.mp4` was reproduced locally: `poster_pl` matched at 2.00s and 3.00s, while `banner_pb` and `poster_pb` produced a separate candidate at 6.00s.
- With vehicle detections at the 6.00s candidate, banner references overlapping a truck are kept as `REVIEW / REJECTED_VEHICLE_SURFACE`; the independent `poster_pl` candidate remains eligible as shop poster evidence. The vehicle-box test is also covered by a synthetic regression test; validate actual YOLOX inference on the deployment host.
- Dashboard typography has been increased across labels, descriptions, status pills, tables and evidence captions. The prior stylesheet used many 8–11px text sizes; these are now generally 11–14px, with 15px base body text.

## Video ZIP Orchestrator — v0.3.0

Milestone 3 menambahkan pemrosesan ZIP video berbasis antrean Redis/BullMQ. Upload satu ZIP dari satu LEN, aplikasi mengekstrak file video secara aman, lalu membuat satu job per video untuk diproses Python Video Worker melalui endpoint FFprobe + OCR. Progress dapat dipantau dari dashboard dan hasil batch diunduh sebagai `video-processing.json`.

### Alur batch video

1. Pastikan Redis dan Python Video Worker aktif.
2. Buka **Import Data** dan isi LEN ID (opsional).
3. Pilih satu ZIP yang berisi video MP4/MOV/M4V/3GP/MKV/WEBM.
3. NestJS menyimpan ZIP sementara, memvalidasi entry ZIP, lalu mengekstrak video ke `storage/video-batches/<batchId>/files/`.
4. Setiap video dimasukkan ke antrean BullMQ sebagai job independen.
5. Queue worker pada proses NestJS mengirim satu video per job ke Python Video Worker (`POST /probe`) untuk metadata/GPS OCR dan (`POST /computer-vision`) untuk deteksi poster, manusia, serta scene toko.
6. Hasil FFprobe, OCR, Computer Vision, dan frame bukti disimpan ke manifest batch; dashboard memperbarui status secara berkala.
7. Setelah selesai, unduh `video-processing.json` atau `cv-detection.json`.

### Status pemrosesan

- Video: `QUEUED`, `PROCESSING`, `RETRYING`, `COMPLETED`, `FAILED`.
- Batch: `QUEUED`, `PROCESSING`, `COMPLETED`, `PARTIAL_FAILED`, `FAILED`.
- Setiap job dicoba maksimal 2 kali dengan exponential backoff 3 detik.
- Default concurrency 1 agar penggunaan memori tetap rendah pada laptop/workstation. Atur `VIDEO_QUEUE_CONCURRENCY` (maksimum 4) bila perangkat cukup kuat.

### Batas upload dan keamanan ZIP

- ZIP upload maksimal 2 GB.
- Maksimal 200 video per batch dan 1.000 ZIP entries.
- Satu video maksimal 250 MB.
- Total hasil ekstraksi maksimal 8 GB.
- Hanya ekstensi MP4, MOV, M4V, 3GP, MKV, WEBM yang diproses.
- Path traversal, absolute path, dan symbolic link dalam ZIP ditolak.
- ZIP asli dihapus setelah proses ekstraksi; video hasil ekstraksi disimpan di `<project-root>/storage/video-batches/` untuk kebutuhan audit berikutnya.
- File `.env` di root project dibaca oleh NestJS sebelum modul dan worker antrean diinisialisasi. Relative `APP_DATA_DIR` selalu dihitung dari root monorepo.

### Menjalankan queue dan worker

Redis wajib aktif sebelum mengirim batch ZIP. Python Video Worker juga harus aktif. Dari root project jalankan:

```bash
docker compose up -d redis video-worker
docker compose ps
npm run dev
```

Default `REDIS_URL=redis://localhost:6379` dan `VIDEO_WORKER_URL=http://localhost:8000` cocok saat NestJS dijalankan di host dan Redis/Video Worker di Docker Desktop. Bila API nantinya juga dikontainerisasi, ubah URL ke nama service Docker yang sesuai.

### Konfigurasi batch di `.env`

```env
REDIS_URL=redis://localhost:6379
VIDEO_WORKER_URL=http://localhost:8000
VIDEO_QUEUE_CONCURRENCY=1
MAX_BATCH_VIDEO_FILES=200
MAX_BATCH_ZIP_ENTRIES=1000
MAX_BATCH_VIDEO_SIZE_BYTES=262144000
MAX_BATCH_UNCOMPRESSED_BYTES=8589934592
APP_DATA_DIR=./storage
```

### API endpoints batch

- `POST /api/videos/batches` — multipart field `file` (ZIP), field `lenId` (opsional).
- `GET /api/videos/batches?limit=10` — daftar batch terbaru.
- `GET /api/videos/batches/:batchId` — status dan progres batch.
- `GET /api/videos/batches/:batchId/result` — isi `video-processing.json`.
- `POST /api/videos/probe` — pemeriksaan satu video (tetap tersedia).

### Output `video-processing.json`

Memuat `batchId`, `lenId`, ringkasan status, setiap nama video, status job, durasi, waktu rekaman, sumber dan koordinat GPS hasil ekstraksi, hasil FFprobe/OCR, Computer Vision, frame bukti yang sudah disimpan, serta pesan kegagalan. Hasil deteksi terperinci juga dapat diunduh sebagai `cv-detection.json`. Ini belum merupakan AI review atau keputusan validitas kunjungan final.

**Penyimpanan saat ini:** manifest dan video hasil ekstraksi ditulis ke filesystem lokal (`APP_DATA_DIR`, default `<project-root>/storage`). Redis menyimpan antrean job. Pada v0.9.0, PostgreSQL menyimpan metadata Audit History dan filesystem menyimpan artifact JSON di `storage/audits/`. Jangan hapus folder `storage/video-batches/` atau `storage/audits/` sebelum hasil audit tidak lagi diperlukan.

## GPS Audit Engine — v0.2.0

### Parameter default

| Parameter | Nilai |
|---|---:|
| Customer geofence | 50 m |
| Factory | -7.579127, 111.904962 |
| Factory geofence | 100 m |
| Stop cluster radius | 50 m |
| Minimum main stop | 180 detik |
| Merge gap | 120 detik |
| Maximum stationary sample gap | 240 detik |
| Stationary speed | ≤ 1.5 m/s |
| Agent types | A, S, WS |
| Agent stop cap | 15 menit |
| Store stop cap | 10 menit |

Final Audit menggunakan pendekatan video-first: scope GPS/video harus cocok, Poster/Human/Shop harus PASS, dan Customer Match harus PASS agar kunjungan Auto Pass. Coordinate Quality tetap disimpan untuk transparansi, tetapi tidak menghalangi Auto Pass jika Customer Match sudah PASS. Durasi KMZ yang tidak tersedia tidak dianggap pelanggaran. Jika stop KMZ yang cocok secara eksplisit menunjukkan `TIME_EXCEEDED`, kunjungan berstatus REVIEW untuk investigasi manual. Tidak ada syarat durasi minimum kunjungan untuk validasi video.

`gps-audit.json` bersifat self-contained. File ini memuat seluruh GPS track, Customer Master, stop utama yang memenuhi ambang deteksi durasi, factory-presence events, dan metrik kualitas GPS. Aktivitas singkat di bawah ambang tidak dibuat menjadi temuan. Map Viewer berikutnya dapat menggunakan satu JSON ini tanpa membutuhkan KMZ atau XLSX sumber lagi.

**Batasan v0.2.0:** stop detection, jarak, geofence matching, durasi, dan kepatuhan dihitung oleh kode aplikasi. GPT belum diintegrasikan ke GPS review atau validasi video. Stop yang cocok dengan pelanggan diberi status `GPS_MATCH_PENDING_VIDEO` sampai bukti video diproses pada milestone berikutnya.

## Modul yang tersedia

1. Dashboard React dan API health check.
2. Import KMZ menjadi `gps-track.json`, termasuk field Geo Tracker `gx:SimpleArrayData` seperti speed, horizontal accuracy, satellites, dan metadata terkait.
3. Import XLSX menjadi `data-pelanggan.json`.
4. GPS Audit Engine: stop detection, customer matching, factory handling, time compliance, short candidates, dan GPS-quality metrics.
5. Python Video Worker untuk FFprobe, fallback OCR koordinat/timestamp overlay, dan Computer Vision.
6. Video ZIP Orchestrator: ZIP extraction aman, BullMQ/Redis jobs, retry, progress, serta output `video-processing.json` dan `cv-detection.json`.
7. Poster/banner matching untuk `banner_pb`, `poster_pb`, dan `poster_pl`.
8. Human detection melalui model MediaPipe opsional; HOG fallback hanya kandidat REVIEW.
9. Shop-scene hints melalui Places365 opsional.
10. Penyimpanan dan tampilan thumbnail frame bukti.
11. Docker Compose untuk PostgreSQL/PostGIS, Redis, serta Python Video Worker.
12. Visit Investigation: timeline, video player, detail lokasi, dan audit evidence.

Belum diimplementasikan: autentikasi menyeluruh untuk seluruh endpoint API dan object storage cloud permanen. Human Review pada v1.1.1 memiliki sesi dan role-based access untuk keputusan manual, tetapi endpoint legacy lainnya masih mengikuti model akses development lokal. Persistensi audit lokal menggunakan PostgreSQL dan filesystem pada v0.9.0; object storage cloud masih menjadi pekerjaan lanjutan. Map Viewer v0.8.0 sudah menggabungkan layer GPS, Customer Location, dan Actual Visit Location dari Final Audit. Saat provider mock digunakan, keputusan final sengaja dikunci `REVIEW`. Places365 shop-scene model masih opsional dan belum tersedia pada environment yang belum mengunduh bobot model.

## Stack

- Frontend: React 19 + TypeScript + Vite 8
- API: NestJS 12 + TypeScript 6
- Video worker: Python + FastAPI + FFmpeg/FFprobe + Pillow + Tesseract OCR + OpenCV
- Computer Vision: SIFT poster matching, optional YOLOX-S COCO vehicle context, optional MediaPipe person ONNX, optional Places365 scene classifier
- Shared contracts: TypeScript workspace
- Visual evidence review: Mock provider (default) atau OpenAI Responses API + Structured Outputs (opsional)
- Infrastruktur lokal: PostgreSQL/PostGIS + Redis via Docker Compose

## Persyaratan

- Node.js 22.12 atau lebih baru (versi project dikunci pada 22.16.0 melalui `.nvmrc`).
- npm 10 atau lebih baru.
- TypeScript 6.x (diperlukan oleh `@nestjs/schematics` 12).
- Python 3.11 atau lebih baru.
- FFmpeg/FFprobe dan Tesseract OCR untuk inspeksi metadata serta OCR koordinat/timestamp overlay.
- Docker Desktop (opsional untuk PostgreSQL dan Redis; direkomendasikan untuk Video Worker).

## Menjalankan aplikasi

### 1. Siapkan konfigurasi environment

Salin template konfigurasi di root project. API NestJS membaca `.env` saat startup, dan Docker Compose juga menggunakan file ini untuk interpolasi variabel.

```bash
cp .env.example .env
```

`APP_DATA_DIR=./storage` selalu di-resolve relatif terhadap root monorepo, bukan direktori `apps/api`.

### 2. Install dependency JavaScript

```bash
nvm install
nvm use
npm install
```

### 3. Jalankan Redis dan Video Worker

```bash
docker compose up -d redis video-worker
docker compose ps
```

Pastikan keduanya berstatus `Up` atau `running`.

### 4. Jalankan API dan frontend

```bash
npm run dev
```

- Frontend: http://localhost:5173
- API health: http://localhost:3000/api/health

### 5. Jalankan Python Video Worker secara langsung (opsional)

Jika tidak menggunakan Docker untuk Video Worker, jalankan di terminal terpisah.

macOS:

```bash
brew install ffmpeg tesseract
cd apps/video-worker
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Windows PowerShell:

```powershell
cd apps/video-worker
py -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Health check worker: http://localhost:8000/health. Untuk OCR, pastikan `ffmpeg_available`, `ffprobe_available`, dan `tesseract_available` semuanya `true`.

### 6. Jalankan PostgreSQL untuk Audit History

```bash
docker compose up -d postgres
```

- PostgreSQL: `localhost:5433` (container internal port 5432)
- Redis: `localhost:6379` (container internal port 6379)
- Video Worker: `localhost:8000`

PostgreSQL diperlukan untuk fitur Audit History v0.9.0. Redis tetap diperlukan untuk antrean Video Processing dan AI Review. Jika PostgreSQL tidak tersedia, proses import dan perhitungan lokal masih dapat berjalan, tetapi penyimpanan audit/histori akan menampilkan peringatan dan tidak dapat menyimpan record sampai database tersedia.

Tabel database dibuat otomatis oleh API saat Audit History pertama kali digunakan. Pengaturan koneksi berasal dari `DATABASE_URL` di `.env` root.

## Alur penggunaan GPS Audit

1. Buka **Import Data**.
2. Import file KMZ Geo Tracker pada kartu **GPS Track**.
3. Import Customer Master XLSX pada kartu **Customer Master**.
4. Periksa jumlah titik GPS, pelanggan, agen, dan toko.
5. Klik **Jalankan GPS Audit**.
6. Periksa ringkasan, tabel stop utama, confidence, dan warning pada **Audit Runs**.
7. Klik **Download JSON** untuk menyimpan `gps-audit.json`.

### Format Customer Master XLSX

| Kode Pelanggan | Nama Toko / Pemilik | Jenis | Latitude | Longitude |
|---|---|---|---:|---:|
| BJ0831 | Contoh Toko | T | -7.299365 | 111.953718 |
| BJ0033 | Contoh Agen | A | -7.300000 | 111.954000 |

Format alternatif: satu kolom `LatLong` dengan urutan `latitude, longitude`. Pastikan kolom kode pelanggan diformat sebagai **Text** agar nol di depan tidak hilang. Jenis A, S, dan WS dikategorikan sebagai agen; jenis lainnya dikategorikan sebagai toko.

## Cara kerja stop detection

- Menggunakan seluruh titik `tracks[].points[]` secara berurutan; Geo Tracker Placemark tidak dipakai sebagai sumber final stop.
- Titik dianggap stationary bila speed ≤ 1.5 m/s. Jika speed metadata tidak tersedia, aplikasi menghitung perkiraan speed dari pasangan koordinat dan timestamp berurutan.
- Titik digabung ke cluster selama berada dalam radius 50 m dari median center dan jeda observasi tidak lebih dari 240 detik.
- Segmen terpisah dapat digabung bila jeda antarsegmen ≤ 120 detik dan jarak center ≤ 50 m.
- Stop KMZ untuk pengukuran durasi memiliki durasi ≥ 180 detik. Aktivitas di bawah ambang ini diabaikan dan tidak dibuat menjadi kandidat kunjungan singkat.
- Jika terdapat jeda sampel ≥ 300 detik dan jarak koordinat sebelum/sesudah jeda ≤ 50 m, sistem mengklasifikasikannya sebagai **indikasi GPS Stop hasil inferensi**, bukan GPS Gap.
- Indikasi stop hasil inferensi diberi confidence LOW karena dua titik ujung saja tidak membuktikan perangkat terus berada di lokasi tersebut selama jeda. Supervisor wajib memverifikasi sebelum memutuskan pelanggaran.
- Jeda ≥ 300 detik dengan jarak titik ujung > 50 m tetap menjadi kandidat GPS Gap; GPS Gap tetap merupakan indikasi kehilangan kontinuitas data, bukan bukti otomatis pelanggaran.
- Customer match memakai jarak dari median center ke koordinat pelanggan dengan geofence 50 m.
- Area pabrik memiliki geofence 100 m dan dikecualikan dari pelanggaran. Kehadiran awal/akhir di geofence pabrik ditampilkan terpisah, tidak dianggap sebagai bukti diam terus-menerus.
- Batas durasi agen 15 menit; toko 10 menit. Jika sebuah cluster memuat campuran agen dan toko dengan batas waktu berbeda, statusnya `REVIEW_MIXED_CUSTOMER_TYPES`.

Confidence GPS adalah indikator kualitas sampel, bukan probabilitas kunjungan benar. Banyak koordinat berulang, jeda panjang, atau jumlah sampel sedikit dapat menurunkan confidence. Hasil GPS match saja belum membuktikan kunjungan; perlu video wajib pada milestone validasi video.

## API endpoints

NestJS API:

- `GET /api/health`
- `POST /api/imports/gps-track` — multipart field `file`, format `.kmz`
- `POST /api/imports/customers` — multipart field `file`, format `.xlsx` atau `.xlsm`
- `POST /api/audit/gps` — JSON body `{ "gpsTrack": ..., "customerMaster": ..., "parameters": {} }`; mengembalikan objek `gps-audit.json`.
- `POST /api/audits` — membuat draft audit persisten.
- `GET /api/audits?search=&status=&limit=&offset=` — mencari dan memuat histori audit secara bertahap.
- `GET /api/audits/:auditId` — metadata, artifact, dan event suatu audit.
- `PATCH /api/audits/:auditId` — memperbarui metadata/status audit.
- `PUT /api/audits/:auditId/artifacts/:artifactKey` — menyimpan artifact JSON ke storage lokal.
- `GET /api/audits/:auditId/artifacts/:artifactKey` — memulihkan artifact JSON.
- `DELETE /api/audits/:auditId/artifacts/:artifactKey` — menghapus artifact yang sudah tidak berlaku.
- `POST /api/audits/:auditId/events` — mencatat aktivitas audit.
- `POST /api/videos/probe` — multipart field `file`; meneruskan inspeksi video ke Python worker.
- `POST /api/videos/batches` — multipart `file` ZIP dan `lenId` opsional; membuat batch pemrosesan video.
- `GET /api/videos/batches?limit=10` — daftar batch terakhir.
- `GET /api/videos/batches/:batchId` — status batch dan status setiap video.
- `GET /api/videos/batches/:batchId/result` — hasil `video-processing.json` termasuk hasil pemrosesan CV per video.
- `GET /api/videos/batches/:batchId/cv-result` — hasil terstruktur `cv-detection.json`.
- `GET /api/videos/batches/:batchId/evidence/:videoId/:filename` — frame bukti JPEG.
- `GET /api/videos/batches/:batchId/videos/:videoId/stream` — stream video asli dengan dukungan HTTP byte-range untuk playback dan seeking.

Python Video Worker:

- `GET http://localhost:8000/health` — status FFmpeg, OCR, OpenCV, poster references, dan model opsional.
- `POST http://localhost:8000/probe` — multipart field `file`; inspeksi metadata dan OCR overlay.
- `POST http://localhost:8000/computer-vision` — multipart field `file`; deteksi poster, manusia, dan scene toko.

## Video metadata dan OCR (v0.1.3)

Endpoint video probe membaca metadata dengan FFprobe. Jika GPS tag tidak ditemukan, worker mengambil frame menggunakan FFmpeg (default 1 FPS, maksimum 30 frame), lalu membaca koordinat dan timestamp overlay dengan Tesseract OCR. Hasil `gps_extraction.status` berupa `FOUND_METADATA`, `FOUND_OVERLAY_OCR`, atau `NOT_FOUND`. Timestamp overlay diasumsikan `Asia/Jakarta`. Koordinat OCR belum dianggap sebagai lokasi valid sampai dicocokkan dengan Customer Master dan GPS track.

## Regression test GPS Engine v0.2.0

GPS Audit Engine dijalankan terhadap dataset Kurniawan tanggal 21 November 2026 (9.167 titik GPS dan Customer Master 53 pelanggan). Hasil regresi:

- 9 main stops
- 4 customer-match stops
- 4 stops di luar customer geofence
- 1 factory stop
- Short-visit candidates are no longer generated or investigated.
- 0 time violations
- total tracking 9 jam 00 menit 27 detik; jarak lintasan 124,383 km

Angka tersebut adalah hasil uji dataset referensi, bukan nilai tetap untuk setiap LEN. Dataset dan kualitas GPS lain dapat menghasilkan hasil berbeda.

## Batasan dan keamanan

- File KMZ/XLSX asli tetap tidak disimpan; data hasil parsing JSON disimpan sebagai artifact selama alur audit berjalan.
- Default ukuran JSON request GPS audit adalah 50 MB.
- Jangan memasukkan `OPENAI_API_KEY` ke frontend. Jika OpenAI diaktifkan, kunci hanya digunakan oleh backend; mode default `mock` tidak membutuhkan kunci.
- Video dan data lokasi merupakan data operasional sensitif. Deployment produksi memerlukan kontrol akses, enkripsi, retensi, audit log, dan kebijakan penghapusan.

## Poster reference assets

Tiga gambar referensi resmi sudah ditempatkan pada `apps/video-worker/assets/posters/`:

- `banner_pb.jpeg`
- `poster_pb.jpeg`
- `poster_pl.jpeg`

Computer Vision v0.4.2 menggunakan ketiga referensi ini untuk poster matching. Poster matching tidak membutuhkan download model eksternal.

## Troubleshooting

### Dependency ERESOLVE

Project menggunakan NestJS 12 dan TypeScript `^6.0.3`. Jangan melewati konflik menggunakan `--force` atau `--legacy-peer-deps`. Jika instalasi parsial gagal:

```bash
rm -rf node_modules package-lock.json
npm install
```

### Upgrade ke v0.8.0

1. Stop proses `npm run dev`.
2. Backup folder project dan folder `storage/`.
3. Extract source v0.8.0 ke folder project baru.
4. Salin `.env`, `storage/`, dan `apps/video-worker/models/` dari backup bila tersedia.
5. Jalankan `npm install` dari root project.
6. Jalankan `npm run build` untuk memverifikasi seluruh workspace.
7. Jalankan `npm run dev`.
8. Buat audit baru melalui menu **New Audit** dan ikuti lima tahap workflow.

Frontend v0.8.0 mempertahankan endpoint dan logika backend v0.7.0. Map Viewer memerlukan koneksi internet untuk Leaflet CDN dan tile OpenStreetMap.

### Upgrade ke v0.7.0

1. Stop proses `npm run dev`.
2. Backup folder project saat ini.
3. Extract full source v0.7.0 ke folder baru.
4. Salin `.env` lokal, `storage/`, dan `apps/video-worker/models/` dari backup agar konfigurasi, batch, evidence frame, serta bobot model yang telah diunduh tetap tersedia.
5. Pastikan `.env` berisi `AI_PROVIDER=mock` untuk pengujian tanpa API key.
6. Jalankan `npm install`.
7. Rebuild service yang berubah: `docker compose up -d --build redis video-worker`.
8. Jalankan `npm run dev`.
9. Saat membuat audit baru, isi LEN ID di panel Identitas Audit GPS dan gunakan LEN ID identik pada Video Visit Batch.

Peta membutuhkan koneksi internet ke Leaflet CDN dan OpenStreetMap. Jika hanya menguji backend atau ingin bekerja offline, import, GPS Audit, Video Processing, dan JSON export tetap dapat dijalankan tanpa Map Viewer.

Jangan menjalankan `docker compose down -v` saat upgrade karena perintah itu menghapus volume database dan Redis. Simpan folder backup sampai versi baru berhasil diuji.


## v0.4.2 Multi-reference Poster Evaluation

Setiap referensi (`banner_pb`, `poster_pb`, `poster_pl`) dinilai secara terpisah. Kandidat branding kendaraan tidak lagi menyingkirkan poster toko yang cocok dengan referensi lain. Detail kandidat sekunder dan alasan vehicle overlap ditampilkan di dashboard.

## v0.4.1 Poster Context Guard

Kecocokan banner/poster yang hanya muncul pada satu frame tidak lagi berstatus `DETECTED` (menjadi `REVIEW`). Untuk mencegah stiker/livery mobil box dianggap banner toko, instal model deteksi kendaraan:

```bash
docker compose exec video-worker python scripts/download_cv_models.py --vehicle-only
docker compose restart video-worker
```

YOLOX mendeteksi kelas kendaraan COCO. Bila kandidat poster bertumpang tindih dengan bounding box kendaraan, hasil poster menjadi `REVIEW` (`POSTER_CANDIDATE_OVERLAPS_VEHICLE`). Proses batch baru diperlukan untuk memperoleh hasil Computer Vision yang diperbarui.


### Manual verification v1.3.0

Supervisor/Admin can save per-criterion overrides for video findings (`poster`, `human`, `shop`, `coordinateQuality`, `customerMatch`, `gpsStopMatch`). The source result remains unchanged; `manual_overrides`, notes, reviewer, decision timestamp, and event history are stored separately in PostgreSQL. A changed source fingerprint clears stale overrides on the next case synchronization. Scope mismatch is never overrideable.


## v1.6.6 Poster Sampling and Audit Identity

Poster Computer Vision now samples at 2 FPS (one frame every 0.5 seconds), up to 240 frames per video. OCR remains at 1 FPS. Audit setup records sales name, operational LEN label, and vehicle identity; a unique Audit ID is generated automatically and used to link GPS and video processing.


## v1.6.7 Manual Customer Linking

In Investigation Findings, Supervisor/Admin can optionally select a customer from the imported Customer Master while correcting Customer Match. When Customer Match is saved as PASS with a selected customer, the saved effective Final Audit links the video to that customer in Map Viewer. Without a selection, PASS does not create a customer link. The original system finding remains unchanged; the manual association is stored in the review case JSONB overrides and event history.


## v1.6.8 Reuse Previous Audit

Pada tahap Upload Video di New Audit, pengguna dapat memilih batch dari Audit History yang sudah menyelesaikan Video Processing dan AI Evidence Review. Backend memeriksa status seluruh video, status akhir AI Review, keberadaan file video, dan keberadaan frame evidence sebelum mengizinkan reuse. Metadata provider/model AI Review dibaca dari hasil per-video tersimpan agar perubahan konfigurasi AI setelah audit sumber tidak mengubah interpretasi hasil reuse.

Reuse menggunakan `videoBatchId` sumber tanpa menyalin atau mengubah manifest, video, atau evidence. Artifact pemrosesan dan CV disimpan kembali sebagai snapshot pada audit baru; `video-validation.json` audit baru mencatat identitas audit/batch sumber dan menggunakan LEN ID audit baru untuk pemeriksaan scope. Final Audit tetap dijalankan ulang dan tetap memverifikasi tanggal rekaman video terhadap tanggal GPS. Manual correction serta Final Audit dari audit sumber tidak disalin.

## v1.6.13 — Final Audit & Investigation Decision Flow

- Investigation now creates one explicit customer-visit finding for each Customer Master customer without a valid, linked visit video.
- Reviewers can mark a missing visit VALID (accepted exception) or INVALID (violation), and attach a video evidence reference for field-access exceptions.
- GPS Stop cluster details list every matched customer and its individual 10/15-minute allowance.
- Review outcomes are consumed by the final report and completion state rather than remaining isolated review metadata.
- The final report includes sales, LEN, vehicle, customer coverage, invalid visits, invalid stops, total stop-violation minutes, and the penalty total.
- Penalty: first 90 violation minutes are tolerated; every additional started 30-minute block costs IDR 5,000.

See `docs/final-audit-policy-v1.6.13.md` for the detailed rules.


## Web routes (v1.7.0)

Audit History pagination, server-side search, filtering, date presets, and table sorting are included in v1.7.1. See `docs/audit-history-v1.7.1.md`.

| Page | Path |
|---|---|
| Dashboard | `/dashboard` |
| Audit History | `/audits` |
| New Audit | `/audits/new` |
| Audit Results | `/audits/:auditId/results` |
| Investigation | `/audits/:auditId/investigation` |
| Map & Visit Investigation | `/audits/:auditId/map` |
| Final Audit Report | `/audits/:auditId/report` |
| Settings | `/settings` |

Audit-scoped URLs restore the selected audit when opened directly or refreshed. Browser Back and Forward update the active page.
