// The import's resampler (ADR 016, section 2): r8brain-free-src, one linear-phase
// CDSPResampler24 per channel. Fed in pieces of any size, it gives the same samples; once
// finished it has given exactly round(n × destination rate / source rate) frames, the first one
// aligned with the first input frame (r8brain consumes its latency itself).
//
// The caller writes planar float input to rs_input, calls rs_process, then rs_finish until it
// returns 0, reading each call's interleaved float output from rs_output.
#include "../vendor/r8brain/CDSPResampler.h"

#include <stdint.h>

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

namespace {

constexpr int MAX_CHANNELS = 8;

struct Resampler {
  int channels = 0;
  int max_in = 0;
  int max_out = 0;
  double source_rate = 0;
  double target_rate = 0;
  int64_t frames_in = 0;
  int64_t frames_out = 0;
  r8b::CDSPResampler24 *channel[MAX_CHANNELS] = {};
  float *input = nullptr;
  float *output = nullptr;
  double *samples = nullptr;
};

// round(frames × target / source): exact in double for any length we import (below 2^53)
int64_t frames_for(const Resampler &r, int64_t frames) {
  return static_cast<int64_t>(floor(static_cast<double>(frames) * r.target_rate / r.source_rate + 0.5));
}

// Runs `frames` frames of each channel's input (from `input`, or silence) through its resampler
// and writes at most `limit` frames, interleaved, to the output
int run(Resampler &r, int frames, bool silence, int64_t limit) {
  int written = 0;
  for (int c = 0; c < r.channels; c++) {
    const float *in = r.input + static_cast<int64_t>(c) * r.max_in;
    for (int i = 0; i < frames; i++) r.samples[i] = silence ? 0.0 : in[i];
    double *out = nullptr;
    int made = r.channel[c]->process(r.samples, frames, out);
    written = made < limit ? made : static_cast<int>(limit);
    for (int i = 0; i < written; i++) r.output[i * r.channels + c] = static_cast<float>(out[i]);
  }
  r.frames_out += written;
  return written;
}

}  // namespace

// A resampler from `source_rate` to `target_rate` for `channels` channels, fed at most `max_in`
// frames at a time; null when the arguments are out of range
EXPORT(rs_create) Resampler *rs_create(double source_rate, double target_rate, int channels,
                                       int max_in) {
  if (channels < 1 || channels > MAX_CHANNELS || max_in < 1 || source_rate <= 0 ||
      target_rate <= 0) {
    return nullptr;
  }
  Resampler *r = new Resampler();
  r->channels = channels;
  r->max_in = max_in;
  r->source_rate = source_rate;
  r->target_rate = target_rate;
  for (int c = 0; c < channels; c++) {
    r->channel[c] = new r8b::CDSPResampler24(source_rate, target_rate, max_in);
  }
  r->max_out = r->channel[0]->getMaxOutLen(max_in);
  r->input = new float[static_cast<size_t>(channels) * max_in];
  r->output = new float[static_cast<size_t>(channels) * r->max_out];
  r->samples = new double[max_in];
  return r;
}

// Planar input: channel c at rs_input(r) + c × max_in
EXPORT(rs_input) float *rs_input(Resampler *r) { return r->input; }

// Interleaved output of the last rs_process or rs_finish
EXPORT(rs_output) float *rs_output(Resampler *r) { return r->output; }

// The most frames one call can write
EXPORT(rs_max_out) int rs_max_out(Resampler *r) { return r->max_out; }

// Resamples `frames` frames of input (at most max_in); returns the frames written to the output
EXPORT(rs_process) int rs_process(Resampler *r, int frames) {
  if (frames < 0 || frames > r->max_in) return -1;
  r->frames_in += frames;
  // Never past the length the input so far asks for: the rest comes from rs_finish
  return run(*r, frames, false, frames_for(*r, r->frames_in) - r->frames_out);
}

// After the last input: the frames still owed, a piece at a time; 0 once the output has them all
EXPORT(rs_finish) int rs_finish(Resampler *r) {
  int64_t owed = frames_for(*r, r->frames_in) - r->frames_out;
  if (owed <= 0) return 0;
  return run(*r, r->max_in, true, owed);
}

EXPORT(rs_destroy) void rs_destroy(Resampler *r) {
  for (int c = 0; c < r->channels; c++) delete r->channel[c];
  delete[] r->input;
  delete[] r->output;
  delete[] r->samples;
  delete r;
}
