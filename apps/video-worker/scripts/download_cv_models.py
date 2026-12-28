#!/usr/bin/env python3
"""Download optional Computer Vision models into CV_MODELS_DIR.

Poster references are bundled with the application. This script downloads the
optional person detector, scene classifier, and YOLOX vehicle-context model.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODEL_DIR = Path(os.getenv("CV_MODELS_DIR", str(ROOT / "models"))).expanduser().resolve()
USER_AGENT = "GPS-Sales-Audit-CV-Model-Downloader/0.4.2"

ASSETS = {
    "person": [
        {
            "filename": "person_detection_mediapipe_2023mar.onnx",
            "urls": [
                "https://huggingface.co/opencv/opencv_zoo/resolve/main/models/person_detection_mediapipe/person_detection_mediapipe_2023mar.onnx",
            ],
            "min_bytes": 1_000_000,
            "sha256": "47fd5599d6fa17608f03e0eb0ae230baa6e597d7e8a2c8199fe00abea55a701f",
        },
        {
            "filename": "mp_persondet.py",
            "urls": [
                "https://huggingface.co/opencv/opencv_zoo/resolve/main/models/person_detection_mediapipe/mp_persondet.py",
            ],
            "min_bytes": 5_000,
            "sha256": None,
        },
        {
            "filename": "OPENCV_ZOO_LICENSE.txt",
            "urls": [
                "https://huggingface.co/opencv/opencv_zoo/resolve/main/models/person_detection_mediapipe/LICENSE",
                "https://raw.githubusercontent.com/opencv/opencv_zoo/main/models/person_detection_mediapipe/LICENSE",
            ],
            "min_bytes": 500,
            "sha256": None,
        },
    ],
    "vehicle": [
        {
            "filename": "object_detection_yolox_2022nov.onnx",
            "urls": [
                "https://huggingface.co/opencv/opencv_zoo/resolve/main/models/object_detection_yolox/object_detection_yolox_2022nov.onnx",
            ],
            "min_bytes": 30_000_000,
            "sha256": "c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063",
        },
        {
            "filename": "OPENCV_ZOO_YOLOX_LICENSE.txt",
            "urls": [
                "https://huggingface.co/opencv/opencv_zoo/resolve/main/models/object_detection_yolox/LICENSE",
            ],
            "min_bytes": 10_000,
            "sha256": None,
        },
    ],
    "shop": [
        {
            "filename": "deploy_googlenet_places365.prototxt",
            "urls": [
                "https://raw.githubusercontent.com/CSAILVision/places365/master/deploy_googlenet_places365.prototxt",
            ],
            "min_bytes": 10_000,
            "sha256": None,
        },
        {
            "filename": "googlenet_places365.caffemodel",
            "urls": [
                "https://places2.csail.mit.edu/models_places365/googlenet_places365.caffemodel",
                "http://places2.csail.mit.edu/models_places365/googlenet_places365.caffemodel",
            ],
            "min_bytes": 10_000_000,
            "sha256": None,
        },
        {
            "filename": "categories_places365.txt",
            "urls": [
                "https://raw.githubusercontent.com/CSAILVision/places365/master/categories_places365.txt",
            ],
            "min_bytes": 2_000,
            "sha256": None,
        },
        {
            "filename": "PLACES365_LICENSE_NOTICE.txt",
            "urls": [
                "https://raw.githubusercontent.com/CSAILVision/places365/master/LICENSE",
            ],
            "min_bytes": 500,
            "sha256": None,
        },
    ],
}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download_asset(asset: dict[str, object]) -> None:
    filename = str(asset["filename"])
    destination = MODEL_DIR / filename
    min_bytes = int(asset["min_bytes"])
    expected_hash = asset.get("sha256")
    if destination.exists() and destination.stat().st_size >= min_bytes:
        if expected_hash and sha256_file(destination) != expected_hash:
            destination.unlink()
        else:
            print(f"[SKIP] {filename} sudah tersedia ({destination.stat().st_size:,} bytes)")
            return

    urls = list(asset["urls"])
    errors: list[str] = []
    for url in urls:
        temporary = destination.with_suffix(destination.suffix + ".part")
        try:
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            print(f"[DOWNLOAD] {filename} dari {url}")
            with urllib.request.urlopen(request, timeout=90) as response, temporary.open("wb") as output:
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    output.write(chunk)
            size = temporary.stat().st_size
            if size < min_bytes:
                raise RuntimeError(f"File terlalu kecil: {size:,} bytes; minimum {min_bytes:,} bytes")
            if expected_hash:
                actual_hash = sha256_file(temporary)
                if actual_hash.lower() != str(expected_hash).lower():
                    raise RuntimeError(f"SHA-256 tidak cocok: {actual_hash}")
            temporary.replace(destination)
            print(f"[OK] {filename} ({size:,} bytes)")
            return
        except (OSError, urllib.error.URLError, TimeoutError, RuntimeError) as error:
            errors.append(f"{url}: {error}")
            temporary.unlink(missing_ok=True)
            print(f"[WARN] Download gagal: {error}", file=sys.stderr)

    raise RuntimeError(f"Gagal mengunduh {filename}:\n  " + "\n  ".join(errors))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--person-only", action="store_true", help="Unduh model person detector saja")
    parser.add_argument("--shop-only", action="store_true", help="Unduh model Places365 saja")
    parser.add_argument("--vehicle-only", action="store_true", help="Unduh model deteksi kendaraan saja")
    args = parser.parse_args()
    selected = [args.person_only, args.shop_only, args.vehicle_only]
    if sum(bool(item) for item in selected) > 1:
        parser.error("Pilih hanya satu opsi --person-only, --shop-only, atau --vehicle-only.")

    groups = ["person", "vehicle", "shop"]
    if args.person_only:
        groups = ["person"]
    elif args.shop_only:
        groups = ["shop"]
    elif args.vehicle_only:
        groups = ["vehicle"]

    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Model directory: {MODEL_DIR}")
    failures: list[str] = []
    for group in groups:
        print(f"\n=== {group.upper()} MODELS ===")
        for asset in ASSETS[group]:
            try:
                download_asset(asset)
            except Exception as error:
                failures.append(str(error))

    if failures:
        print("\nSebagian model gagal diunduh:", file=sys.stderr)
        for error in failures:
            print(f"- {error}", file=sys.stderr)
        print("Poster matching tetap dapat digunakan. Model yang gagal dapat dicoba ulang.", file=sys.stderr)
        return 1

    print("\nSemua model yang dipilih sudah tersedia.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
