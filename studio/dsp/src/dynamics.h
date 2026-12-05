// A clip's dynamics (ADR 017, ADR 024): gate, compressor and de-esser, feed-forward and linked
// (one gain for both channels), in the module's own math: the same bits everywhere. Each runs
// over block frames in place and gives back the most it reduced (dB, 0 or more). No lookahead:
// no latency. Real-time rules: no allocation; all state is in the object.
#pragma once

#include <stdint.h>

namespace mixer {

typedef double dynamics_v2d __attribute__((vector_size(16)));  // left, right

// A value moving to its target in a straight line over some frames
struct Glide {
  double value, target, step;
  int32_t left;
  void to(double goal, int32_t frames);
  double next();
};

// Opens when the level reaches its threshold, closes 3 dB below it once `hold` has passed; its
// gain moves between 0 dB and `depth` in dB, at `attack` opening and `release` closing
class Gate {
 public:
  void set(double threshold, double depth, double attack_ms, double hold_ms, double release_ms,
           double rate);
  // Closed, at its depth; clear() is the same: it keeps nothing else
  void rest();
  void clear() { rest(); }
  // Where silence leaves it: running it over more silence changes nothing
  bool at_rest() const { return !open && hold_left == 0 && gain_db == depth; }
  double process(dynamics_v2d *buffer, int first, int end);

 private:
  double open_level, close_level;  // linear
  double depth, depth_gain;        // dB, and as a gain
  double attack, release;          // one-pole coefficients
  int32_t hold_frames;
  bool open;
  int32_t hold_left;
  double gain_db;
};

// The design of Giannoulis, Massberg and Reiss (JAES 2012), log domain: the level in dB, a static
// curve with a quadratic soft knee, the reduction smoothed after it by a branching one-pole
class Compressor {
 public:
  void set(double threshold, double ratio, double knee, double attack_ms, double release_ms,
           double rate);
  // Makeup gain, dB, reached over `frames`
  void set_makeup(double db, int32_t frames);
  // No reduction; clear() is the same: it keeps nothing else
  void rest();
  void clear() { rest(); }
  // The other's reduction and makeup: where it moves to in the chain, it goes on from there
  void take_state(const Compressor &other);
  bool at_rest() const { return reduction == 0 && makeup.left == 0; }
  // With `makeup_offsets` (by buffer index), automation moves the makeup, kept in [low, high]
  double process(dynamics_v2d *buffer, int first, int end, const double *makeup_offsets = nullptr,
                 double low = 0, double high = 0);

 private:
  double threshold, knee, slope, knee_slope;  // slope: 1 - 1/ratio
  double knee_start;                          // linear: no reduction below it
  double attack, release;
  Glide makeup;
  double reduction;
};

// Split band: a Linkwitz-Riley crossover at `frequency` (low + high: an all-pass); the high
// band turned down, up to `amount`, while it dominates the whole (the constants in dynamics.cpp)
class Deesser {
 public:
  void set(double frequency, double amount, double rate);
  // No reduction, its levels at nothing
  void rest();
  // And its filters silent
  void clear();
  // Its filters' largest state, for a voice's tail
  double ringing() const;
  bool at_rest() const {
    return env_high == 0 && env_full == 0 && reduction == 0 && ringing() == 0;
  }
  double process(dynamics_v2d *buffer, int first, int end);

 private:
  struct Section {
    double c[5];  // b0, b1, b2, a1, a2, divided by a0
  };
  Section low, high;  // each run twice: fourth order
  dynamics_v2d low1[2], low2[2], high1[2], high2[2];
  double amount;
  double env_decay, attack, release;
  double env_high, env_full, reduction;
};

}  // namespace mixer
