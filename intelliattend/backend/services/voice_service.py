"""Voice AI: Librosa audio loading + Resemblyzer speaker embeddings."""
import os
import tempfile

import numpy as np

from .. import config

_encoder = None


def _get_encoder():
    global _encoder
    if _encoder is None:
        try:
            from resemblyzer import VoiceEncoder
        except ImportError as exc:  # pragma: no cover
            raise RuntimeError("resemblyzer is not installed. See README.") from exc
        _encoder = VoiceEncoder()
    return _encoder


def embed_audio(audio_bytes: bytes) -> list:
    """Convert a short recording (wav/mp3/ogg/webm) to a 256-d speaker embedding."""
    import librosa
    from resemblyzer import preprocess_wav

    with tempfile.NamedTemporaryFile(delete=False, suffix=".wav") as tmp:
        tmp.write(audio_bytes)
        path = tmp.name
    try:
        wav, sr = librosa.load(path, sr=16000, mono=True)
    except Exception as exc:
        raise ValueError(f"Could not read audio: {exc}") from exc
    finally:
        os.unlink(path)

    if len(wav) < 16000 * 0.8:
        raise ValueError("Recording too short. Say the word 'Present' clearly.")
    wav = preprocess_wav(wav, source_sr=sr)  # trims silence, normalises volume
    if len(wav) == 0:
        raise ValueError("No speech detected in the recording.")
    return _get_encoder().embed_utterance(wav).tolist()


def verify_voice(audio_bytes: bytes, known_embedding: list):
    """1:1 verification using cosine similarity. Returns (matched, similarity)."""
    probe = np.array(embed_audio(audio_bytes))
    ref = np.array(known_embedding)
    sim = float(np.dot(probe, ref) / (np.linalg.norm(probe) * np.linalg.norm(ref)))
    return sim >= config.VOICE_SIMILARITY_THRESHOLD, round(sim, 4)
