#include "dynamics.h"

#include "dmath.h"

namespace mixer {
namespace {

typedef dynamics_v2d v2d;

inline v2d splat(double value) { return v2d{value, value}; }

// The larger channel's magnitude: one level for both, so the stereo image never moves
inline double linked(v2d frame) {
  double left = dmath::fabs(frame[0]), right = dmath::fabs(frame[1]);
  return left > right ? left : right;
}

constexpr double DB_PER_LN = 20 / dmath::LN10;  // dB of a natural logarithm
constexpr double LN_PER_DB = dmath::LN10 / 20;  // and back

// A gain of `db` dB: exactly 1 at 0 dB
inline double gain_of(double db) { return dmath::exp(db * LN_PER_DB); }

// A one-pole's coefficient for a time constant (63% of a step in `ms`)
inline double coefficient(double ms, double rate) { return dmath::exp(-1 / (ms / 1000 * rate)); }

// A smoothed value this close to its target (dB) is there: it ends exactly on it, so a settled
// gate or compressor is exactly 0 dB (the clip untouched) or exactly its depth
constexpr double SETTLED = 1e-12;

// Levels below this are silence, also in the detectors' states (the denormal guard)
constexpr double SILENT = 1e-30;

// The gate closes this far below where it opens: a level wobbling at the threshold does not chatter
constexpr double GATE_HYSTERESIS_DB = 3;

// --- The de-esser's constants: start values, to tune by ear ---
// Its levels follow peaks at once and fall back with this time constant: long enough to ride
// over the cycles of a low voice (a 100 Hz period is 10 ms), short enough to let go between words
constexpr double DEESS_LEVEL_MS = 20;
// The high band counts as a sibilant when its level is within this of the whole band's: a vowel's
// high band sits 25 to 40 dB below, an "s" within a few dB
constexpr double DEESS_THRESHOLD_DB = -12;
// dB taken off for each dB the high band rises above that, up to `amount`
constexpr double DEESS_SLOPE = 1.5;
// Fast enough to catch the start of an "s"; slow enough not to distort it
constexpr double DEESS_ATTACK_MS = 0.5;
// Lets the band back up after the sibilant, without pumping on the next one
constexpr double DEESS_RELEASE_MS = 60;
// Below this whole-band level nothing is reduced: breaths, room noise and hiss are left alone
constexpr double DEESS_FLOOR_DB = -50;

const double DEESS_THRESHOLD = gain_of(DEESS_THRESHOLD_DB);
const double DEESS_FLOOR = gain_of(DEESS_FLOOR_DB);

// One section of a crossover, transposed direct form II, both channels
inline v2d section(const double *c, v2d x, v2d &s1, v2d &s2) {
  v2d y = splat(c[0]) * x + s1;
  s1 = splat(c[1]) * x - splat(c[3]) * y + s2;
  s2 = splat(c[2]) * x - splat(c[4]) * y;
  return y;
}

inline v2d flush(v2d value) {
  return v2d{dmath::fabs(value[0]) < SILENT ? 0.0 : value[0],
             dmath::fabs(value[1]) < SILENT ? 0.0 : value[1]};
}

inline double peak_of(v2d value) { return linked(value); }

}  // namespace

void Glide::to(double goal, int32_t frames) {
  target = goal;
  if (frames <= 0 || value == goal) {
    value = goal;
    left = 0;
    return;
  }
  step = (goal - value) / frames;
  left = frames;
}

double Glide::next() {
  if (left > 0) {
    value += step;
    if (--left == 0) value = target;
  }
  return value;
}

// --- Gate ---

void Gate::set(double threshold, double depth_db, double attack_ms, double hold_ms,
               double release_ms, double rate) {
  open_level = gain_of(threshold);
  close_level = gain_of(threshold - GATE_HYSTERESIS_DB);
  depth = depth_db;
  depth_gain = gain_of(depth_db);
  attack = coefficient(attack_ms, rate);
  release = coefficient(release_ms, rate);
  hold_frames = static_cast<int32_t>(dmath::floor(hold_ms / 1000 * rate + 0.5));
}

void Gate::rest() {
  open = false;
  hold_left = 0;
  gain_db = depth;
}

double Gate::process(v2d *buffer, int first, int end) {
  double most = 0;
  double db = gain_db;
  for (int i = first; i < end; i++) {
    double level = linked(buffer[i]);
    if (open) {
      if (level >= close_level) hold_left = hold_frames;
      else if (hold_left > 0) hold_left--;
      else open = false;
    } else if (level >= open_level) {
      open = true;
      hold_left = hold_frames;
    }
    double target = open ? 0 : depth;
    if (db != target) {
      db = target + (target > db ? attack : release) * (db - target);
      if (dmath::fabs(db - target) < SETTLED) db = target;
    }
    if (-db > most) most = -db;
    if (db != 0) buffer[i] *= splat(db == depth ? depth_gain : gain_of(db));
  }
  gain_db = db;
  return most;
}

// --- Compressor ---

void Compressor::set(double threshold_db, double ratio, double knee_db, double attack_ms,
                     double release_ms, double rate) {
  threshold = threshold_db;
  knee = knee_db;
  slope = 1 - 1 / ratio;
  knee_slope = knee > 0 ? slope / (2 * knee) : 0;
  knee_start = gain_of(threshold - knee / 2);
  attack = coefficient(attack_ms, rate);
  release = coefficient(release_ms, rate);
}

void Compressor::set_makeup(double db, int32_t frames) { makeup.to(db, frames); }

void Compressor::rest() {
  reduction = 0;
  makeup.to(makeup.target, 0);
}

void Compressor::take_state(const Compressor &other) {
  reduction = other.reduction;
  makeup = other.makeup;
}

double Compressor::process(v2d *buffer, int first, int end, const double *makeup_offsets,
                           double low, double high) {
  double most = 0;
  double held = reduction;
  for (int i = first; i < end; i++) {
    double level = linked(buffer[i]);
    // The static curve: nothing below the knee; a parabola across it; then 1/ratio
    double wanted = 0;
    if (level > knee_start) {
      double over = dmath::log(level) * DB_PER_LN - threshold;
      if (2 * over > knee) {
        wanted = slope * over;
      } else {
        double into = over + knee / 2;
        wanted = knee_slope * into * into;
      }
    }
    // The branching one-pole: attack while the wanted reduction grows, release while it falls
    if (held != wanted) {
      held = wanted + (wanted > held ? attack : release) * (held - wanted);
      if (dmath::fabs(held - wanted) < SETTLED) held = wanted;
    }
    if (held > most) most = held;
    double gain = makeup.next();
    if (makeup_offsets) {
      gain += makeup_offsets[i];
      gain = gain < low ? low : (gain > high ? high : gain);
    }
    double db = gain - held;
    if (db != 0) buffer[i] *= splat(gain_of(db));
  }
  reduction = held;
  return most;
}

// --- De-esser ---

void Deesser::set(double frequency, double amount_db, double rate) {
  // Butterworth sections (Q = 1/sqrt 2) by the Audio EQ Cookbook; each run twice: Linkwitz-Riley
  double w0 = 2 * dmath::PI * frequency / rate;
  double cosine = dmath::cos(w0), alpha = dmath::sin(w0) * dmath::SQRT1_2;  // sin / (2Q)
  double a0 = 1 + alpha;
  low = {{(1 - cosine) / 2 / a0, (1 - cosine) / a0, (1 - cosine) / 2 / a0, -2 * cosine / a0,
          (1 - alpha) / a0}};
  high = {{(1 + cosine) / 2 / a0, -(1 + cosine) / a0, (1 + cosine) / 2 / a0, -2 * cosine / a0,
           (1 - alpha) / a0}};
  amount = amount_db;
  env_decay = coefficient(DEESS_LEVEL_MS, rate);
  attack = coefficient(DEESS_ATTACK_MS, rate);
  release = coefficient(DEESS_RELEASE_MS, rate);
}

void Deesser::rest() {
  env_high = env_full = 0;
  reduction = 0;
}

void Deesser::clear() {
  rest();
  for (int k = 0; k < 2; k++) low1[k] = low2[k] = high1[k] = high2[k] = splat(0);
}

double Deesser::ringing() const {
  double state = 0;
  for (int k = 0; k < 2; k++) {
    const v2d states[4] = {low1[k], low2[k], high1[k], high2[k]};
    for (const v2d &s : states)
      if (peak_of(s) > state) state = peak_of(s);
  }
  return state;
}

double Deesser::process(v2d *buffer, int first, int end) {
  const double *lc = low.c, *hc = high.c;
  double most = 0;
  double held = reduction;
  for (int i = first; i < end; i++) {
    v2d x = buffer[i];
    v2d lo = section(lc, section(lc, x, low1[0], low2[0]), low1[1], low2[1]);
    v2d hi = section(hc, section(hc, x, high1[0], high2[0]), high1[1], high2[1]);

    // Peak levels, at once up and slowly down, of the high band and of the whole
    double h = linked(hi), f = linked(x);
    env_high = h > env_high ? h : env_high * env_decay;
    env_full = f > env_full ? f : env_full * env_decay;
    double wanted = 0;
    if (env_full >= DEESS_FLOOR && env_high > env_full * DEESS_THRESHOLD) {
      wanted = (dmath::log(env_high / env_full) * DB_PER_LN - DEESS_THRESHOLD_DB) * DEESS_SLOPE;
      if (wanted > amount) wanted = amount;
    }
    if (held != wanted) {
      held = wanted + (wanted > held ? attack : release) * (held - wanted);
      if (dmath::fabs(held - wanted) < SETTLED) held = wanted;
    }
    if (held > most) most = held;
    buffer[i] = held == 0 ? lo + hi : lo + hi * splat(gain_of(-held));
  }
  reduction = held;
  if (env_high < SILENT) env_high = 0;
  if (env_full < SILENT) env_full = 0;
  for (int k = 0; k < 2; k++) {
    low1[k] = flush(low1[k]);
    low2[k] = flush(low2[k]);
    high1[k] = flush(high1[k]);
    high2[k] = flush(high2[k]);
  }
  return most;
}

}  // namespace mixer
