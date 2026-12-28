# Third-party model and software notices

The Computer Vision module can optionally download and use the following third-party model assets. The model files are not bundled in this repository; users download them explicitly with `python scripts/download_cv_models.py`.

## OpenCV Zoo MediaPipe Person Detection

Files:
- `person_detection_mediapipe_2023mar.onnx`
- `mp_persondet.py`
- `OPENCV_ZOO_LICENSE.txt`

Source: OpenCV Zoo, `models/person_detection_mediapipe`.

The OpenCV Zoo person-detection directory marks its files as Apache License 2.0. Retain the downloaded `OPENCV_ZOO_LICENSE.txt` alongside the model assets when redistributing the model/helper files.

## Places365 / GoogLeNet scene classifier

Files:
- `deploy_googlenet_places365.prototxt`
- `googlenet_places365.caffemodel`
- `categories_places365.txt`
- `PLACES365_LICENSE_NOTICE.txt`

Source: MIT CSAIL Places365 project.

The Places365 project code is distributed under the MIT license. The pretrained Places365 model weights are provided under Creative Commons Attribution 4.0 (CC BY 4.0) terms. Attribution:

> Zhou, B., Lapedriza, A., Khosla, A., Oliva, A., and Torralba, A. (2017). Places: A 10 Million Image Database for Scene Recognition. IEEE Transactions on Pattern Analysis and Machine Intelligence.

Project: https://github.com/CSAILVision/places365

Retain attribution and comply with CC BY 4.0 when using or redistributing the pretrained weights.

## OpenCV

The Python package installed by this project is `opencv-python-headless`. Review OpenCV's Apache 2.0 license and notices: https://github.com/opencv/opencv

## Important model limitations

- Detector scores, heuristic matching scores, and Places365 softmax outputs are not calibrated probabilities of correctness.
- Places365 is a scene classifier, not a shop-verification model. It can provide evidence such as `shopfront`, `market/indoor`, or `general_store/indoor`, but a reviewer must consider the full visual context.
- Poster feature matching can find visual similarity but cannot establish that a poster is physically installed at the customer's premises rather than shown on a screen or printed copy elsewhere.
- Human detection can miss occluded, small, seated, or partially visible people.
- These outputs are evidence for a later review/rule engine, not a final visit-validity decision.


## OpenCV Zoo YOLOX-S COCO Object Detection

Files:
- `object_detection_yolox_2022nov.onnx`
- `OPENCV_ZOO_YOLOX_LICENSE.txt`

Source: OpenCV Zoo, `models/object_detection_yolox`. The model directory publishes the YOLOX-S COCO detector and an Apache License 2.0 file. The detector includes COCO classes such as car, motorcycle, bus, and truck. It is used as a context guard to avoid accepting brand artwork that overlaps a detected vehicle.

Model source: https://huggingface.co/opencv/opencv_zoo/tree/main/models/object_detection_yolox
License: Apache License 2.0. Retain the downloaded license file when redistributing the model.

The COCO detector is not a perfect vehicle detector. A missed vehicle remains possible, so the detector is a context safeguard, not proof that a poster is mounted in a shop.
