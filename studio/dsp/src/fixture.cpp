// A fixture built and rendered inside the module, so every runtime (Node, each browser, a native
// build) mixes exactly the same plan from exactly the same sources: what it renders is compared
// byte for byte. It touches every feature: mono and stereo, every fade curve, edge fades, pans
// left to right, clips starting and ending inside a block, every EQ band type and slope, tails.
#include <stddef.h>
#include <stdint.h>

#include "dmath.h"
#include "mixer.h"

#if defined(__wasm__)
#define EXPORT(name) extern "C" __attribute__((export_name(#name)))
#else
#define EXPORT(name) extern "C"
#endif

extern "C" {
void mx_init(double sample_rate, double edge_fade);
void mx_reset();
uintptr_t mx_reserve(uint32_t bytes);
int mx_add_voice(uint32_t order, uintptr_t data, int32_t channels, double file_frames,
                 uint32_t ring_frames, double clip_start, double source_start, double source_end,
                 double gain, double pan, double fade_in, int32_t fade_in_curve, double fade_out,
                 int32_t fade_out_curve);
void mx_set_eq(int voice, uintptr_t bands, int count);
void mx_commit();
void mx_seek(double frame);
uintptr_t mx_process();
}

namespace {

constexpr double RATE = 48000;
float *rendered = nullptr;
uint32_t rendered_frames = 0;

// A source of `seconds`: two partials and some noise, different for each seed
float *make_source(int seed, int channels, double seconds) {
  uint32_t frames = static_cast<uint32_t>(seconds * RATE);
  float *data = reinterpret_cast<float *>(mx_reserve(frames * channels * 4));
  uint32_t noise = 12345u + static_cast<uint32_t>(seed) * 7919u;
  double f1 = 55.0 * (seed + 1), f2 = 330.0 + 97.0 * seed;
  for (uint32_t i = 0; i < frames; i++) {
    double t = i / RATE;
    noise = noise * 1664525u + 1013904223u;
    double n = (noise >> 8) / 16777216.0 - 0.5;
    double base = 0.4 * dmath::sin(2 * dmath::PI * f1 * t) + 0.2 * dmath::sin(2 * dmath::PI * f2 * t);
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

}  // namespace

// The fixture mixed from `from` seconds for `seconds`: left then right, float32
EXPORT(fx_render) uintptr_t fx_render(double from, double seconds) {
  mx_reset();
  mx_init(RATE, 0.004);

  float *sources[6];
  double lengths[6] = {3.0, 4.0, 2.0, 5.0, 1.0, 3.0};
  for (int s = 0; s < 6; s++) sources[s] = make_source(s, s == 5 ? 1 : 2, lengths[s]);
  double *bands = reinterpret_cast<double *>(mx_reserve(sizeof EQS));
  for (size_t i = 0; i < sizeof EQS / sizeof(double); i++) bands[i] = (&EQS[0][0][0])[i];

  int count = static_cast<int>(sizeof CLIPS / sizeof CLIPS[0]);
  for (int c = 0; c < count; c++) {
    const Clip &clip = CLIPS[c];
    // Ids sorted in reverse of their list order: the sum follows the ids, not the list
    int voice = mx_add_voice(static_cast<uint32_t>(count - c),
                             reinterpret_cast<uintptr_t>(sources[clip.source]),
                             clip.source == 5 ? 1 : 2, lengths[clip.source] * RATE, 0, clip.start,
                             clip.source_start, clip.source_end, clip.gain, clip.pan, clip.fade_in,
                             clip.in_curve, clip.fade_out, clip.out_curve);
    if (clip.eq >= 0) mx_set_eq(voice, reinterpret_cast<uintptr_t>(bands + clip.eq * 24), 4);
  }
  mx_commit();

  uint32_t blocks = static_cast<uint32_t>(seconds * RATE / 128);
  rendered_frames = blocks * 128;
  rendered = reinterpret_cast<float *>(mx_reserve(rendered_frames * 2 * 4));
  mx_seek(dmath::floor(from * RATE + 0.5));
  for (uint32_t b = 0; b < blocks; b++) {
    const float *block = reinterpret_cast<const float *>(mx_process());
    for (int i = 0; i < 128; i++) {
      rendered[b * 128 + i] = block[i];
      rendered[rendered_frames + b * 128 + i] = block[128 + i];
    }
  }
  return reinterpret_cast<uintptr_t>(rendered);
}

EXPORT(fx_frames) uint32_t fx_frames() { return rendered_frames; }

// The module's own math, for the tests
EXPORT(dm_sin) double dm_sin(double x) { return dmath::sin(x); }
EXPORT(dm_cos) double dm_cos(double x) { return dmath::cos(x); }
EXPORT(dm_exp) double dm_exp(double x) { return dmath::exp(x); }
