// A clip's automation in the mixer (ADR 027): its lanes, read where the engine wrote them, and
// their values at a voice's frames. Stateless: a value depends on the voice's frame alone, never
// on the blocks around it or on where the play started. A lane is read on a grid of GRID frames
// counted from the first frame of the voice's audio (its `origin`: the frame of its file it
// starts at), so that a clip split anywhere reads its lanes as the whole clip did: gain, pan and
// makeup move in a straight line from node to node, the other numbers hold their node's value
// for its GRID frames, and a switch is heard through the share of the last `window` frames it
// was on (a crossfade from its step's frame). Frames here are the voice's: from its first.
#pragma once

#include <stdint.h>

#include "abi.h"

namespace mixer {

constexpr int32_t GRID = 16;

struct Lane {
  int32_t count;         // points; 0: no lane
  double min, max;       // of the value it gives
  const double *points;  // [frame, offset] for each point, by frame
};

struct Lanes {
  Lane lane[AUTO_PARAMS];
  bool any;
};

// Lanes as the engine wrote them (abi.h, VOICE_LANES); none for a null address
void read_lanes(Lanes &lanes, const double *data, int32_t count);

// A lane's offset at a frame: linear between its points, the first's before them, the last's
// after them
double offset_at(const Lane &lane, double frame);

// The value a number's offset gives from its clip's value, in the parameter's scale, kept in
// the lane's range
double value_of(const Lane &lane, int32_t param, double base, double offset);

// A switch at a frame: its last step at or before it (the first before them all)
double step_at(const Lane &lane, int64_t frame);

// Frames of [a, b) where a switch is on
int64_t frames_on(const Lane &lane, int64_t a, int64_t b);

// For block indices [first, end), voice frame rel + i at index i (never below 0):
// the gain lane's factor, 10^(offset/20), straight between the nodes
void gain_factors(const Lane &lane, int64_t rel, int64_t origin, int first, int end, double *out);
// a pan or makeup lane's offset, straight between the nodes
void moving_offsets(const Lane &lane, int64_t rel, int64_t origin, int first, int end,
                    double *out);
// a switch's share of the `window` frames up to each frame where it was on
void switch_wets(const Lane &lane, int64_t rel, int first, int end, int32_t window, double *out);

// The same at one frame
double gain_factor_at(const Lane &lane, int64_t frame, int64_t origin);
double moving_offset_at(const Lane &lane, int64_t frame, int64_t origin);
double switch_wet_at(const Lane &lane, int64_t frame, int32_t window);

// Frames from `frame` to the end of its cell
int32_t cell_left(int64_t frame, int64_t origin);

// A held number at a frame: its cell's node moved from `base`, in range
double held_at(const Lane &lane, int32_t param, double base, int64_t frame, int64_t origin);

}  // namespace mixer
