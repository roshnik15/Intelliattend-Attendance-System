"""Face AI: OpenCV/PIL image loading + dlib-based face_recognition embeddings."""
import io

import numpy as np
from PIL import Image

from .. import config


def _fr():
    try:
        import face_recognition  # lazy import: heavy dependency (dlib)
        return face_recognition
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError(
            "face_recognition/dlib is not installed. See README for install steps."
        ) from exc


def _load_rgb(image_bytes: bytes) -> np.ndarray:
    img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    # Downscale very large photos for speed
    img.thumbnail((1280, 1280))
    return np.array(img)


def encode_single_face(image_bytes: bytes) -> list:
    """Return a 128-d embedding. Requires exactly one face in the image."""
    fr = _fr()
    rgb = _load_rgb(image_bytes)
    locations = fr.face_locations(rgb)
    if len(locations) == 0:
        raise ValueError("No face detected. Use good lighting and face the camera.")
    if len(locations) > 1:
        raise ValueError("Multiple faces detected. Only the student should be in the frame.")
    return fr.face_encodings(rgb, known_face_locations=locations)[0].tolist()


def verify_face(image_bytes: bytes, known_embedding: list):
    """1:1 verification. Returns (matched: bool, confidence: float 0-1)."""
    fr = _fr()
    probe = np.array(encode_single_face(image_bytes))
    dist = float(fr.face_distance([np.array(known_embedding)], probe)[0])
    confidence = max(0.0, min(1.0, 1.0 - dist))
    return dist <= config.FACE_DISTANCE_THRESHOLD, round(confidence, 4)


def identify_faces(image_bytes: bytes, known: dict):
    """1:N identification for a classroom photo.

    known: {student_id: embedding_list}
    Returns a list of (student_id, confidence) for every recognised face.
    """
    fr = _fr()
    if not known:
        return []
    rgb = _load_rgb(image_bytes)
    locations = fr.face_locations(rgb)
    encodings = fr.face_encodings(rgb, known_face_locations=locations)

    ids = list(known.keys())
    matrix = [np.array(known[i]) for i in ids]
    found = {}
    for enc in encodings:
        dists = fr.face_distance(matrix, enc)
        best = int(np.argmin(dists))
        if dists[best] <= config.FACE_DISTANCE_THRESHOLD:
            conf = round(float(max(0.0, 1.0 - dists[best])), 4)
            sid = ids[best]
            if sid not in found or conf > found[sid]:
                found[sid] = conf
    return list(found.items())
