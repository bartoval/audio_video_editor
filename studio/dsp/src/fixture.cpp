// A fixture built and rendered inside the module, so every runtime (Node, each browser, a native
// build) mixes exactly the same plan from exactly the same sources: what it renders is compared
// byte for byte. It touches every feature: mono and stereo, every fade curve, edge fades, pans
// left to right, clips starting and ending inside a block, every EQ band type and slope, tails,
// gate, compressor (after and before the EQ) and de-esser, a compared clip's levels swapping.
#include <stddef.h>
#include <stdint.h>

#include "dmath.h"
#include "dynamics.h"
#include "mixer.h"

#if defined(__wasm__)
#define EXPORT(name) extern "C" __attribute__((export_name(#name)))
extern "C" unsigned char __heap_base;
#else
#include <stdlib.h>
#define EXPORT(name) extern "C"
#endif

namespace {

using mixer::Record;

constexpr double RATE = 48000;
constexpr int SOURCES = 6;
float *rendered = nullptr;
uint32_t rendered_frames = 0;

#if defined(__wasm__)
uintptr_t top = 0;

// The fixture's own memory, from the heap's start: it never runs next to a JavaScript plan
void *take(size_t bytes) {
  if (!top) top = reinterpret_cast<uintptr_t>(&__heap_base);
  uintptr_t at = (top + 15) & ~static_cast<uintptr_t>(15);
  uintptr_t end = at + bytes;
  uintptr_t size = __builtin_wasm_memory_size(0) * 65536;
  if (end > size) __builtin_wasm_memory_grow(0, (end - size + 65535) / 65536);
  top = end;
  return reinterpret_cast<void *>(at);
}
void release_all() { top = 0; }
#else
void *blocks[SOURCES + 3];  // the sources, the plan, the swap, the render
int block_count = 0;
void *take(size_t bytes) {
  void *block = aligned_alloc(16, (bytes + 15) & ~static_cast<size_t>(15));
  blocks[block_count++] = block;
  return block;
}
void release_all() {
  while (block_count) free(blocks[--block_count]);
}
#endif

// A source of `seconds`: two partials and some noise, different for each seed
float *make_source(int seed, int channels, double seconds) {
  uint32_t frames = static_cast<uint32_t>(seconds * RATE);
  float *data = static_cast<float *>(take(frames * channels * 4));
  uint32_t noise = 12345u + static_cast<uint32_t>(seed) * 7919u;
  double f1 = 55.0 * (seed + 1), f2 = 330.0 + 97.0 * seed;
  for (uint32_t i = 0; i < frames; i++) {
    double t = i / RATE;
    noise = noise * 1664525u + 1013904223u;
    double n = (noise >> 8) / 16777216.0 - 0.5;
    double base =
        0.4 * dmath::sin(2 * dmath::PI * f1 * t) + 0.2 * dmath::sin(2 * dmath::PI * f2 * t);
    data[i * channels] = static_cast<float>(base + 0.1 * n);
    if (channels == 2)
      data[i * channels + 1] =
          static_cast<float>(0.3 * dmath::cos(2 * dmath::PI * f2 * t) - 0.1 * n);
  }
  return data;
}

struct Clip {
  int source;
  double start, source_start, source_end, gain, pan;
  double fade_in;
  int in_curve;
  double fade_out;
  int out_curve;
  int eq;  // index into EQS, -1: none
};

// type, frequency, gain, q, slope, on
constexpr double EQS[][4][6] = {
    {{1, 80, -2, 0.71, 12, 1}, {2, 120, -3, 1.4, 12, 1}, {2, 3000, 2, 1, 12, 1}, {4, 10000, 1.5, 0.71, 12, 1}},
    {{0, 120, 0, 0.71, 48, 1}, {5, 6000, 0, 2.5, 24, 1}, {3, 1000, 0, 8, 12, 1}, {2, 400, 9, 18, 12, 1}},
    {{0, 40, 0, 4, 24, 1}, {2, 2500, -12, 0.3, 12, 1}, {4, 12000, -6, 0.71, 12, 0}, {5, 300, 0, 0.71, 12, 1}},
};

constexpr Clip CLIPS[] = {
    {0, 0.0, 0.0, 3.0, 0.5, 0.0, 0.5, 1, 0.8, 1, 0},
    {1, 0.25 + 37.0 / RATE, 0.5, 3.5, 0.4, -1.0, 0.2, 0, 0.3, 0, 1},
    {2, 1.0 + 101.0 / RATE, 0.0, 2.0, 0.6, 1.0, 0.0, 1, 0.0, 1, 2},
    {3, 1.5, 1.0, 4.0, 0.3, -0.35, 1.0, 2, 1.0, 2, -1},
    {4, 2.0 + 127.0 / RATE, 0.0, 0.003, 0.7, 0.6, 0.0, 1, 0.0, 1, 1},  // shorter than two edges
    {5, 2.7, 0.25, 2.25, 0.5, 0.2, 0.05, 2, 1.5, 0, 0},                // mono
    {1, 3.3 + 64.0 / RATE, 2.0, 3.0, 0.8, 0.9, 0.0, 1, 0.0, 1, 1},
    {0, 4.0, 1.0, 1.0 + 6000.0 / RATE, 0.9, -0.8, 0.01, 0, 0.01, 2, 2},
};
constexpr int COUNT = static_cast<int>(sizeof CLIPS / sizeof CLIPS[0]);

Record make(uint32_t type, int32_t index, double v0 = 0, double v1 = 0, double v2 = 0,
            double v3 = 0, double v4 = 0, double v5 = 0) {
  return Record{type, index, -1, {v0, v1, v2, v3, v4, v5}};
}

inline int64_t frames_of(double seconds) {
  return static_cast<int64_t>(dmath::floor(seconds * RATE + 0.5));
}

}  // namespace

// The fixture mixed from `from` seconds for `seconds`: left then right, float32
EXPORT(fx_render) uintptr_t fx_render(double from, double seconds) {
  release_all();
  mixer::init(RATE);

  float *sources[SOURCES];
  double lengths[SOURCES] = {3.0, 4.0, 2.0, 5.0, 1.0, 3.0};
  for (int s = 0; s < SOURCES; s++) sources[s] = make_source(s, s == 5 ? 1 : 2, lengths[s]);

  // The plan: one group, as a whole plan is loaded
  Record *plan = static_cast<Record *>(take(sizeof(Record) * (3 + COUNT * 13)));
  int n = 0;
  plan[n++] = make(mixer::EDGE, -1, 0.004);
  for (int c = 0; c < COUNT; c++) {
    const Clip &clip = CLIPS[c];
    int channels = clip.source == 5 ? 1 : 2;
    int64_t file = frames_of(lengths[clip.source]);
    int64_t first = frames_of(clip.source_start);
    int64_t last = frames_of(clip.source_end);
    if (last > file) last = file;
    // Ids sorted in reverse of their list order: the sum follows the ids, not the list
    plan[n++] = make(mixer::VOICE_PLACE, c, clip.start, static_cast<double>(first),
                     static_cast<double>(last - first), clip.source_end - clip.source_start, 0,
                     COUNT - c);
    plan[n++] = make(mixer::VOICE_SOURCE, c, static_cast<double>(reinterpret_cast<uintptr_t>(
                                                 sources[clip.source])),
                     channels, static_cast<double>(file), 0, 0, 1);
    plan[n++] = make(mixer::VOICE_MIX, c, clip.gain, clip.pan);
    plan[n++] = make(mixer::VOICE_FADES, c, clip.fade_in, clip.in_curve, clip.fade_out,
                     clip.out_curve);
    if (clip.eq >= 0) {
      plan[n++] = make(mixer::VOICE_EQ, c, 4);
      for (int b = 0; b < 4; b++) {
        const double *band = EQS[clip.eq][b];
        plan[n++] = make(mixer::VOICE_BAND, c, band[0], band[1], band[2], band[3], band[4], band[5]);
      }
    }
    // Dynamics: a compressor on the first clip, a gate on the second, a de-esser on the third,
    // all three on the tapped one, its compressor before its EQ
    if (c == 1 || c == 3) plan[n++] = make(mixer::VOICE_GATE, c, 1, -30, -40, 1, 20, 80);
    if (c == 0 || c == 3) {
      plan[n++] = make(mixer::VOICE_COMPRESSOR, c, c == 3 ? 2 : 1, -24, 4, 6, 5, 80);
      plan[n++] = make(mixer::VOICE_MAKEUP, c, 2);
    }
    if (c == 2 || c == 3) plan[n++] = make(mixer::VOICE_DEESSER, c, 1, 5000, 8);
  }
  // A voice tapped (one with an EQ), so its meter runs too
  plan[n++] = make(mixer::TAP, 3);
  plan[n++] = Record{mixer::PLAY, -1, frames_of(from), {0, 0, 0, 0, 0, 0}};
  mixer::apply(plan, static_cast<uint32_t>(n));

  // Halfway, as a compared clip's versions swap: one fades out, the other comes in trimmed
  Record *swap = static_cast<Record *>(take(sizeof(Record) * 2));
  swap[0] = make(mixer::VOICE_LEVEL, 6, 0, -2);
  swap[1] = make(mixer::VOICE_LEVEL, 7, 1, -4);

  uint32_t blocks = static_cast<uint32_t>(seconds * RATE / mixer::BLOCK);
  rendered_frames = blocks * mixer::BLOCK;
  rendered = static_cast<float *>(take(rendered_frames * 2 * 4));
  for (uint32_t b = 0; b < blocks; b++) {
    if (b == blocks / 2) mixer::apply(swap, 2);
    const float *block = mixer::process(static_cast<int64_t>(b) * mixer::BLOCK);
    for (int i = 0; i < mixer::BLOCK; i++) {
      rendered[b * mixer::BLOCK + i] = block[i];
      rendered[rendered_frames + b * mixer::BLOCK + i] = block[mixer::BLOCK + i];
    }
  }
  return reinterpret_cast<uintptr_t>(rendered);
}

EXPORT(fx_frames) uint32_t fx_frames() { return rendered_frames; }

EXPORT(fx_release) void fx_release() { release_all(); }

// The module's own math, for the tests
EXPORT(dm_sin) double dm_sin(double x) { return dmath::sin(x); }
EXPORT(dm_cos) double dm_cos(double x) { return dmath::cos(x); }
EXPORT(dm_exp) double dm_exp(double x) { return dmath::exp(x); }
EXPORT(dm_log) double dm_log(double x) { return dmath::log(x); }

// --- The dynamics alone, in double, for the tests against the JavaScript references ---

namespace {

double *dynamics_frames = nullptr;  // [left, right] for each frame, then each frame's reduction

// The slot over every frame, one at a time: each frame's reduction kept
template <class Slot>
void run_frames(Slot &slot, uint32_t frames) {
  auto *buffer = reinterpret_cast<mixer::dynamics_v2d *>(dynamics_frames);
  double *reduction = dynamics_frames + 2 * static_cast<size_t>(frames);
  for (uint32_t i = 0; i < frames; i++) {
    int at = static_cast<int>(i);
    reduction[i] = slot.process(buffer, at, at + 1);
  }
}

}  // namespace

// Room for `frames` stereo frames and their reductions: 3 doubles a frame
EXPORT(fx_dynamics_buffer) uintptr_t fx_dynamics_buffer(uint32_t frames) {
  release_all();
  dynamics_frames = static_cast<double *>(take(static_cast<size_t>(frames) * 3 * sizeof(double)));
  return reinterpret_cast<uintptr_t>(dynamics_frames);
}

EXPORT(fx_gate) void fx_gate(uint32_t frames, double threshold, double depth, double attack,
                             double hold, double release, double rate) {
  mixer::Gate gate{};
  gate.set(threshold, depth, attack, hold, release, rate);
  gate.clear();
  run_frames(gate, frames);
}

EXPORT(fx_compressor) void fx_compressor(uint32_t frames, double threshold, double ratio,
                                         double knee, double attack, double release,
                                         double makeup, double rate) {
  mixer::Compressor compressor{};
  compressor.set(threshold, ratio, knee, attack, release, rate);
  compressor.set_makeup(makeup, 0);
  compressor.clear();
  run_frames(compressor, frames);
}

EXPORT(fx_deesser) void fx_deesser(uint32_t frames, double frequency, double amount, double rate) {
  mixer::Deesser deesser{};
  deesser.set(frequency, amount, rate);
  deesser.clear();
  run_frames(deesser, frames);
}

