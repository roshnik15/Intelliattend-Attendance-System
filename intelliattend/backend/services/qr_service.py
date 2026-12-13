"""QR enrollment: generate course QR codes and decode uploaded QR images."""
import io
import secrets

import numpy as np
import qrcode
from PIL import Image

PREFIX = "INTELLIATTEND:"


def new_join_code() -> str:
    return secrets.token_hex(3).upper()  # e.g. 'A1B2C3'


def make_qr_png(join_code: str) -> bytes:
    img = qrcode.make(PREFIX + join_code)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def decode_qr(image_bytes: bytes) -> str:
    """Return the join code found in a QR image (via OpenCV)."""
    import cv2

    rgb = np.array(Image.open(io.BytesIO(image_bytes)).convert("RGB"))
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    data, _, _ = cv2.QRCodeDetector().detectAndDecode(bgr)
    if not data or not data.startswith(PREFIX):
        raise ValueError("No valid IntelliAttend QR code found in the image.")
    return data[len(PREFIX):]
