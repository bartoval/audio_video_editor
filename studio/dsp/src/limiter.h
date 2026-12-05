// Master's limiter (ADR 028): no output sample, and no peak between samples to within the
// true-peak meter's precision, above its ceiling. Stereo linked, double precision, the module's
// own math: the same bits everywhere. Real-time rules: no allocation; all state in the object.
//
// Each frame: the gain in (ramped); a level, the larger of the sample and the true-peak FIR's
// four phases on each side of it (ADR 024's filter, on the signal before any reduction); the
// gain that keeps it under the ceiling; a release toward 1; the smallest of those gains over the
// lookahead, then their mean over the same length. A frame comes out once every gain that could
// apply to it has been seen, so the gain is always at or under its own wanted gain: the audio is
// delayed by the lookahead plus the FIR's 5 frames, a whole number of blocks (its latency).
#pragma once

#include <stdint.h>

#include "dynamics.h"

namespace mixer {

class Limiter {
 public:
  // The most frames its latency can be: 5 ms at 192 kHz, in whole blocks
  static constexpr int32_t MAX_LATENCY = 1024;
  // Frames from a sample to the newest frame the FIR needs to see on both sides of it
  static constexpr int32_t FIR_DELAY = 6;

  // At a sample rate: its lookahead and latency (5 ms, made a whole number of `block` frames)
  void init(double rate, int32_t block);
  // gain into it, dB (reached over `frames`); ceiling, dBTP; release, ms
  void set(double gain_db, double ceiling_db, double release_ms, int32_t frames);
  // From rest: silence in its delay, no reduction
  void clear();
  // Silence in, silence out, nothing reduced: running it changes nothing
  bool at_rest() const;
  int32_t latency() const { return latency_; }

  // Block frames [first, end) in place: the input goes in, the limited input of `latency`
  // frames before comes out. The most it reduced, dB.
  double process(dynamics_v2d *buffer, int first, int end);
  // While it is off: only the input kept, so that it comes on with its delay already full
  void feed(const dynamics_v2d *buffer, int first, int end);
  // Coming on: its state as if it had run over what it was fed
  void warm();

 private:
  static constexpr int32_t RING = 2 * MAX_LATENCY;  // a power of two above latency + 12
  static constexpr int32_t MASK = RING - 1;

  // Input frame n through the gain and the level: the gains of the sample it completes, and
  // into `out` (unless null) the frame `latency` before it, limited
  void step(int64_t n, dynamics_v2d x, double gain, dynamics_v2d *out);
  void reset_state();

  double rate_;
  double reach_;  // the most a phase of the FIR gives for inputs no larger than 1
  int32_t lookahead_, latency_;
  double ceiling_, release_;  // linear (with a hair of margin), and the release's coefficient
  Glide gain_;

  int64_t frame_;                   // input frames taken since it was cleared
  dynamics_v2d input_[RING];        // the input, as it came (fed or processed)
  dynamics_v2d gained_[RING];       // the input times its gain
  double previous_peak_;            // the FIR's largest phase at the frame before
  double released_;                 // the gain after its release, the last sample
  double gains_[RING];              // the released gains, by sample
  int64_t window_[RING];            // the sliding minimum: samples with rising gains
  uint32_t window_head_, window_tail_;  // counters: they wrap, as the ring's indices do
  double minima_[RING];             // each sample's minimum over the lookahead
  double sum_;                      // of the minima over the lookahead
  int32_t below_;                   // how many of them are under 1
  int64_t silent_;                  // input frames since the last one that was not silence
  double lowest_;                   // the smallest gain applied in the frames being processed
};

}  // namespace mixer
