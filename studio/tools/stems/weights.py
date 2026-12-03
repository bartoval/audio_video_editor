"""SCNet weights for the WebGPU engine (ADR 010): one binary file plus a manifest.

Reads the original PyTorch checkpoint (torch.save zip: a pickle plus raw storages)
without torch, and writes every tensor as little-endian float32 (or float16, --dtype), each at an offset
aligned to 256 bytes (WebGPU's storage buffer offset alignment). Names and layouts
stay PyTorch's, except the LSTMs (ADR 011): each one becomes `<lstm>.fused_weight`
[2, input + hidden, 4 * hidden] (per direction, [W_ih; W_hh] transposed, the four gates of a
unit adjacent) and `<lstm>.fused_bias` [2, 4 * hidden] (b_ih + b_hh, same order); and each
decoder FusionLayer's convolution, whose input is [x, x], becomes `<conv>.folded_weight`
[2C, C, 3, 3], the sum of its two input halves.

    .venv/bin/python -I tools/stems/weights.py --checkpoint SCNet-large.th \\
        --out .stems/scnet-large   # writes weights.bin and weights.json
"""

import argparse
import hashlib
import json
import pickle
import re
import zipfile
from collections import OrderedDict
from pathlib import Path

import numpy as np

ALIGN = 256
DTYPES = {"FloatStorage": np.float32, "HalfStorage": np.float16, "LongStorage": np.int64}


class Checkpoint(pickle.Unpickler):
    """torch.load for plain tensors: storages come from the zip, tensors are numpy views."""

    def __init__(self, archive: zipfile.ZipFile, prefix: str):
        super().__init__(archive.open(f"{prefix}/data.pkl"))
        self.archive = archive
        self.prefix = prefix

    def find_class(self, module, name):
        if (module, name) == ("torch._utils", "_rebuild_tensor_v2"):
            return rebuild_tensor
        if module == "torch" and name in DTYPES:
            return name
        if (module, name) == ("collections", "OrderedDict"):
            return OrderedDict
        raise pickle.UnpicklingError(f"unexpected object in checkpoint: {module}.{name}")

    def persistent_load(self, pid):
        _, storage_type, key, _location, _numel = pid
        data = self.archive.read(f"{self.prefix}/data/{key}")
        return np.frombuffer(data, dtype=np.dtype(DTYPES[storage_type]).newbyteorder("<"))


def rebuild_tensor(storage, offset, size, stride, *_):
    item = storage.itemsize
    view = np.lib.stride_tricks.as_strided(storage[offset:], shape=size, strides=[s * item for s in stride])
    return np.array(view)  # contiguous copy


def load(path: Path) -> "OrderedDict[str, np.ndarray]":
    with zipfile.ZipFile(path) as archive:
        prefix = next(n for n in archive.namelist() if n.endswith("/data.pkl")).rsplit("/", 1)[0]
        state = Checkpoint(archive, prefix).load()
    return state.get("best_state", state)


def fuse_lstms(state: "OrderedDict[str, np.ndarray]") -> "OrderedDict[str, np.ndarray]":
    """Replaces each bidirectional LSTM's eight tensors by the engine's fused weight and bias."""
    prefixes = [name.removesuffix(".weight_ih_l0") for name in state if name.endswith(".weight_ih_l0")]
    fused = OrderedDict((name, tensor) for name, tensor in state.items() if not name.startswith(tuple(prefixes)))
    for prefix in prefixes:
        weights, biases = [], []
        for suffix in ["l0", "l0_reverse"]:
            # PyTorch rows: gate * hidden + unit (gates i, f, g, o); columns: inputs, then hidden
            joined = np.concatenate([state[f"{prefix}.weight_ih_{suffix}"], state[f"{prefix}.weight_hh_{suffix}"]], axis=1)
            gates, depth = 4, joined.shape[1]
            hidden = joined.shape[0] // gates
            # -> [depth, unit, gate]: column unit * 4 + gate
            weights.append(joined.reshape(gates, hidden, depth).transpose(2, 1, 0).reshape(depth, gates * hidden))
            bias = state[f"{prefix}.bias_ih_{suffix}"] + state[f"{prefix}.bias_hh_{suffix}"]
            biases.append(bias.reshape(gates, hidden).T.reshape(gates * hidden))
        fused[f"{prefix}.fused_weight"] = np.stack(weights).astype(np.float32)
        fused[f"{prefix}.fused_bias"] = np.stack(biases).astype(np.float32)
    return fused


def fold_fusion_layers(state: "OrderedDict[str, np.ndarray]") -> "OrderedDict[str, np.ndarray]":
    """FusionLayer repeats its input on the channel axis: both weight halves see the same values."""
    folded = OrderedDict()
    for name, tensor in state.items():
        if re.fullmatch(r"decoder\.\d+\.0\.conv\.weight", name):
            half = tensor.shape[1] // 2
            folded[name.replace(".weight", ".folded_weight")] = tensor[:, :half] + tensor[:, half:]
        else:
            folded[name] = tensor
    return folded


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--checkpoint", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--dtype", choices=["float32", "float16"], default="float32",
                        help="stored precision; float16 halves the download, the engine computes in float32")
    parser.add_argument("--module", type=Path,
                        help="also write the manifest as a JavaScript module for the app (src/lib/stems/)")
    args = parser.parse_args()
    stored = "<f4" if args.dtype == "float32" else "<f2"

    state = fold_fusion_layers(fuse_lstms(load(args.checkpoint)))
    args.out.mkdir(parents=True, exist_ok=True)
    tensors = {}
    offset = 0
    with open(args.out / "weights.bin", "wb") as file:
        for name, tensor in state.items():
            if tensor.dtype != np.float32:
                raise SystemExit(f"{name}: expected float32, got {tensor.dtype}")
            file.write(b"\0" * (-offset % ALIGN))
            offset += -offset % ALIGN
            tensors[name] = {"offset": offset, "shape": list(tensor.shape)}
            data = tensor.astype(stored).tobytes()
            file.write(data)
            offset += len(data)
    manifest = {"source": args.checkpoint.name, "dtype": args.dtype, "align": ALIGN, "bytes": offset, "tensors": tensors}
    (args.out / "weights.json").write_text(json.dumps(manifest, indent=1))
    if args.module:
        digest = hashlib.sha256((args.out / "weights.bin").read_bytes()).hexdigest()
        args.module.write_text(
            "// @ts-check\n"
            f"// Generated by tools/stems/weights.py --dtype {args.dtype} --module: do not edit.\n"
            f"// The tensors of weights.bin ({offset} bytes, SHA-256 {digest}).\n"
            f"export const SHA256 = '{digest}';\n\n"
            "/** @type {import('./weights').WeightsManifest} */\n"
            f"export default {json.dumps(manifest, separators=(',', ':'))};\n"
        )
    params = sum(int(np.prod(t["shape"])) for t in tensors.values())
    print(f"{len(tensors)} tensors, {params:,} parameters, {offset / 2**20:.0f} MB in {args.out}")


if __name__ == "__main__":
    main()
