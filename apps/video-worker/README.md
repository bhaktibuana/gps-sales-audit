# Video Worker

**Current version: v0.5.1**

FastAPI service untuk inspeksi video, pembacaan GPS metadata, dan fallback OCR pada koordinat/timestamp overlay.

## Fitur milestone 0.2

- FFprobe membaca durasi, resolusi, codec, frame rate, creation time, dan tag GPS jika tersedia.
- Jika GPS metadata tidak ditemukan, FFmpeg mengambil sampel frame (default 1 FPS, maksimum 30 frame).
- Jika timestamp metadata tidak ada, overlay OCR juga dijalankan untuk mencoba mengambil timestamp rekaman.
- Pillow melakukan crop dan peningkatan kontras pada area overlay di kanan bawah frame.
- Tesseract OCR membaca koordinat dan timestamp overlay.
- Koordinat dari beberapa frame digabung menggunakan median dan diperiksa konsistensinya.
- Koordinat yang menyimpang lebih dari 75 meter dari median ditandai sebagai outlier.
- Timestamp antar-frame diperiksa urutannya; timezone overlay secara default diasumsikan `Asia/Jakarta`.
- Sumber koordinat ditandai secara eksplisit sebagai `VIDEO_METADATA` atau `VIDEO_OVERLAY_OCR`.

## Menjalankan dengan Docker (direkomendasikan)

Dari root project:

```bash
docker compose up -d --build video-worker
```

Worker akan memasang FFmpeg, FFprobe, Tesseract OCR (English), dan Python dependencies.

## Menjalankan secara lokal

macOS:

```bash
brew install ffmpeg tesseract
cd apps/video-worker
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Ubuntu/Debian:

```bash
sudo apt-get update && sudo apt-get install -y ffmpeg tesseract-ocr tesseract-ocr-eng
cd apps/video-worker
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Windows: install FFmpeg dan Tesseract OCR, tambahkan lokasi executable keduanya ke PATH, lalu install Python requirements dan jalankan Uvicorn.

## Endpoints

- `GET /health` — status FFmpeg, FFprobe, Tesseract, dan konfigurasi OCR.
- `POST /probe` — multipart field `file`; membaca metadata dan otomatis menjalankan OCR fallback bila GPS metadata tidak ada (atau timestamp metadata tidak ada).

## Konfigurasi OCR

| Environment variable | Default | Keterangan |
|---|---:|---|
| `VIDEO_OVERLAY_TIMEZONE` | `Asia/Jakarta` | Timezone asumsi untuk teks timestamp overlay tanpa offset. |
| `OCR_SAMPLE_FPS` | `3` | Jumlah frame sampel per detik. |
| `OCR_MAX_FRAMES` | `90` | Batas maksimum frame yang diperiksa per video. |
| `OCR_TIMEOUT_SECONDS` | `12` | Timeout Tesseract per frame/crop. |
| `FFMPEG_PATH` | PATH | Override executable FFmpeg. |
| `FFPROBE_PATH` | PATH | Override executable FFprobe. |
| `TESSERACT_PATH` | PATH | Override executable Tesseract. |

## Cara membaca hasil

Response `gps_extraction.status`:

- `FOUND_METADATA`: koordinat ditemukan di metadata container/stream.
- `FOUND_OVERLAY_OCR`: metadata GPS tidak ada, koordinat berhasil dibaca dari overlay.
- `NOT_FOUND`: metadata dan OCR tidak menemukan koordinat.

Untuk hasil OCR, `coordinate.consistency_status` dapat berupa:

- `CONSISTENT`: seluruh observasi koordinat berada maksimal 75 meter dari median.
- `CONSISTENT_WITH_OUTLIERS`: setidaknya 80% observasi konsisten; observasi di luar ambang ditandai sebagai outlier.
- `INCONSISTENT`: terlalu banyak koordinat yang berbeda.
- `INSUFFICIENT_OBSERVATIONS`: hanya satu observasi koordinat ditemukan.

**Penting:** koordinat overlay adalah teks visual dan bukan bukti GPS yang tahan manipulasi. Hasilnya wajib dicocokkan dengan Customer Master serta GPS track sales. Timestamp overlay tanpa timezone eksplisit diasumsikan Asia/Jakarta dan harus diverifikasi terhadap sumber waktu lain.

## Computer Vision (v0.4.2)

Endpoint `POST /computer-vision` melakukan sampling frame lalu menjalankan pemeriksaan bukti awal dan konteks:

- **Poster/banner:** pencocokan fitur SIFT + homography + appearance correlation terhadap `banner_pb`, `poster_pb`, dan `poster_pl` yang dibundel. Kandidat yang hanya muncul pada satu frame tetap `REVIEW`.
- **Konteks kendaraan:** YOLOX-S COCO mendeteksi mobil, motor, bus, dan truk. Jika bounding box kandidat poster overlap kuat dengan kendaraan, kandidat ditandai `REVIEW` (`POSTER_CANDIDATE_OVERLAPS_VEHICLE`), bukan dianggap poster toko.
- **Manusia:** OpenCV Zoo MediaPipe person detector jika model sudah diunduh. Jika tidak tersedia, HOG fallback hanya memberikan kandidat `REVIEW`/`INCONCLUSIVE`; bukan keputusan deteksi final.
- **Lingkungan toko:** Places365 scene classifier. Output `DETECTED`/`REVIEW` adalah indikasi kategori scene, bukan bukti final bahwa lokasi tersebut toko pelanggan.

### Mengunduh model opsional

Dari root project, jalankan:

```bash
# Model manusia, kendaraan, dan scene Places365 (Places365 dapat gagal jika server sumber sedang tidak tersedia)
docker compose exec video-worker python scripts/download_cv_models.py

# Untuk guard banner/stiker pada kendaraan saja:
docker compose exec video-worker python scripts/download_cv_models.py --vehicle-only
docker compose restart video-worker
```

Model disimpan pada `storage/cv-models/` di host melalui volume Docker. Poster matching tetap bekerja walaupun model person dan Places365 belum diunduh. Namun, jika model kendaraan belum tersedia, poster candidate sengaja berstatus `REVIEW` dan tidak otomatis dianggap valid. Setelah model tersedia, proses batch baru agar hasil video menggunakan model tersebut.

### Status hasil

- `DETECTED`: kandidat bukti terdeteksi oleh metode/model yang tersedia.
- `REVIEW`: ada kandidat visual tetapi belum cukup untuk keputusan otomatis.
- `NOT_DETECTED`: metode yang tersedia tidak menemukan bukti pada frame yang disampling.
- `INCONCLUSIVE`: metode fallback tidak cukup mampu menyimpulkan.
- `MODEL_UNAVAILABLE`: model yang diperlukan belum dipasang.
- `REJECTED_VEHICLE_SURFACE` pada `poster.contextValidation`: kandidat poster overlap dengan kendaraan; bukan bukti poster yang dipasang di toko.

Skor SIFT, HOG SVM, dan Places365 bukan probabilitas akurasi terkalibrasi. CV output tidak boleh langsung digunakan sebagai final decision.

## Poster sampling (v1.6.6)

Computer Vision mengambil sampel poster pada `CV_SAMPLE_FPS=2` (interval 0,5 detik) dengan batas `CV_MAX_FRAMES=240`. Untuk video yang lebih panjang dari 120 detik, FPS efektif otomatis diturunkan agar batas frame tidak terlampaui. OCR koordinat/timestamp berjalan terpisah pada `OCR_SAMPLE_FPS=3` dan `OCR_MAX_FRAMES=90` (dapat dioverride melalui environment). OCR mencoba beberapa area overlay, preprocessing kontras, serta PSM Tesseract 6/11/12/13 untuk meningkatkan peluang pembacaan koordinat.


### OCR coordinate consensus (v0.5.1)

- Coordinates are accepted only when at least two frame observations form a cluster within 75 metres and at least 80% of parsed coordinate observations belong to that cluster.
- Single observations and inconsistent clusters remain diagnostic-only and are not promoted to `gps_extraction.coordinate`.
- `coordinate_analysis` reports consensus counts/status, while `frame_ocr_diagnostics` preserves OCR text and parse flags for frames where coordinate parsing failed.

## Performance profiling (v1.6.31)

Overlay OCR now uses a staged search. It first checks the two most likely overlay crops
with PSM 6 and 11. If either the coordinate or timestamp is still missing, it expands
to the remaining crop variants and PSM modes. The fallback remains enabled for difficult
layouts; this is an optimization of the common path, not a reduction of the fallback
coverage. OCR responses include `ocr_attempts`, `fallback_frames`, and
`processing_duration_seconds` so runtime cost can be measured.

Computer-vision responses include `processingBreakdownSeconds` with frame extraction,
frame loading, poster, human, shop, vehicle, and evidence-building timings. Use these
measurements to identify the actual bottleneck before changing concurrency or model
backends. This release does not change audit decisions or enable CUDA implicitly.
