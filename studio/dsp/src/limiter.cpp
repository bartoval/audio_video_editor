#include "limiter.h"

#include "dmath.h"
#include "loudness.h"

namespace mixer {
namespace {

typedef dynamics_v2d v2d;

inline v2d splat(double value) { return v2d{value, value}; }

// The larger channel's magnitude: one gain for both, so the stereo image never moves
inline double linked(v2d frame) {
  double left = dmath::fabs(frame[0]), right = dmath::fabs(frame[1]);
  return left > right ? left : right;
}

// The most a phase of the FIR gives for inputs no larger than 1
double phase_gain() {
  double most = 0;
  for (const auto &phase : TRUE_PEAK_PHASES) {
    double sum = 0;
    for (double h : phase) sum += dmath::fabs(h);
    if (sum > most) most = sum;
  }
  return most;
}

// A released gain this close to 1 is 1: a limiter at rest leaves its input exactly as it is
constexpr double SETTLED = 1e-12;

// The ceiling it keeps to, a hair under the one asked for: the mean of the gains and the output's
// rounding to float32 never take a sample over it
constexpr double MARGIN = 1 - 1.0 / (1 << 20);

}  // namespace

void Limiter::init(double rate, int32_t block) {
  rate_ = rate;
  reach_ = phase_gain();
  int32_t ahead = static_cast<int32_t>(dmath::floor(0.005 * rate + 0.5));
  latency_ = (ahead + FIR_DELAY - 1 + block - 1) / block * block;
  if (latency_ > MAX_LATENCY) latency_ = MAX_LATENCY;
  lookahead_ = latency_ - (FIR_DELAY - 1);
  gain_ = Glide{1, 1, 0, 0};
  set(0, -1, 100, 0);
  clear();
}

void Limiter::set(double gain_db, double ceiling_db, double release_ms, int32_t frames) {
  gain_.to(dmath::pow10(gain_db / 20), frames);
  ceiling_ = dmath::pow10(ceiling_db / 20) * MARGIN;
  release_ = dmath::exp(-1 / (release_ms / 1000 * rate_));
}

void Limiter::reset_state() {
  for (int32_t i = 0; i < RING; i++) {
    gained_[i] = splat(0);
    gains_[i] = 1;
    minima_[i] = 1;
  }
  previous_peak_ = 0;
  released_ = 1;
  window_head_ = window_tail_ = 0;
  sum_ = lookahead_;
  below_ = 0;
}

void Limiter::clear() {
  for (v2d &frame : input_) frame = splat(0);
  reset_state();
  frame_ = 0;
  silent_ = INT64_MAX / 2;
  gain_.to(gain_.target, 0);
}

bool Limiter::at_rest() const {
  return silent_ >= latency_ + 2 * FIR_DELAY && released_ == 1 && below_ == 0 && gain_.left == 0;
}

void Limiter::step(int64_t n, v2d x, double gain, v2d *out) {
  v2d y = gain == 1 ? x : x * splat(gain);
  gained_[n & MASK] = y;

  // The FIR's largest phase between frames n - 6 and n - 5, where it may reach the ceiling
  double near = 0;
  for (int k = 0; k < 2 * FIR_DELAY; k++) {
    double level = linked(gained_[(n - k) & MASK]);
    if (level > near) near = level;
  }
  double peak = 0;
  if (near * reach_ > ceiling_) {
    v2d sums[4] = {splat(0), splat(0), splat(0), splat(0)};
    for (int k = 0; k < 2 * FIR_DELAY; k++) {
      v2d input = gained_[(n - k) & MASK];
      for (int p = 0; p < 4; p++) sums[p] += splat(TRUE_PEAK_PHASES[p][k]) * input;
    }
    for (const v2d &sum : sums)
      if (linked(sum) > peak) peak = linked(sum);
  }

  // The sample whose both sides the FIR has seen: its level, and the gain it wants
  int64_t s = n - FIR_DELAY;
  double level = linked(gained_[s & MASK]);
  if (previous_peak_ > level) level = previous_peak_;
  if (peak > level) level = peak;
  previous_peak_ = peak;
  double wanted = level > ceiling_ ? ceiling_ / level : 1;

  // Released toward 1, never above what it wants
  double released = 1 - (1 - released_) * release_;
  if (1 - released < SETTLED) released = 1;
  if (wanted < released) released = wanted;
  released_ = released;
  gains_[s & MASK] = released;

  // The smallest over the lookahead: gains rising from the window's head to its tail
  while (window_tail_ != window_head_ &&
         gains_[window_[(window_tail_ - 1) & MASK] & MASK] >= released)
    window_tail_--;
  window_[window_tail_ & MASK] = s;
  window_tail_++;
  if (window_[window_head_ & MASK] <= s - lookahead_) window_head_++;
  double least = gains_[window_[window_head_ & MASK] & MASK];

  // Their mean over the lookahead; exactly 1 when none is under it, summed again from scratch
  // once every lookahead so that it never drifts
  double leaving = minima_[(s - lookahead_) & MASK];
  minima_[s & MASK] = least;
  sum_ += least - leaving;
  below_ += (least < 1 ? 1 : 0) - (leaving < 1 ? 1 : 0);
  if (below_ == 0) {
    sum_ = lookahead_;
  } else if (s % lookahead_ == 0) {
    double exact = 0;
    for (int64_t k = s - lookahead_ + 1; k <= s; k++) exact += minima_[k & MASK];
    sum_ = exact;
  }

  if (out) {
    double applied = below_ == 0 ? 1 : sum_ / lookahead_;
    if (applied < lowest_) lowest_ = applied;
    v2d delayed = gained_[(n - latency_) & MASK];
    *out = applied == 1 ? delayed : delayed * splat(applied);
  }
}

double Limiter::process(v2d *buffer, int first, int end) {
  lowest_ = 1;
  for (int i = first; i < end; i++) {
    v2d x = buffer[i];
    int64_t n = frame_++;
    input_[n & MASK] = x;
    silent_ = x[0] == 0 && x[1] == 0 ? silent_ + 1 : 0;
    step(n, x, gain_.next(), buffer + i);
  }
  return lowest_ < 1 ? -20 * dmath::log10(lowest_) : 0;
}

void Limiter::feed(const v2d *buffer, int first, int end) {
  for (int i = first; i < end; i++) {
    v2d x = buffer[i];
    input_[frame_++ & MASK] = x;
    silent_ = x[0] == 0 && x[1] == 0 ? silent_ + 1 : 0;
  }
}

void Limiter::warm() {
  reset_state();
  gain_.to(gain_.target, 0);
  int64_t from = frame_ - latency_ - 2 * FIR_DELAY;
  for (int64_t n = from < 0 ? 0 : from; n < frame_; n++) step(n, input_[n & MASK], gain_.value, nullptr);
}

}  // namespace mixer
