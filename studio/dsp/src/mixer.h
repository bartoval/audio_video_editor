// The mixer core (ADR 016): voices, transport, audition and taps, driven by records (abi.h).
// Real-time rules inside process(): no allocation, no locks, no exceptions; all its memory is
// static.
#pragma once

#include <stdint.h>

#include "abi.h"

namespace mixer {

// A voice whose filters' state and output stay below this after its source ended is over: its
// state is set to exactly 0 (WASM cannot flush denormals, so they must never be reached)
constexpr double TAIL_SILENCE = 1e-10;  // -200 dBFS

enum Curve : int32_t { LINEAR = 0, EQUAL_POWER = 1, S_CURVE = 2 };
enum BandType : int32_t {
  HIGHPASS = 0,
  LOWSHELF = 1,
  PEAKING = 2,
  NOTCH = 3,
  HIGHSHELF = 4,
  LOWPASS = 5
};

void init(double sample_rate);
// A group of records, applied at once (offline, and the queue's groups)
void apply(const Record *records, uint32_t count);
// One block at a context frame: 128 frames of left, then 128 of right
const float *process(int64_t context_frame);

Queue *queue();
Status *status();
Taps *taps();
Rings *rings();
Meters *meters();
Reductions *reductions();
BusLevels *levels();
// The last block before its rounding to float32: left, then right (for the tests)
const double *last_block(int channel);

// The fade gain of a curve at progress t (0..1), as project/fades.js defines it
double fade_gain(int32_t curve, double t);

}  // namespace mixer
