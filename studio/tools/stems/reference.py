"""Reference tensors for the SCNet WebGPU engine (ADR 010).

Runs the SCNet ONNX model (identical to steammeros' native output) on one chunk of a
mixture and saves, as raw little-endian float32, the model input, the output of every
block (encoder, dual-path layers, feature conversions, decoder) and the separated audio.
The engine's tests compare against these files.

    python -m venv .venv && .venv/bin/pip install onnx onnxruntime numpy soundfile
    .venv/bin/python -I tools/stems/reference.py --model scnet-large.onnx \\
        --audio mixture.wav --start 5 --seconds 2 --out .stems/reference
"""

import argparse
import json
import re
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import soundfile as sf

SAMPLE_RATE = 44100
N_FFT = 4096
HOP = 1024
BINS = N_FFT // 2 + 1
SCALE = 1 / 64  # normalized=True: 1/sqrt(n_fft), both ways

# Blocks whose output is saved: the module path from the export's name scopes
BLOCKS = re.compile(
    r"^model\.("
    r"encoder\.\d+(\.(SDlayer\.convs\.\d|conv_modules\.\d(\.layers\.\d)?|globalconv))?"
    r"|separation_net\.(dp_modules\.\d(\.(norm_layers|lstm_layers|linear_layers)\.\d)?|feature_conversion\.\d)"
    r"|decoder\.\d(\.[01])?"
    r")$"
)


def model_padding(samples: int) -> int:
    """SCNet.forward(): up to a multiple of the hop, with an odd frame count before centering."""
    padding = HOP - samples % HOP
    if (samples + padding) // HOP % 2 == 0:
        padding += HOP
    return padding


def stft(channel: np.ndarray) -> np.ndarray:
    """torch.stft(n_fft 4096, hop 1024, rectangular window, center, reflect, normalized): [bins, frames]."""
    padded = np.pad(channel, N_FFT // 2, mode="reflect")
    frames = len(channel) // HOP + 1
    index = np.arange(N_FFT)[None, :] + HOP * np.arange(frames)[:, None]
    return (np.fft.rfft(padded[index], axis=1) * SCALE).T


def istft(spectrum: np.ndarray) -> np.ndarray:
    """Inverse of stft(), like torch.istft without `length`: hop * (frames - 1) samples."""
    frames = spectrum.shape[1]
    rows = np.fft.irfft(spectrum.T, n=N_FFT, axis=1) * N_FFT * SCALE
    total = N_FFT + HOP * (frames - 1)
    signal = np.zeros(total)
    cover = np.zeros(total)
    for f in range(frames):
        signal[f * HOP : f * HOP + N_FFT] += rows[f]
        cover[f * HOP : f * HOP + N_FFT] += 1
    return (signal / cover)[N_FFT // 2 : N_FFT // 2 + HOP * (frames - 1)]


def model_input(audio: np.ndarray) -> np.ndarray:
    """Stereo chunk [2, samples] -> [1, 4, bins, frames]: left re, left im, right re, right im."""
    padded = np.pad(audio, ((0, 0), (0, model_padding(audio.shape[1]))))
    planes = []
    for channel in padded:
        spectrum = stft(channel)
        planes += [spectrum.real, spectrum.imag]
    return np.stack(planes)[None].astype(np.float32)


def block_outputs(model: onnx.ModelProto) -> dict[str, str]:
    """Saved name -> tensor: the last node of each block, plus each encoder's skip (its concat)."""
    outputs = {}
    for node in model.graph.node:
        meta = {p.key: p.value for p in node.metadata_props}
        scopes = eval(meta.get("pkg.torch.onnx.name_scopes", "[]"))  # a Python list literal
        for scope in scopes[1:-1]:
            if BLOCKS.match(scope):
                outputs[scope] = node.output[0]
        if node.op_type == "Concat" and len(scopes) > 2 and re.fullmatch(r"model\.encoder\.\d+", scopes[-2]):
            outputs[f"{scopes[-2]}.skip"] = node.output[0]
    return outputs


def save(out: Path, manifest: list, name: str, array: np.ndarray) -> None:
    file = re.sub(r"[^\w.-]", "_", name) + ".f32"
    np.ascontiguousarray(array, dtype="<f4").tofile(out / file)
    manifest.append({"name": name, "shape": list(array.shape), "file": file})


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", required=True, type=Path)
    parser.add_argument("--audio", required=True, type=Path, help="stereo mixture at 44.1 kHz")
    parser.add_argument("--start", type=float, default=0.0, help="chunk start, seconds")
    parser.add_argument("--seconds", type=float, default=2.0, help="chunk length")
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()

    audio, rate = sf.read(args.audio, dtype="float32", always_2d=True)
    if rate != SAMPLE_RATE or audio.shape[1] != 2:
        raise SystemExit(f"expected stereo at {SAMPLE_RATE} Hz, got {audio.shape[1]} channels at {rate} Hz")
    first = round(args.start * SAMPLE_RATE)
    chunk = audio[first : first + round(args.seconds * SAMPLE_RATE)].T

    # The separator normalizes by the mono downmix (unbiased std); here over the chunk
    mono = chunk.mean(axis=0)
    chunk = ((chunk - mono.mean()) / (mono.std(ddof=1) or 1.0)).astype(np.float32)
    spectrum = model_input(chunk)

    model = onnx.load(args.model)
    blocks = block_outputs(model)
    model.graph.output.extend(onnx.helper.make_tensor_value_info(t, onnx.TensorProto.FLOAT, None) for t in blocks.values())
    options = ort.SessionOptions()
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL  # keep every block's tensor
    session = ort.InferenceSession(model.SerializeToString(), options, providers=["CPUExecutionProvider"])
    names = [o.name for o in session.get_outputs()]
    results = dict(zip(names, session.run(names, {"spectrum": spectrum})))

    args.out.mkdir(parents=True, exist_ok=True)
    manifest = []
    save(args.out, manifest, "input.audio", chunk)
    save(args.out, manifest, "input.spectrum", spectrum)
    for name, tensor in blocks.items():
        save(args.out, manifest, name, results[tensor])
    stems = results["stems"]
    save(args.out, manifest, "output.spectrum", stems)

    # [1, 16, bins, frames]: channel 4 * stem + 2 * audio channel + (0 real, 1 imag)
    samples = chunk.shape[1]
    separated = np.stack([istft(stems[0, 2 * s] + 1j * stems[0, 2 * s + 1])[:samples] for s in range(8)])
    save(args.out, manifest, "output.audio", separated.reshape(4, 2, samples))

    info = {"sampleRate": SAMPLE_RATE, "samples": samples, "frames": spectrum.shape[3], "tensors": manifest}
    (args.out / "manifest.json").write_text(json.dumps(info, indent=1))
    size = sum((args.out / t["file"]).stat().st_size for t in manifest)
    print(f"{len(manifest)} tensors, {size / 2**20:.0f} MB in {args.out}")


if __name__ == "__main__":
    main()
