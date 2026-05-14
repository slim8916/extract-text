#!/usr/bin/env python3
import argparse
import json
import os
import sys
import tempfile
import time
from contextlib import redirect_stdout
from typing import Any, Dict, Iterable, List, Optional


RAPIDOCR_LANG = {
    "ch": "CH",
    "en": "EN",
    "latin": "LATIN",
    "japan": "JAPAN",
    "korean": "KOREAN",
    "eslav": "ESLAV",
    "cyrillic": "CYRILLIC",
    "arabic": "ARABIC",
    "devanagari": "DEVANAGARI",
    "th": "TH",
    "el": "EL",
    "ta": "TA",
    "te": "TE",
}

INSTALL_HINT = (
    "Install the lightweight backend in the extension directory with: "
    "python3 -m venv .venv && .venv/bin/python3 -m pip install -r requirements.txt"
)


def main() -> int:
    parser = argparse.ArgumentParser(description="Extract text from an image with PaddleOCR models.")
    parser.add_argument("--image", required=True, help="Image path to OCR")
    parser.add_argument("--backend", default="rapidocr", choices=("rapidocr", "paddleocr", "auto"))
    parser.add_argument("--lang", default="en", help="Language/profile code, for example en, latin, arabic")
    parser.add_argument("--scale", type=int, default=1, help="Integer preprocessing scale factor")
    parser.add_argument("--min-confidence", type=float, default=0.35)
    args = parser.parse_args()

    started = time.monotonic()
    temp_path = None

    try:
        image_path, temp_path = preprocess_image(args.image, max(1, min(args.scale, 4)))
        lines: List[Dict[str, Any]]
        backend_used: str

        with redirect_stdout(sys.stderr):
            if args.backend == "rapidocr":
                backend_used = "rapidocr"
                lines = run_rapidocr(image_path, args.lang)
            elif args.backend == "paddleocr":
                backend_used = "paddleocr"
                lines = run_paddleocr(image_path, args.lang)
            else:
                try:
                    backend_used = "rapidocr"
                    lines = run_rapidocr(image_path, args.lang)
                except Exception as rapid_error:
                    try:
                        backend_used = "paddleocr"
                        lines = run_paddleocr(image_path, args.lang)
                    except Exception as paddle_error:
                        raise RuntimeError(
                            f"RapidOCR failed: {rapid_error}. PaddleOCR failed: {paddle_error}"
                        ) from paddle_error

        lines = filter_and_sort_lines(lines, args.min_confidence)
        text = "\n".join(line["text"] for line in lines if line.get("text"))
        payload = {
            "ok": True,
            "backend": backend_used,
            "language": args.lang,
            "text": text,
            "lines": lines,
            "elapsed": round(time.monotonic() - started, 3),
        }
        print(json.dumps(payload, ensure_ascii=False))
        return 0
    except Exception as error:
        payload = {
            "ok": False,
            "error": str(error),
            "install_hint": INSTALL_HINT,
        }
        print(json.dumps(payload, ensure_ascii=False))
        return 2
    finally:
        if temp_path:
            try:
                os.unlink(temp_path)
            except OSError:
                pass


def preprocess_image(path: str, scale: int) -> tuple[str, Optional[str]]:
    if not os.path.exists(path):
        raise FileNotFoundError(path)

    if scale <= 1:
        return path, None

    try:
        from PIL import Image, ImageOps
    except ImportError as error:
        raise RuntimeError(f"Pillow is required when preprocessing scale is above 1. {INSTALL_HINT}") from error

    with Image.open(path) as image:
        image = ImageOps.exif_transpose(image).convert("RGB")
        width, height = image.size
        resampling = getattr(getattr(Image, "Resampling", Image), "LANCZOS")
        image = image.resize((width * scale, height * scale), resampling)

        with tempfile.NamedTemporaryFile(prefix="extract-text-", suffix=".png", delete=False) as handle:
            image.save(handle.name, "PNG")
            return handle.name, handle.name


def run_rapidocr(image_path: str, lang: str) -> List[Dict[str, Any]]:
    try:
        from rapidocr import RapidOCR
    except ImportError as error:
        raise RuntimeError(f"RapidOCR is not installed. {INSTALL_HINT}") from error

    params: Dict[str, Any] = {}
    try:
        from rapidocr import LangRec, ModelType, OCRVersion

        enum_name = RAPIDOCR_LANG.get(lang, lang.upper())
        if hasattr(LangRec, enum_name):
            params["Rec.lang_type"] = getattr(LangRec, enum_name)
        if hasattr(ModelType, "MOBILE"):
            params["Rec.model_type"] = ModelType.MOBILE
        if hasattr(OCRVersion, "PPOCRV5"):
            params["Rec.ocr_version"] = OCRVersion.PPOCRV5
    except Exception:
        params = {}

    engine = RapidOCR(params=params) if params else RapidOCR()
    result = engine(image_path)
    return parse_rapidocr_result(result)


def parse_rapidocr_result(result: Any) -> List[Dict[str, Any]]:
    if hasattr(result, "txts"):
        texts = getattr(result, "txts", None)
        scores = getattr(result, "scores", None)
        boxes = getattr(result, "boxes", None)
        if texts is None:
            texts = ()
        if scores is None:
            scores = ()
        if boxes is None:
            boxes = ()
        lines = []
        for index, text in enumerate(texts):
            score = value_at(scores, index)
            box = value_at(boxes, index)
            lines.append(make_line(text, score, box))
        return lines

    if isinstance(result, tuple) and result:
        result = result[0]

    lines = []
    for item in result or []:
        if not item:
            continue
        box = None
        text = None
        score = None

        if len(item) >= 3:
            box, text, score = item[0], item[1], item[2]
        elif len(item) == 2:
            box = item[0]
            rec = item[1]
            if isinstance(rec, (list, tuple)) and len(rec) >= 2:
                text, score = rec[0], rec[1]
            else:
                text = rec

        lines.append(make_line(text, score, box))
    return lines


def run_paddleocr(image_path: str, lang: str) -> List[Dict[str, Any]]:
    try:
        from paddleocr import PaddleOCR
    except ImportError as error:
        raise RuntimeError(
            "PaddleOCR is not installed. Install it with: python3 -m pip install --user paddleocr"
        ) from error

    init_attempts = [
        {
            "lang": lang,
            "use_doc_orientation_classify": False,
            "use_doc_unwarping": False,
            "use_textline_orientation": False,
            "text_detection_model_name": "PP-OCRv5_mobile_det",
        },
        {
            "lang": lang,
            "use_doc_orientation_classify": False,
            "use_doc_unwarping": False,
            "use_textline_orientation": False,
        },
        {
            "lang": lang,
            "use_angle_cls": False,
        },
    ]

    if lang == "en":
        init_attempts[0]["text_recognition_model_name"] = "en_PP-OCRv5_mobile_rec"
    elif lang == "ch":
        init_attempts[0]["text_recognition_model_name"] = "PP-OCRv5_mobile_rec"

    last_error = None
    ocr = None
    for kwargs in init_attempts:
        try:
            ocr = PaddleOCR(**kwargs)
            break
        except TypeError as error:
            last_error = error

    if ocr is None:
        raise RuntimeError(f"Could not initialize PaddleOCR: {last_error}")

    if hasattr(ocr, "predict"):
        return parse_paddleocr_v3_result(ocr.predict(image_path))

    return parse_paddleocr_v2_result(ocr.ocr(image_path, cls=False))


def parse_paddleocr_v3_result(results: Iterable[Any]) -> List[Dict[str, Any]]:
    lines = []
    for result in results or []:
        data = getattr(result, "json", None)
        if callable(data):
            data = data()
        elif data is None and hasattr(result, "to_dict"):
            data = result.to_dict()

        if not isinstance(data, dict):
            continue

        if "res" in data and isinstance(data["res"], dict):
            data = data["res"]

        texts = data.get("rec_texts") or []
        scores = data.get("rec_scores") or []
        boxes = data.get("rec_polys") or data.get("rec_boxes") or []

        for index, text in enumerate(texts):
            lines.append(make_line(text, value_at(scores, index), value_at(boxes, index)))
    return lines


def parse_paddleocr_v2_result(results: Iterable[Any]) -> List[Dict[str, Any]]:
    lines = []
    for page in results or []:
        if page is None:
            continue
        for item in page:
            if not item or len(item) < 2:
                continue
            box = item[0]
            rec = item[1]
            text = rec[0] if isinstance(rec, (list, tuple)) and len(rec) >= 1 else rec
            score = rec[1] if isinstance(rec, (list, tuple)) and len(rec) >= 2 else None
            lines.append(make_line(text, score, box))
    return lines


def filter_and_sort_lines(lines: List[Dict[str, Any]], min_confidence: float) -> List[Dict[str, Any]]:
    filtered = []
    for line in lines:
        text = str(line.get("text") or "").strip()
        if not text:
            continue

        score = line.get("score")
        if score is not None and score < min_confidence:
            continue

        line["text"] = text
        filtered.append(line)

    filtered.sort(key=lambda line: box_sort_key(line.get("box")))
    return filtered


def make_line(text: Any, score: Any, box: Any) -> Dict[str, Any]:
    score_value = to_float(score)
    return {
        "text": "" if text is None else str(text),
        "score": score_value,
        "box": to_jsonable(box),
    }


def value_at(values: Any, index: int) -> Any:
    if values is None:
        return None
    try:
        if index >= len(values):
            return None
        return values[index]
    except TypeError:
        return None


def to_float(value: Any) -> Optional[float]:
    if value is None:
        return None
    try:
        return round(float(value), 6)
    except (TypeError, ValueError):
        return None


def to_jsonable(value: Any) -> Any:
    if value is None:
        return None
    if hasattr(value, "tolist"):
        return value.tolist()
    if isinstance(value, tuple):
        return [to_jsonable(item) for item in value]
    if isinstance(value, list):
        return [to_jsonable(item) for item in value]
    if isinstance(value, dict):
        return {key: to_jsonable(item) for key, item in value.items()}
    return value


def box_sort_key(box: Any) -> tuple[float, float]:
    points = flatten_points(box)
    if not points:
        return (0.0, 0.0)
    xs = [point[0] for point in points]
    ys = [point[1] for point in points]
    return (min(ys), min(xs))


def flatten_points(box: Any) -> List[tuple[float, float]]:
    box = to_jsonable(box)
    if not isinstance(box, list):
        return []

    if len(box) == 4 and all(is_number(value) for value in box):
        x1, y1, x2, y2 = [float(value) for value in box]
        return [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]

    points = []
    for item in box:
        if isinstance(item, list) and len(item) >= 2 and is_number(item[0]) and is_number(item[1]):
            points.append((float(item[0]), float(item[1])))
    return points


def is_number(value: Any) -> bool:
    try:
        float(value)
        return True
    except (TypeError, ValueError):
        return False


if __name__ == "__main__":
    sys.exit(main())
