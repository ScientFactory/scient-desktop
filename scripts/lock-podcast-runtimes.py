"""Regenerate with Python 3.11+ and uv. Review changed pins and hashes before committing."""
import json
import subprocess
import tempfile
from pathlib import Path

# The two Chatterbox source archives are installed separately without their demo
# dependencies. Include Perth's inference dependencies here as well.
models = {
    "supertonic": ["supertonic==1.3.1", "onnxruntime==1.24.4"],
    "kitten": [
        "kittentts @ https://github.com/KittenML/KittenTTS/releases/download/0.8.1/kittentts-0.8.1-py3-none-any.whl#sha256=482a436c4f1f3192153710376e459ff3689517ebcda7c2b051e2fd4187b41851",
        "onnxruntime==1.24.4", "torch==2.6.0", "wheel", "setuptools",
    ],
    "chatterbox": [
        "numpy==1.26.4", "librosa==0.11.0", "s3tokenizer==0.3.0", "transformers==5.2.0",
        "diffusers==0.29.0", "conformer==0.3.2", "safetensors==0.5.3", "pykakasi==2.3.0",
        "pyloudnorm==0.2.0", "omegaconf==2.4.0", "dicta-onnx==1.0.9", "pydub>=0.25.1",
        "PyYAML>=6.0", "soundfile>=0.12.0", "torch==2.6.0", "torchaudio==2.6.0",
        "setuptools", "wheel", "uv_build~=0.12.7",
    ],
}


def resolve(model, packages):
    windows = "platform_machine == 'AMD64'"
    if model == "supertonic":
        windows += " or platform_machine == 'ARM64'"
    with tempfile.TemporaryDirectory() as folder:
        Path(folder, "pyproject.toml").write_text(f"""
[project]
name = "scient-narrator"
version = "0"
requires-python = ">=3.11,<3.13"
dependencies = {json.dumps(packages)}

[tool.uv]
environments = [
    "sys_platform == 'darwin' and platform_machine == 'arm64'",
    "sys_platform == 'win32' and ({windows})",
    "sys_platform == 'linux' and (platform_machine == 'x86_64' or platform_machine == 'aarch64')",
]

[[tool.uv.index]]
name = "cpu"
url = "https://download.pytorch.org/whl/cpu"
explicit = true

[tool.uv.sources]
torch = [{{index="cpu", marker="sys_platform != 'darwin'"}}]
torchaudio = [{{index="cpu", marker="sys_platform != 'darwin'"}}]
""")
        subprocess.run(["uv", "lock"], cwd=folder, check=True)
        requirements = subprocess.check_output(
            ["uv", "export", "--frozen", "--no-emit-project", "--no-annotate", "--no-header"],
            cwd=folder, text=True,
        )
        return requirements.replace("\\\n    ", "").splitlines()


output = Path(__file__).resolve().parents[1] / "apps/desktop/src/electron/podcastRequirements.json"
output.write_text(json.dumps({m: resolve(m, deps) for m, deps in models.items()}, indent=2) + "\n")
