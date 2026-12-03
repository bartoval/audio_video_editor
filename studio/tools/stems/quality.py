"""Quality gate for the SCNet WebGPU engine (ADR 011): SDR on excerpts with true sources.

    prepare  writes each <item>/mixture.wav of the excerpts as raw planar float32 for the browser
             test (tests/stems/quality.test.js), which writes its stems to <out>/results/webgpu.
    compare  for excerpts without true sources: how closely those stems match a native steammeros
             run (SDR of the WebGPU stems against the native ones); passes when every stem that is
             not silent agrees to at least 60 dB.
    score    SDR of those stems (--results, default <out>/results/webgpu) and of a native
             steammeros run against the true sources, the
             difference per item and stem, and the gate: each stem's median within 0.05 dB of
             native, no item more than 0.2 dB below it on any stem.

    .venv/bin/python -I tools/stems/quality.py prepare --excerpts ~/Projects/steammeros/data/excerpts
    .venv/bin/python -I tools/stems/quality.py score --excerpts ~/Projects/steammeros/data/excerpts \\
        --native .stems/results/native
"""

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

STEMS = ["drums", "bass", "other", "vocals"]
DELTA = 1e-7  # MDX'21 SDR definition, as steammeros/tools/sdr.py
SILENT_RMS = 1e-4  # true source this quiet: SDR is meaningless, skipped
MEDIAN_TOLERANCE = 0.05
ITEM_TOLERANCE = 0.2


def sdr(true: np.ndarray, estimate: np.ndarray) -> float:
    return float(10 * np.log10((np.sum(true**2) + DELTA) / (np.sum((true - estimate) ** 2) + DELTA)))


def items(excerpts: Path) -> list[Path]:
    return sorted(path for path in excerpts.iterdir() if (path / "mixture.wav").is_file())


def prepare(excerpts: Path, out: Path) -> None:
    (out / "excerpts").mkdir(parents=True, exist_ok=True)
    (out / "results" / "webgpu").mkdir(parents=True, exist_ok=True)
    manifest = []
    for item in items(excerpts):
        audio, rate = sf.read(item / "mixture.wav", dtype="float32", always_2d=True)
        np.ascontiguousarray(audio.T, dtype="<f4").tofile(out / "excerpts" / f"{item.name}.f32")
        manifest.append({"name": item.name, "channels": audio.shape[1], "samples": audio.shape[0], "sampleRate": rate})
    (out / "excerpts" / "manifest.json").write_text(json.dumps(manifest, indent=1))
    print(f"{len(manifest)} excerpts in {out / 'excerpts'}")


def webgpu_stems(path: Path, channels: int, samples: int) -> dict[str, np.ndarray]:
    data = np.fromfile(path, dtype="<f4").reshape(len(STEMS), channels, samples)
    return {stem: data[index].T for index, stem in enumerate(STEMS)}


def native_stems(folder: Path) -> dict[str, np.ndarray]:
    return {stem: sf.read(folder / f"{stem}.wav", dtype="float32", always_2d=True)[0] for stem in STEMS}


def score(excerpts: Path, out: Path, native: Path, results: Path) -> int:
    manifest = json.loads((out / "excerpts" / "manifest.json").read_text())
    rows = []
    for entry in manifest:
        name = entry["name"]
        result = results / f"{name}.f32"
        if not result.is_file():
            print(f"{name}: no WebGPU result, run the browser test first", file=sys.stderr)
            return 1
        ours = webgpu_stems(result, entry["channels"], entry["samples"])
        theirs = native_stems(native / name)
        for stem in STEMS:
            true = sf.read(excerpts / name / f"{stem}.wav", dtype="float32", always_2d=True)[0]
            agreement = sdr(theirs[stem], ours[stem])
            if np.sqrt(np.mean(true.astype(np.float64) ** 2)) < SILENT_RMS:
                rows.append((name, stem, None, None, agreement))
                continue
            rows.append((name, stem, sdr(true, ours[stem]), sdr(true, theirs[stem]), agreement))

    print(f"{'item':28s} {'stem':7s} {'webgpu':>8s} {'native':>8s} {'diff':>7s} {'vs native':>10s}")
    for name, stem, ours, theirs, agreement in rows:
        if ours is None:
            print(f"{name[:28]:28s} {stem:7s} {'-':>8s} {'-':>8s} {'-':>7s} {agreement:10.1f}")
        else:
            print(f"{name[:28]:28s} {stem:7s} {ours:8.3f} {theirs:8.3f} {ours - theirs:7.3f} {agreement:10.1f}")

    failures = []
    print(f"\n{'stem':7s} {'median webgpu':>14s} {'median native':>14s} {'diff':>7s} {'worst item diff':>16s}")
    for stem in STEMS:
        scored = [row for row in rows if row[1] == stem and row[2] is not None]
        ours = float(np.median([row[2] for row in scored]))
        theirs = float(np.median([row[3] for row in scored]))
        worst = min(row[2] - row[3] for row in scored)
        print(f"{stem:7s} {ours:14.3f} {theirs:14.3f} {ours - theirs:7.3f} {worst:16.3f}")
        if ours - theirs < -MEDIAN_TOLERANCE:
            failures.append(f"{stem}: median {ours - theirs:.3f} dB below native")
        if worst < -ITEM_TOLERANCE:
            failures.append(f"{stem}: an item {worst:.3f} dB below native")
    print("\ngate:", "pass" if not failures else "FAIL\n  " + "\n  ".join(failures))
    return 1 if failures else 0


AGREEMENT = 60.0  # dB: far below audibility, far above what a different algorithm would give


def compare(out: Path, native: Path, results: Path) -> int:
    manifest = json.loads((out / "excerpts" / "manifest.json").read_text())
    worst = np.inf
    print(f"{'item':28s} " + " ".join(f"{stem:>8s}" for stem in STEMS))
    for entry in manifest:
        name = entry["name"]
        ours = webgpu_stems(results / f"{name}.f32", entry["channels"], entry["samples"])
        theirs = native_stems(native / name)
        values = []
        for stem in STEMS:
            length = len(theirs[stem])  # native may be a sample shorter than the track
            reference = theirs[stem]
            if np.sqrt(np.mean(reference.astype(np.float64) ** 2)) < SILENT_RMS:
                values.append("       -")
                continue
            agreement = sdr(reference, ours[stem][:length])
            worst = min(worst, agreement)
            values.append(f"{agreement:8.1f}")
        print(f"{name[:28]:28s} " + " ".join(values))
    print(f"\nworst agreement {worst:.1f} dB")
    print("gate:", "pass" if worst >= AGREEMENT else f"FAIL (below {AGREEMENT:.0f} dB)")
    return 0 if worst >= AGREEMENT else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["prepare", "score", "compare"])
    parser.add_argument("--excerpts", required=True, type=Path, help="folders <item>/{mixture,drums,...}.wav")
    parser.add_argument("--out", type=Path, default=Path(".stems"))
    parser.add_argument("--native", type=Path, help="score: steammeros output, <item>/<stem>.wav")
    parser.add_argument("--results", type=Path, help="score: the WebGPU stems (default <out>/results/webgpu)")
    args = parser.parse_args()
    if args.command == "prepare":
        prepare(args.excerpts, args.out)
        return 0
    if not args.native:
        parser.error(f"{args.command} needs --native")
    results = args.results or args.out / "results" / "webgpu"
    if args.command == "compare":
        return compare(args.out, args.native, results)
    return score(args.excerpts, args.out, args.native, results)


if __name__ == "__main__":
    sys.exit(main())
