export const podcastPythonNarrationWorker = String.raw`
import base64
import io
import json
import re
import sys
import textwrap
from functools import partial
from pathlib import Path

engine, model_path, threads = sys.argv[1:]
root = Path(model_path)
threads = int(threads)
wire = sys.stdout
sys.stdout = sys.stderr


def emit(result):
    print(json.dumps(result), file=wire, flush=True)


import soundfile as sf

if engine == "supertonic":
    from supertonic import TTS

    model = TTS(
        model_dir=root, auto_download=False, model="supertonic-3",
        intra_op_num_threads=threads, inter_op_num_threads=1,
    )
    styles = {}
    sample_rate = model.sample_rate

    def generate(text, language, voice):
        if voice not in styles:
            styles[voice] = model.get_voice_style(voice)
        audio, _ = model.synthesize(text, voice_style=styles[voice], lang=language)
        return audio.squeeze()

elif engine == "chatterbox":
    import numpy as np
    import torch
    from chatterbox import mtl_tts
    from chatterbox.mtl_tts import (
        ChatterboxMultilingualTTS, Conditionals, MTLTokenizer, S3Gen, T3Config, VoiceEncoder
    )
    from safetensors.torch import load_file

    torch.set_num_threads(threads)
    torch.set_num_interop_threads(1)
    cpu = torch.device("cpu")
    voice_encoder = VoiceEncoder()
    voice_encoder.load_state_dict(torch.load(root / "ve.pt", map_location=cpu, weights_only=True))
    voice_encoder.eval()

    t3 = mtl_tts.T3(T3Config.multilingual())
    # The upstream loader retains this 2 GB checkpoint while loading S3Gen.
    t3.load_state_dict(load_file(root / "t3_mtl23ls_v3.safetensors"))
    t3.eval()

    s3gen = S3Gen()
    s3gen.load_state_dict(torch.load(root / "s3gen.pt", map_location=cpu, weights_only=True))
    s3gen.eval()

    tokenizer = MTLTokenizer(str(root / "grapheme_mtl_merged_expanded_v1.json"))
    builtin_voice = root / "conds.pt"
    conds = Conditionals.load(builtin_voice, map_location=cpu).to(cpu) if builtin_voice.exists() else None
    model = ChatterboxMultilingualTTS(t3, s3gen, voice_encoder, tokenizer, "cpu", conds=conds)
    sample_rate = model.sr
    voices = {"first": model.conds}
    standard_inference = s3gen.inference
    hebrew_inference = partial(standard_inference, n_cfm_timesteps=4)
    hebrew_configured = False
    frame_size = sample_rate // 10
    spectrum_window = np.hanning(frame_size)
    high_frequencies = np.fft.rfftfreq(frame_size, 1 / sample_rate) >= 4000

    def has_sustained_hiss(audio):
        frame_count = audio.size // frame_size
        if frame_count < 8:
            return False
        frames = audio[:frame_count * frame_size].reshape(-1, frame_size)
        power = np.abs(np.fft.rfft(frames * spectrum_window, axis=1)) ** 2
        loud = np.mean(frames ** 2, axis=1) > 0.025 ** 2
        bright = power[:, high_frequencies].sum(axis=1) >= 0.12 * power.sum(axis=1)
        # Ignore brief consonants. A sustained burst can otherwise be saved as speech.
        return bool(np.any(np.convolve(loud & bright, np.ones(8, dtype=np.int8), "valid") == 8))

    def configure_hebrew():
        from chatterbox.models.tokenizers import tokenizer
        from dicta_onnx.model import OnnxDiacritizationModel
        from onnxruntime import InferenceSession, SessionOptions
        from tokenizers import Tokenizer

        # Upstream calls Dicta without its required model path and suppresses the error.
        # Load the pinned tokenizer and weights locally so narration works offline.
        class LocalDiacritizer(OnnxDiacritizationModel):
            def __init__(self):
                self.tokenizer = Tokenizer.from_file(str(root / "dicta-tokenizer.json"))
                options = SessionOptions()
                options.intra_op_num_threads = threads
                self.session = InferenceSession(
                    str(root / "dicta-1.0.int8.onnx"), options, providers=["CPUExecutionProvider"]
                )
                self.input_names = [item.name for item in self.session.get_inputs()]
                self.output_names = [item.name for item in self.session.get_outputs()]

        diacritizer = LocalDiacritizer()
        tokenizer.add_hebrew_diacritics = lambda text: diacritizer.predict([text], None)[0]

    def generate(text, language, voice):
        global hebrew_configured
        if language == "he" and not hebrew_configured:
            configure_hebrew()
            hebrew_configured = True
        if voice not in voices:
            with torch.inference_mode():
                model.prepare_conditionals(root / "reference.ogg")
            voices[voice] = model.conds
        model.conds = voices[voice]
        parts = [
            part for sentence in re.split(r"(?<=[.!?。！？])\s+", text)
            for part in textwrap.wrap(sentence, width=280)
        ] if len(text) > 280 else [text]
        chunks = []
        for part in parts:
            s3gen.inference = hebrew_inference if language == "he" else standard_inference
            audio = model.generate(part, language_id=language).squeeze().numpy()
            if language == "he" and has_sustained_hiss(audio):
                s3gen.inference = standard_inference
                audio = model.generate(part, language_id=language).squeeze().numpy()
                if has_sustained_hiss(audio):
                    raise ValueError("Chatterbox generated sustained noise twice. Retry the audio.")
            chunks.append(audio)
        return np.concatenate(chunks)

elif engine == "kitten":
    from kittentts.onnx_model import KittenTTS_1_Onnx

    config = json.loads((root / "config.json").read_text(encoding="utf-8"))
    model = KittenTTS_1_Onnx(
        model_path=str(root / config["model_file"]),
        voices_path=str(root / config["voices"]),
        speed_priors=config["speed_priors"],
        voice_aliases=config["voice_aliases"],
    )
    sample_rate = 24000

    def generate(text, language, voice):
        return model.generate(text, voice=voice)

else:
    raise ValueError("Unknown narration model")

emit({"ready": True})
for line in sys.stdin:
    try:
        passage = json.loads(line)
        audio = generate(passage["text"], passage["language"], passage["voice"])
        if audio.size == 0:
            raise ValueError("The narrator returned no audio.")
        with io.BytesIO() as wav:
            sf.write(wav, audio, sample_rate, format="WAV", subtype="PCM_16")
            emit({"wav": base64.b64encode(wav.getvalue()).decode("ascii")})
    except Exception as exc:
        emit({"error": str(exc)})
`;
