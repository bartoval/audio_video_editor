#include "mixer.h"

#include "automation.h"
#include "dmath.h"
#include "dynamics.h"
#include "limiter.h"
#include "loudness.h"

namespace mixer {
namespace {

typedef double v2d __attribute__((vector_size(16)));  // left, right

struct Section {
  double b0, b1, b2, a1, a2;  // divided by a0
};

struct Band {
  double type, frequency, gain, q, slope, on;  // as a VOICE_BAND record carries them
};

// The filters a voice plays through, and their state
struct EqSet {
  int32_t count;
  Section section[MAX_SECTIONS];
  v2d s1[MAX_SECTIONS], s2[MAX_SECTIONS];
};

// Where a voice is in the play under way
enum Run : int32_t { NOT_YET = 0, SOUNDING = 1, RINGING = 2, OVER = 3 };

struct Ramp {
  double value, target, step;
  int32_t left;
};

// What automation moves frame by frame, ramped from what was heard when a voice's lanes change
// while it plays: gain, pan, makeup, then each slot's switch (EQ, gate, compressor, de-esser)
enum Swap : int32_t {
  SWAP_GAIN = 0,
  SWAP_PAN = 1,
  SWAP_MAKEUP = 2,
  SWAP_SWITCH = 3,  // + the slot: 0 EQ, 1 gate, 2 compressor, 3 de-esser
  SWAPS = 7
};
constexpr int SWITCHES = 4;

// A send to a bus (ADR 028): its level ramped, linear; leaving: fading out, then gone; flipping:
// fading out to change sides of the fader (to `next_pre`), then back to `next_gain`
struct Send {
  int32_t to;  // the bus; -1: none
  bool pre;    // before the fader (a bus's)
  bool leaving;
  Ramp gain;
  bool flipping, next_pre;
  double next_gain;
};

struct Voice {
  bool used, ready, muted, silenced;
  bool missing;  // no audio, and none will come: a play does not wait for it
  uint32_t order;
  const float *data;       // a source in memory
  int32_t channels;
  int64_t frames;          // memory source: frames in `data`
  int32_t source_ref;      // a source read through rings: its index + 1; 0: in memory
  int32_t ring_ref;        // the ring it reads, its index + 1; 0: none
  int32_t next_ref;        // the ring it reads after a jump: a loop's wrap, a change of place
  int32_t level;           // of declick_frames: below it, its audio is not there; -1: not set yet
  bool deferring;          // a change that jumps waits for its fade-out
  bool has_place, has_source;
  Record deferred_place, deferred_source;
  int64_t start;           // timeline frame of its first frame
  int64_t offset;          // its first frame in `data`
  int64_t length;          // frames it plays
  double duration;         // seconds, for its fades
  Ramp gain, pan, presence;  // presence: 0 while its audio is not there or it is muted
  double ll, rl, lr, rr;   // pan: left = ll*L + rl*R, right = lr*L + rr*R
  double fade_in_given, fade_out_given;
  int32_t in_curve_given, out_curve_given;
  double fade_in, fade_out;  // as played, with the edge fades
  int32_t in_curve, out_curve;
  int64_t in_end, out_start;  // first frame past the fade-in, first of the fade-out
  Band bands[MAX_BANDS];
  int32_t band_count;
  bool listening;
  double listen_frequency, listen_q;
  bool eq_dirty, fades_dirty;
  EqSet eq[2];
  int32_t active;          // the set heard; the other fades out over a crossfade
  int32_t xfade_left;
  // Its dynamics (ADR 024): the gate before the EQ, the compressor after it ([0]) or before it
  // ([1]), the de-esser last; each heard through its wet ramp: 1 on, 0 off, 10 ms between
  Gate gate;
  Compressor compressor[2];
  Deesser deesser;
  Ramp gate_wet, compressor_wet[2], deesser_wet;
  int32_t compressor_place;  // 0 after the EQ, 1 before it
  // Compared (ADR 017 §3): `unheard` 0 heard, 1 not, an equal-power fade between; `trim` its
  // match, dB
  Ramp unheard, trim;
  // Its automation (ADR 027): the lanes; by parameter, the clip's own value of each number a
  // lane holds and the value its slot was last given; and, while its lanes change under the
  // playhead, the ramps from what was heard (offsets from the new lanes' values)
  Lanes lanes;
  double base[AUTO_PARAMS], held[AUTO_PARAMS];
  Ramp swap[SWAPS];
  double placed;       // the pan its ll, rl, lr, rr are for
  bool deesser_asked;  // its de-esser on, as its record says (with no amount: a bypass)
  // Where it goes (ADR 028): a bus (Master, 0, by default), and the one it went to while `away`
  // fades from 1 to 0 after a change; its sends, after its chain and pan
  int32_t output, previous;
  Ramp away;
  Send sends[MAX_SENDS];
  Run run;
};

Voice voices[MAX_VOICES];
Voice audition;
int32_t audition_source = -1;
// The other version of a compared clip, auditioned with it in sync (the same position)
Voice audition_twin;
int32_t audition_twin_source = -1;
int64_t audition_position = 0;  // frames into the auditioned voice, at the block's start
Voice *sorted[MAX_VOICES];
int32_t sorted_count = 0;
bool order_dirty = false;

// --- Buses (ADR 028) ---

// An effect of a bus: its switch (1 on, 0 off, 10 ms between) and its processor
struct Insert {
  int32_t type;  // InsertType
  bool leaving;  // out of the chain: fading out at its place, then gone
  Ramp wet;
  Band bands[MAX_BANDS];
  int32_t band_count;
  bool eq_dirty;
  EqSet eq[2];
  int32_t active, xfade_left;
  Gate gate;
  Compressor compressor;
  Deesser deesser;
  void clear();
};

// A bus: what goes into it summed in a fixed order (the voices by clip rank, then the buses and
// sends in the processing order), then its effects in order, its pre-fader sends, its gain,
// balance and mute, its post-fader sends, its output
struct Bus {
  bool used, removing;
  bool quiet;  // nothing in it rings: skipped while nothing goes into it
  bool fed;    // something went into it in the frames being rendered
  int32_t output, previous;  // a bus, -1: the speakers (Master's); where it went while `away` > 0
  Ramp away;
  int32_t rank;
  Ramp gain, pan, muted, unheard;  // unheard: 1 while a solo leaves it out, or once removed
  double placed, left, right;      // the balance's gains, for pan `placed`
  int32_t chain[2 * MAX_BUS_INSERTS];  // its effects' slots in order, leaving ones at their place
  int32_t chain_count;
  // Its effects in another order, while it sounds: its output dips to nothing (`dip` to 1),
  // the order changes, and it comes back
  int32_t next_chain[2 * MAX_BUS_INSERTS];
  int32_t next_count;
  bool reordering;
  Ramp dip;
  Insert inserts[MAX_BUS_INSERTS];
  Send sends[MAX_SENDS];
  v2d sum[BLOCK];
  double peak_left, peak_right, squares;  // its levels in this block, after its fader
  int32_t level_frames;
};

Bus buses[MAX_BUSES];
Bus *bus_order[MAX_BUSES];
int32_t bus_count = 0;
bool bus_order_dirty = false;
int32_t tap_bus = -1;
// Master's limiter (only Master has one: the last of its effects)
Limiter master_limiter;

double rate = 48000;
double edge = 0;
int32_t ramp_frames = 240;    // 5 ms: gain and pan
int32_t xfade_frames = 480;   // 10 ms: from one EQ to another
int32_t compare_frames = 960; // 20 ms: from one version of a compared clip to the other
int32_t switch_frames = 1440; // 30 ms: an automated switch's crossfade (ADR 027)
int32_t declick_frames = 192; // 4 ms: transport starts and stops, presence

int32_t transport = STOPPED;
int64_t position = 0;        // timeline frame of the next frame
int64_t play_from = 0;
int64_t wait_left = 0;       // frames a start may still wait for its audio
bool play_pending = false;   // a play asked for while the transport stops
int64_t pending_from = 0, pending_wait = 0;
int32_t play_id = 0, pending_id = 0;  // which play this is, for whoever follows its blocks
int64_t stop_at = 0;         // where the transport stands once stopped
int32_t declick_left = 0;    // a start inside the timeline fades in
int32_t stop_left = 0;       // a stop fades out from stop_level
double stop_level = 1;
int32_t audition_state = IDLE;
int64_t audition_wait = 0;   // frames an audition may still wait for its audio
int32_t tap_voice = -1;
int32_t silenced_count = 0;
int32_t underrun_count = 0;
int32_t block_count = 0;
int32_t start_count = 0;
int64_t cursor = 0;          // the timeline frame records apply at

// The loop: the transport wraps from loop_end to loop_start on the sample, faded out before
// and in after (loop_level, of declick_frames). Armed: this pass will wrap.
bool loop_on = false, loop_armed = false;
int64_t loop_start = 0, loop_end = 0;
int32_t loop_level = 192;

// A ring as the mixer keeps it: its window, and who reads it
struct PoolRing {
  int32_t refs;
  int32_t source;      // index
  int32_t channels;
  int32_t frames;      // the window's capacity
  uint64_t mask;
  int64_t first, end;
  int64_t consumed;    // as published
  bool fixed;          // the window fits: filled once, read any number of times
  const float *data;
  int32_t generation;
};

struct Source {
  int32_t channels;
  int64_t frames;
};

PoolRing pool[MAX_RINGS];
int32_t free_rings[MAX_RINGS];
int32_t free_count = 0;
int32_t ring_samples = 0;
int32_t rings_wanted = 0;
bool wake_reader = false;
Source sources[MAX_SOURCES];
int64_t priming_frames = 24000;  // 0.5 s
int64_t horizon_frames = 48000;  // 1 s
int64_t margin_frames = 12000;   // 0.25 s

Queue command_queue;
Status published;
Taps tap_rings;
Rings shared_rings;
// Loudness (ADR 024): the master's, always; the tapped voice's, from its frames after its EQ
Meter master_meter, voice_meter;
Meters published_meters;
int64_t meter_end = -1;  // the context frame the meters stop at; -1: never
// The tapped voice's dynamics: the most each slot reduced in this block (gate, compressor,
// de-esser), published at its end
double tapped_reduction[3];
Reductions published_reductions;
v2d tapped_block[BLOCK];

v2d input[BLOCK], previous[BLOCK], dry[BLOCK];

// The rendered voice's automation over its block (prepare_lanes): per block index, its gain
// lane's factor, its pan and makeup offsets and each switch's share heard; null where it has none
struct Moving {
  const double *gain, *pan, *makeup, *wet[SWITCHES];
  double gain_low, gain_high, makeup_low, makeup_high;
};
double lane_gain[BLOCK], lane_pan[BLOCK], lane_makeup[BLOCK], lane_wet[SWITCHES][BLOCK];
Moving moving;
double master_l[BLOCK], master_r[BLOCK];
// The rendered voice after its pan; the transport's gain at each frame (its starts' and stops'
// declick, a loop's fades); the share of a bus still heard while that changes
v2d voice_out[BLOCK];
double transport_gain[BLOCK];
double heard_now[BLOCK];
// The most Master's limiter reduced in this block, dB
double limiter_reduction = 0;
// The master tap's last blocks as they went into Master: what plays comes out of its limiter a
// latency later (at most MAX_LATENCY, 8 blocks)
constexpr uint32_t HISTORY = 16;
BlockInfo block_history[HISTORY];
uint32_t history_count = 0;
BusLevels published_levels;
float output[2 * BLOCK];

// A filter fed silence decays toward denormals, which WASM computes slowly and cannot flush:
// each block, a state this small becomes exactly 0 (a change far below any float32 output)
constexpr double DENORMAL_GUARD = 1e-30;

inline double min(double a, double b) { return a < b ? a : b; }
inline double max(double a, double b) { return a > b ? a : b; }
inline double clamp(double value, double low, double high) { return min(max(value, low), high); }
inline int64_t to_frames(double seconds) {
  return static_cast<int64_t>(dmath::floor(seconds * rate + 0.5));
}
inline v2d splat(double value) { return v2d{value, value}; }
inline v2d flush(v2d value) {
  return v2d{dmath::fabs(value[0]) < DENORMAL_GUARD ? 0.0 : value[0],
             dmath::fabs(value[1]) < DENORMAL_GUARD ? 0.0 : value[1]};
}
inline double peak(v2d value) {
  double l = dmath::fabs(value[0]), r = dmath::fabs(value[1]);
  return l > r ? l : r;
}

inline void ramp_to(Ramp &ramp, double target, int32_t frames) {
  ramp.target = target;
  if (frames <= 0 || ramp.value == target) {
    ramp.value = target;
    ramp.left = 0;
    return;
  }
  ramp.step = (target - ramp.value) / frames;
  ramp.left = frames;
}

inline double advance(Ramp &ramp) {
  if (ramp.left > 0) {
    ramp.value += ramp.step;
    if (--ramp.left == 0) ramp.value = ramp.target;
  }
  return ramp.value;
}

// The first frame whose time (frame / rate) is at or past `seconds`
int64_t first_frame_at(double seconds) {
  if (seconds <= 0) return 0;
  int64_t frame = static_cast<int64_t>(dmath::floor(seconds * rate));
  while (frame > 0 && static_cast<double>(frame - 1) / rate >= seconds) frame--;
  while (static_cast<double>(frame) / rate < seconds) frame++;
  return frame;
}

// project/fades.js: withEdgeFades then fitFades
void place_fades(Voice &voice) {
  double fade_in = voice.fade_in_given, fade_out = voice.fade_out_given;
  int32_t in_curve = voice.in_curve_given, out_curve = voice.out_curve_given;
  double duration = voice.duration;

  if (edge > 0) {
    double length = min(edge, max(0.0, duration) / 2);
    if (fade_in < length) { fade_in = length; in_curve = EQUAL_POWER; }
    if (fade_out < length) { fade_out = length; out_curve = EQUAL_POWER; }
    double overflow = fade_in + fade_out - duration;
    if (overflow > 0) {
      if (fade_in >= fade_out) fade_in -= overflow;
      else fade_out -= overflow;
    }
  }

  double whole = max(0.0, duration);
  fade_in = min(max(0.0, fade_in), whole);
  fade_out = min(max(0.0, fade_out), whole - fade_in);
  voice.fade_in = fade_in;
  voice.fade_out = fade_out;
  voice.in_curve = in_curve;
  voice.out_curve = out_curve;
  voice.in_end = first_frame_at(fade_in);
  voice.out_start = fade_out > 0 ? first_frame_at(duration - fade_out) : INT64_MAX;
}

// A source's channels: 1 to MAX_CHANNELS
int32_t clamp_channels(int32_t channels) {
  return channels < 1 ? 1 : (channels > MAX_CHANNELS ? MAX_CHANNELS : channels);
}

// StereoPannerNode's equal-power law: one channel, or two (more are down-mixed to two first)
void place_pan(Voice &voice, double pan) {
  if (voice.channels == 1) {
    double x = (pan + 1) / 2 * dmath::HALF_PI;
    voice.ll = dmath::cos(x);
    voice.lr = dmath::sin(x);
    voice.rl = 0;
    voice.rr = 0;
  } else if (pan <= 0) {
    double x = (pan + 1) * dmath::HALF_PI;
    voice.ll = 1;
    voice.rl = dmath::cos(x);
    voice.lr = 0;
    voice.rr = dmath::sin(x);
  } else {
    double x = pan * dmath::HALF_PI;
    voice.ll = dmath::cos(x);
    voice.rl = 0;
    voice.lr = dmath::sin(x);
    voice.rr = 1;
  }
  voice.placed = pan;
}

// Audio EQ Cookbook, as lib/audio/eq.js computes it; BANDPASS for Listen
constexpr int32_t BANDPASS = 100;

Section coefficients(int32_t type, double frequency, double gain, double q) {
  double w0 = 2 * dmath::PI * min(frequency, rate / 2) / rate;
  double c = dmath::cos(w0);
  double s = dmath::sin(w0);
  double A = dmath::pow10(gain / 40);
  double alpha = s / (2 * q);
  double b0, b1, b2, a0, a1, a2;

  switch (type) {
    case LOWPASS:
    case HIGHPASS: {
      double b = type == LOWPASS ? (1 - c) / 2 : (1 + c) / 2;
      b0 = b;
      b1 = type == LOWPASS ? 1 - c : -(1 + c);
      b2 = b;
      a0 = 1 + alpha; a1 = -2 * c; a2 = 1 - alpha;
      break;
    }
    case NOTCH:
      b0 = 1; b1 = -2 * c; b2 = 1;
      a0 = 1 + alpha; a1 = -2 * c; a2 = 1 - alpha;
      break;
    case BANDPASS:  // constant 0 dB peak, as Web Audio's 'bandpass'
      b0 = alpha; b1 = 0; b2 = -alpha;
      a0 = 1 + alpha; a1 = -2 * c; a2 = 1 - alpha;
      break;
    case PEAKING:
      b0 = 1 + alpha * A; b1 = -2 * c; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * c; a2 = 1 - alpha / A;
      break;
    default: {  // shelves, slope 1
      double two_root_a_alpha = 2 * dmath::sqrt(A) * (s / 2) * dmath::SQRT2;
      double sign = type == LOWSHELF ? 1 : -1;
      b0 = A * (A + 1 - sign * (A - 1) * c + two_root_a_alpha);
      b1 = sign * 2 * A * (A - 1 - sign * (A + 1) * c);
      b2 = A * (A + 1 - sign * (A - 1) * c - two_root_a_alpha);
      a0 = A + 1 + sign * (A - 1) * c + two_root_a_alpha;
      a1 = -sign * 2 * (A - 1 + sign * (A + 1) * c);
      a2 = A + 1 + sign * (A - 1) * c - two_root_a_alpha;
      break;
    }
  }

  return {b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0};
}

// The filters of some bands, into a set
void design_bands(const Band *bands, int32_t band_count, EqSet &set) {
  set.count = 0;
  for (int b = 0; b < band_count; b++) {
    const Band &band = bands[b];
    int32_t type = static_cast<int32_t>(band.type);
    bool flat = (type == PEAKING || type == LOWSHELF || type == HIGHSHELF) && band.gain == 0;
    if (band.on == 0 || flat) continue;

    if (type != HIGHPASS && type != LOWPASS) {
      set.section[set.count++] = coefficients(type, band.frequency, band.gain, band.q);
      continue;
    }

    // A Butterworth cut of slope/12 filters, its resonance on the sharpest (the last)
    int n = static_cast<int>(band.slope / 12);
    if (n < 1) n = 1;
    if (n > 4) n = 4;
    double qs[4];
    for (int k = 0; k < n; k++) qs[k] = 1 / (2 * dmath::cos((2 * k + 1) * dmath::PI / (4 * n)));
    for (int i = 1; i < n; i++)
      for (int j = i; j > 0 && qs[j - 1] > qs[j]; j--) {
        double t = qs[j]; qs[j] = qs[j - 1]; qs[j - 1] = t;
      }
    double resonance = band.q / dmath::SQRT1_2;
    for (int k = 0; k < n; k++) {
      double q = k == n - 1 ? qs[k] * resonance : qs[k];
      set.section[set.count++] = coefficients(type, band.frequency, band.gain, q);
    }
  }
}

// The filters of the voice's bands, or of the band heard alone, into a set
void design(const Voice &voice, EqSet &set) {
  if (!voice.listening) {
    design_bands(voice.bands, voice.band_count, set);
    return;
  }
  set.count = 0;
  set.section[set.count++] = coefficients(BANDPASS, voice.listen_frequency, 0, voice.listen_q);
}

void clear(EqSet &set) {
  for (int k = 0; k < MAX_SECTIONS; k++) {
    set.s1[k] = splat(0);
    set.s2[k] = splat(0);
  }
}

// The voice is heard in the play under way: sounding, or under the playhead and about to
inline bool sounding(const Voice &voice, bool is_audition) {
  if (is_audition) return audition_state == AUDITIONING;
  if (transport != PLAYING && transport != STOPPING) return false;
  if (voice.run == SOUNDING || voice.run == RINGING) return true;
  return voice.run == NOT_YET && cursor >= voice.start && cursor < voice.start + voice.length;
}

// Its presence is above zero, or on its way
inline bool audible(const Voice &voice) {
  return voice.presence.value != 0 || voice.presence.left != 0;
}

// A new EQ: crossfaded from the old one while the voice is heard, at once otherwise
void redesign(Voice &voice, bool is_audition) {
  if (sounding(voice, is_audition)) {
    int32_t next = 1 - voice.active;
    design(voice, voice.eq[next]);
    clear(voice.eq[next]);
    voice.active = next;
    voice.xfade_left = xfade_frames;
  } else {
    design(voice, voice.eq[voice.active]);
    clear(voice.eq[voice.active]);
    voice.xfade_left = 0;
  }
}

// Its dynamics from rest: no reduction, the gate closed, no slot halfway on or off. A voice
// that starts or jumps does, in playback and in the export alike.
void rest_dynamics(Voice &voice) {
  voice.gate.rest();
  voice.compressor[0].rest();
  voice.compressor[1].rest();
  voice.deesser.rest();
  ramp_to(voice.gate_wet, voice.gate_wet.target, 0);
  ramp_to(voice.compressor_wet[0], voice.compressor_wet[0].target, 0);
  ramp_to(voice.compressor_wet[1], voice.compressor_wet[1].target, 0);
  ramp_to(voice.deesser_wet, voice.deesser_wet.target, 0);
}

// And its de-esser's filters silent too, as its EQ's
void clear_dynamics(Voice &voice) {
  voice.deesser.clear();
  rest_dynamics(voice);
}

// A slot switched on or off: crossfaded while the voice is heard, at once otherwise. One that
// comes on from off starts from nothing.
template <class Slot>
void switch_slot(Voice &voice, Slot &slot, Ramp &wet, bool on, bool is_audition) {
  double target = on ? 1 : 0;
  if (wet.target == target) return;
  if (on && wet.value == 0 && wet.left == 0) slot.clear();
  ramp_to(wet, target, sounding(voice, is_audition) && audible(voice) ? xfade_frames : 0);
}

// A slot over block indices [first, end) of `input` (`process` runs it): its output, mixed with
// what came in while it fades in or out; the most it reduced. Off and still, it does not run.
// Its switch automated (`lane_wet`), it runs all the time and is heard as far as the lane says.
template <class Slot, class Process>
double run_slot(Slot &slot, Ramp &wet, const double *lane_wet, int first, int end,
                Process process) {
  if (lane_wet) {
    for (int i = first; i < end; i++) dry[i] = input[i];
    double most = process(first, end);
    bool heard = false;
    for (int i = first; i < end; i++) {
      advance(wet);  // its own switch's ramp goes on, for when the lane is gone
      double w = lane_wet[i];
      if (w != 0) heard = true;
      input[i] = dry[i] + splat(w) * (input[i] - dry[i]);
    }
    return heard ? most : 0;
  }
  if (wet.value == 0 && wet.left == 0) return 0;
  bool mixing = wet.left > 0 || wet.value != 1;
  if (mixing)
    for (int i = first; i < end; i++) dry[i] = input[i];
  double most = process(first, end);
  if (mixing) {
    for (int i = first; i < end; i++) {
      double w = advance(wet);
      input[i] = dry[i] + splat(w) * (input[i] - dry[i]);
    }
    if (wet.value == 0 && wet.left == 0) slot.clear();
  }
  return most;
}

// The numbers each slot's set() takes, in its order, as automation knows them
constexpr int32_t GATE_PARAMS[5] = {AUTO_GATE_THRESHOLD, AUTO_GATE_DEPTH, AUTO_GATE_ATTACK,
                                    AUTO_GATE_HOLD, AUTO_GATE_RELEASE};
constexpr int32_t COMPRESSOR_PARAMS[5] = {AUTO_COMPRESSOR_THRESHOLD, AUTO_COMPRESSOR_RATIO,
                                          AUTO_COMPRESSOR_KNEE, AUTO_COMPRESSOR_ATTACK,
                                          AUTO_COMPRESSOR_RELEASE};
constexpr int32_t DEESSER_PARAMS[2] = {AUTO_DEESSER_FREQUENCY, AUTO_DEESSER_AMOUNT};

// The clip's own values of a slot's numbers, as its record gives them: what it is set to
void set_base(Voice &voice, const int32_t *params, int count, const double *values) {
  for (int k = 0; k < count; k++) voice.base[params[k]] = voice.held[params[k]] = values[k];
}

// A slot over block indices [a, b), one cell of the grid at a time while any of its numbers has
// a lane: each held at its cell's value, the slot set again only when one changed
template <class Set, class Process>
double by_cells(Voice &voice, const int32_t *params, int count, int64_t rel, int a, int b,
                Set set, Process process) {
  bool automated = false;
  for (int k = 0; k < count; k++)
    if (voice.lanes.lane[params[k]].count) automated = true;
  if (!automated) return process(a, b);
  double most = 0;
  double values[5];
  for (int i = a; i < b;) {
    int64_t frame = rel + i;
    int next = i + cell_left(frame, voice.offset);
    if (next > b) next = b;
    bool changed = false;
    for (int k = 0; k < count; k++) {
      int32_t param = params[k];
      const Lane &lane = voice.lanes.lane[param];
      values[k] = lane.count ? held_at(lane, param, voice.base[param], frame, voice.offset)
                             : voice.base[param];
      if (values[k] != voice.held[param]) changed = true;
    }
    if (changed) {
      for (int k = 0; k < count; k++) voice.held[params[k]] = values[k];
      set(values);
    }
    most = max(most, process(i, next));
    i = next;
  }
  return most;
}

double run_gate(Voice &voice, int64_t rel, int a, int b) {
  return by_cells(
      voice, GATE_PARAMS, 5, rel, a, b,
      [&](const double *v) { voice.gate.set(v[0], v[1], v[2], v[3], v[4], rate); },
      [&](int from, int to) { return voice.gate.process(input, from, to); });
}

double run_compressor(Voice &voice, int32_t place, int64_t rel, int a, int b) {
  return by_cells(
      voice, COMPRESSOR_PARAMS, 5, rel, a, b,
      [&](const double *v) {
        voice.compressor[0].set(v[0], v[1], v[2], v[3], v[4], rate);
        voice.compressor[1].set(v[0], v[1], v[2], v[3], v[4], rate);
      },
      [&](int from, int to) {
        return voice.compressor[place].process(input, from, to, moving.makeup,
                                               moving.makeup_low, moving.makeup_high);
      });
}

double run_deesser(Voice &voice, int64_t rel, int a, int b) {
  return by_cells(
      voice, DEESSER_PARAMS, 2, rel, a, b,
      [&](const double *v) { voice.deesser.set(v[0], v[1], rate); },
      [&](int from, int to) { return voice.deesser.process(input, from, to); });
}

// A slot's switch, by its place in the Swap's switches: its ramp (the EQ has none: it is heard
// whole, its bands are its switch)
Ramp *switch_ramp(Voice &voice, int k) {
  if (k == 1) return &voice.gate_wet;
  if (k == 2) return &voice.compressor_wet[voice.compressor_place];
  if (k == 3) return &voice.deesser_wet;
  return nullptr;
}

inline bool swapping(const Ramp &ramp) { return ramp.value != 0 || ramp.left > 0; }

// What a voice's automation makes heard at one of its frames, without the ramps of a swap: its
// gain factor, pan and makeup offsets, and each slot's share heard
void lanes_at(Voice &voice, int64_t frame, double *out) {
  const Lane *lane = voice.lanes.lane;
  int64_t origin = voice.offset;
  const Lane &gain = lane[AUTO_GAIN], &pan = lane[AUTO_PAN];
  const Lane &makeup = lane[AUTO_COMPRESSOR_MAKEUP];
  out[SWAP_GAIN] = gain.count ? gain_factor_at(gain, frame, origin) : 1;
  out[SWAP_PAN] = pan.count ? moving_offset_at(pan, frame, origin) : 0;
  out[SWAP_MAKEUP] = makeup.count ? moving_offset_at(makeup, frame, origin) : 0;
  for (int k = 0; k < SWITCHES; k++) {
    const Lane &on = lane[AUTO_EQ_ON + k];
    Ramp *ramp = switch_ramp(voice, k);
    out[SWAP_SWITCH + k] = on.count ? switch_wet_at(on, frame, switch_frames)
                                    : (ramp ? ramp->target : 1);
  }
}

// The de-esser on when asked for with an amount, or with a lane that may give it one; else a
// bypass, the input as it is
void switch_deesser(Voice &voice, bool is_audition) {
  const Lane *lane = voice.lanes.lane;
  bool on = voice.deesser_asked && (voice.base[AUTO_DEESSER_AMOUNT] > 0 ||
                                    lane[AUTO_DEESSER_AMOUNT].count || lane[AUTO_DEESSER_ON].count);
  switch_slot(voice, voice.deesser, voice.deesser_wet, on, is_audition);
}

// A voice's lanes changed: while it is heard, each moving value goes from what was heard there
// to the new lanes' over a ramp (a switch over its crossfade)
void swap_lanes(Voice &voice, const double *data, int32_t count, bool is_audition, bool live,
                int64_t frame) {
  double before[SWAPS], after[SWAPS];
  if (live) {
    lanes_at(voice, frame, before);
    for (int s = 0; s < SWAPS; s++) before[s] += voice.swap[s].value;
    // A switch heard through its own ramp: what that ramp has reached
    for (int k = 0; k < SWITCHES; k++) {
      Ramp *ramp = switch_ramp(voice, k);
      double &heard = before[SWAP_SWITCH + k];
      if (voice.lanes.lane[AUTO_EQ_ON + k].count || swapping(voice.swap[SWAP_SWITCH + k]))
        heard = clamp(heard, 0, 1);
      else
        heard = ramp ? ramp->value : 1;
    }
  }
  read_lanes(voice.lanes, data, count);
  if (voice.deesser_asked) switch_deesser(voice, is_audition);
  if (!live) {
    for (Ramp &ramp : voice.swap) ramp_to(ramp, 0, 0);
    place_pan(voice, voice.pan.value);
    return;
  }
  lanes_at(voice, frame, after);
  for (int s = 0; s < SWAPS; s++) {
    voice.swap[s].value = before[s] - after[s];
    ramp_to(voice.swap[s], 0, s < SWAP_SWITCH ? ramp_frames : switch_frames);
  }
}

// The ramps of a swap added to a lane's values over block indices [first, end)
void add_swap(Ramp &ramp, int first, int end, double *out) {
  if (!swapping(ramp)) return;
  for (int i = first; i < end; i++) out[i] += advance(ramp);
}

inline void fill(double *out, int first, int end, double value) {
  for (int i = first; i < end; i++) out[i] = value;
}

// The voice's automation over block indices [first, end), for its frames from rel + first
void prepare_lanes(Voice &voice, int64_t rel, int first, int end) {
  moving = Moving{};
  bool any = voice.lanes.any;
  for (const Ramp &ramp : voice.swap)
    if (swapping(ramp)) any = true;
  if (!any) return;
  const Lane *lane = voice.lanes.lane;

  const Lane &gain = lane[AUTO_GAIN];
  if (gain.count || swapping(voice.swap[SWAP_GAIN])) {
    if (gain.count) gain_factors(gain, rel, voice.offset, first, end, lane_gain);
    else fill(lane_gain, first, end, 1);
    add_swap(voice.swap[SWAP_GAIN], first, end, lane_gain);
    moving.gain = lane_gain;
    moving.gain_low = gain.count ? gain.min : 0;
    moving.gain_high = gain.count ? gain.max : 1e300;
  }

  const Lane &pan = lane[AUTO_PAN];
  if (pan.count || swapping(voice.swap[SWAP_PAN])) {
    if (pan.count) moving_offsets(pan, rel, voice.offset, first, end, lane_pan);
    else fill(lane_pan, first, end, 0);
    add_swap(voice.swap[SWAP_PAN], first, end, lane_pan);
    moving.pan = lane_pan;
  }

  const Lane &makeup = lane[AUTO_COMPRESSOR_MAKEUP];
  if (makeup.count || swapping(voice.swap[SWAP_MAKEUP])) {
    if (makeup.count) moving_offsets(makeup, rel, voice.offset, first, end, lane_makeup);
    else fill(lane_makeup, first, end, 0);
    add_swap(voice.swap[SWAP_MAKEUP], first, end, lane_makeup);
    moving.makeup = lane_makeup;
    moving.makeup_low = makeup.count ? makeup.min : -1e300;
    moving.makeup_high = makeup.count ? makeup.max : 1e300;
  }

  for (int k = 0; k < SWITCHES; k++) {
    const Lane &on = lane[AUTO_EQ_ON + k];
    Ramp &swap = voice.swap[SWAP_SWITCH + k];
    if (!on.count && !swapping(swap)) continue;
    double *wet = lane_wet[k];
    if (on.count) switch_wets(on, rel, first, end, switch_frames, wet);
    else {
      Ramp *ramp = switch_ramp(voice, k);
      fill(wet, first, end, ramp ? ramp->target : 1);
    }
    if (swapping(swap)) {
      add_swap(swap, first, end, wet);
      for (int i = first; i < end; i++) wet[i] = clamp(wet[i], 0, 1);
    }
    moving.wet[k] = wet;
  }
}

// A voice ready to start a play: no state from before, its values reached
void restart(Voice &voice) {
  voice.run = NOT_YET;
  voice.level = -1;
  clear(voice.eq[0]);
  clear(voice.eq[1]);
  clear_dynamics(voice);
  voice.xfade_left = 0;
  ramp_to(voice.gain, voice.gain.target, 0);
  ramp_to(voice.pan, voice.pan.target, 0);
  ramp_to(voice.unheard, voice.unheard.target, 0);
  ramp_to(voice.trim, voice.trim.target, 0);
  for (Ramp &ramp : voice.swap) ramp_to(ramp, 0, 0);
  place_pan(voice, voice.pan.value);
  ramp_to(voice.presence, voice.ready && !voice.muted ? 1 : 0, 0);
}

// The fades' gain `frame` frames into the clip
inline double fade_at(const Voice &voice, int64_t frame) {
  double time = static_cast<double>(frame) / rate;
  if (time < voice.fade_in) return fade_gain(voice.in_curve, time / voice.fade_in);
  double out_start = voice.duration - voice.fade_out;
  if (voice.fade_out > 0 && time >= out_start)
    return fade_gain(voice.out_curve, 1 - (time - out_start) / voice.fade_out);
  return 1;
}

// A compared version's level: heard (0) to not (1) along an equal-power curve, times its match
inline double level_of(double unheard, double trim_db) {
  double heard = unheard == 0 ? 1 : unheard == 1 ? 0 : dmath::cos(dmath::HALF_PI * unheard);
  return trim_db == 0 ? heard : heard * dmath::exp(trim_db * (dmath::LN10 / 20));
}

// --- Rings (ADR 016, section 3) ---

inline int32_t pow2_floor(int32_t value) {
  int32_t power = 1;
  while (power <= value / 2) power *= 2;
  return power;
}

// A ring's frames for a source of these channels
inline int32_t ring_frames(int32_t channels) {
  return ring_samples >= channels ? pow2_floor(ring_samples / channels) : 0;
}

// The request as the reader sees it: odd while it changes, then its new generation
void publish_request(int32_t index) {
  RingHeader &header = shared_rings.ring[index];
  PoolRing &ring = pool[index];
  int32_t sequence = header.request;
  __atomic_store_n(&header.request, sequence + 1, __ATOMIC_SEQ_CST);
  __atomic_store_n(&header.source, ring.refs > 0 ? ring.source : -1, __ATOMIC_SEQ_CST);
  __atomic_store_n(&header.first, ring.first, __ATOMIC_SEQ_CST);
  __atomic_store_n(&header.end, ring.end, __ATOMIC_SEQ_CST);
  __atomic_store_n(&header.frames, ring.frames, __ATOMIC_SEQ_CST);
  __atomic_store_n(&header.channels, ring.channels, __ATOMIC_SEQ_CST);
  __atomic_store_n(&header.consumed, static_cast<int64_t>(0), __ATOMIC_SEQ_CST);
  ring.generation = sequence + 2;
  __atomic_store_n(&header.request, sequence + 2, __ATOMIC_SEQ_CST);
  wake_reader = true;
}

// Frames written from the window's first, for the ring's request and no other
inline int64_t written_of(int32_t index) {
  uint64_t word = static_cast<uint64_t>(
      __atomic_load_n(&shared_rings.ring[index].written, __ATOMIC_SEQ_CST));
  if (((word >> 40) & 0xFFFFFF) != (static_cast<uint32_t>(pool[index].generation) & 0xFFFFFF)) {
    return 0;
  }
  return static_cast<int64_t>(word & ((static_cast<uint64_t>(1) << 40) - 1));
}

// A ring on source frames [first, end): one already holding that whole window, else a free one;
// its index + 1, 0 when the pool has none
int32_t request_ring(int32_t source, int64_t first, int64_t end) {
  int32_t channels = clamp_channels(sources[source].channels);
  int32_t frames = ring_frames(channels);
  if (end > sources[source].frames) end = sources[source].frames;
  if (end <= first || frames == 0) return 0;
  bool fixed = end - first <= frames;
  int32_t count = shared_rings.count;
  if (fixed) {
    for (int32_t i = 0; i < count; i++) {
      PoolRing &ring = pool[i];
      if (ring.refs > 0 && ring.fixed && ring.source == source && ring.first == first &&
          ring.end == end) {
        ring.refs++;
        return i + 1;
      }
    }
  }
  if (free_count == 0) {
    rings_wanted++;
    return 0;
  }
  int32_t index = free_rings[--free_count];
  PoolRing &ring = pool[index];
  ring.refs = 1;
  ring.source = source;
  ring.channels = channels;
  ring.frames = frames;
  ring.mask = static_cast<uint64_t>(frames) - 1;
  ring.first = first;
  ring.end = end;
  ring.consumed = 0;
  ring.fixed = fixed;
  publish_request(index);
  return index + 1;
}

void release_ring(int32_t &ref) {
  if (!ref) return;
  int32_t index = ref - 1;
  ref = 0;
  PoolRing &ring = pool[index];
  if (--ring.refs > 0) return;
  publish_request(index);
  free_rings[free_count++] = index;
}

// The ring holds source frame `frame`, or will without another request: a fixed window all of
// it, a sliding one from what is kept behind its playhead to as far as the reader may write
inline bool covers(int32_t ref, int32_t source_ref, int64_t frame) {
  if (!ref) return false;
  const PoolRing &ring = pool[ref - 1];
  if (ring.source != source_ref - 1 || frame < ring.first || frame >= ring.end) return false;
  if (ring.fixed) return true;
  int64_t at = frame - ring.first;
  return at >= ring.consumed && at < ring.consumed + ring.frames;
}

// What a sliding ring keeps behind its playhead, and what a start waits for in it: the
// parameters, or a quarter and a half of a ring too small for them (a source of many channels)
inline int64_t margin_of(const PoolRing &ring) {
  int64_t most = ring.frames / 4;
  return margin_frames < most ? margin_frames : most;
}
inline int64_t priming_of(const PoolRing &ring) {
  int64_t most = ring.frames / 2;
  return ring.fixed || priming_frames < most ? priming_frames : most;
}

// The mixer no longer reads a sliding ring before `at` (frames from its first)
inline void consume(int32_t ref, int64_t at) {
  PoolRing &ring = pool[ref - 1];
  if (ring.fixed || at <= ring.consumed) return;
  ring.consumed = at;
  __atomic_store_n(&shared_rings.ring[ref - 1].consumed, at, __ATOMIC_SEQ_CST);
}

// The voice's ring for a source frame: the one it reads, or its next one, which then takes over
int32_t ring_at(Voice &voice, int64_t frame) {
  if (covers(voice.ring_ref, voice.source_ref, frame)) return voice.ring_ref;
  if (!covers(voice.next_ref, voice.source_ref, frame)) return 0;
  release_ring(voice.ring_ref);
  voice.ring_ref = voice.next_ref;
  voice.next_ref = 0;
  return voice.ring_ref;
}

// A voice's place as rings are assigned for it: with a deferred change, as it will be
struct Place {
  int32_t source_ref;
  int64_t start, offset, length;
  bool on;  // its audio is there and it is not muted
};

Place place_of(const Voice &voice) {
  Place place{voice.source_ref, voice.start, voice.offset, voice.length, false};
  bool ready = voice.ready, muted = voice.muted;
  if (voice.has_source) {
    place.source_ref = static_cast<int32_t>(voice.deferred_source.v[3]);
    ready = voice.deferred_source.v[5] != 0;
  }
  if (voice.has_place) {
    place.start = to_frames(voice.deferred_place.v[0]);
    place.offset = static_cast<int64_t>(voice.deferred_place.v[1]);
    place.length = static_cast<int64_t>(voice.deferred_place.v[2]);
    muted = voice.deferred_place.v[4] != 0;
  }
  place.on = ready && !muted;
  if (place.source_ref) {
    // No more than its source holds
    int64_t have = sources[place.source_ref - 1].frames - place.offset;
    if (place.length > have) place.length = have > 0 ? have : 0;
  }
  return place;
}

struct Piece {
  int64_t a, b;  // source frames
};

// A pass from `from` will wrap at the loop's end
inline bool loop_from(int64_t from) {
  return loop_on && loop_end > loop_start && from < loop_end;
}

// The source frames a place needs within the horizon of a playhead at `from`, in play order:
// the pass under way, then the one after the loop's wrap
int pieces_of(const Place &place, int64_t from, bool wraps, Piece *need) {
  int count = 0;
  int64_t start = place.start, end = place.start + place.length;
  int64_t pass_end = wraps ? loop_end : INT64_MAX;
  int64_t a = from > start ? from : start;
  int64_t b = end < pass_end ? end : pass_end;
  if (a < b && a < from + horizon_frames) {
    need[count++] = {place.offset + a - start, place.offset + b - start};
  }
  if (wraps && pass_end - from < horizon_frames) {
    a = loop_start > start ? loop_start : start;
    b = end < loop_end ? end : loop_end;
    if (a < b && (pass_end - from) + (a - loop_start) < horizon_frames) {
      need[count++] = {place.offset + a - start, place.offset + b - start};
    }
  }
  return count;
}

// A ring for a place from source frame `frame`: the whole clip when it fits a ring, else the
// part of it a loop plays over when that fits (both filled once); else a window that slides
// from `frame` to the clip's end
int32_t request_for(const Place &place, int64_t frame, bool looped) {
  int32_t source = place.source_ref - 1;
  int32_t capacity = ring_frames(clamp_channels(sources[source].channels));
  int64_t low = place.offset, high = place.offset + place.length;
  if (high - low <= capacity) return request_ring(source, low, high);
  if (looped && loop_on && loop_end > loop_start) {
    int64_t a = loop_start - place.start, b = loop_end - place.start;
    a = a < 0 ? 0 : (a > place.length ? place.length : a);
    b = b < 0 ? 0 : (b > place.length ? place.length : b);
    if (place.offset + a <= frame && frame < place.offset + b && b - a <= capacity) {
      return request_ring(source, place.offset + a, place.offset + b);
    }
  }
  return request_ring(source, frame, high);
}

// Rings for what a voice needs. Held: its ring plays on until a deferred change applies, and
// the ring for after it waits as its next one.
void assign(Voice &voice, const Place &place, const Piece *need, int count, bool held,
            bool looped) {
  if (held) {
    if (count == 0) {
      release_ring(voice.next_ref);
    } else if (!covers(voice.next_ref, place.source_ref, need[0].a)) {
      release_ring(voice.next_ref);
      voice.next_ref = request_for(place, need[0].a, looped);
    }
    return;
  }
  if (count == 0) {
    release_ring(voice.ring_ref);
    release_ring(voice.next_ref);
    return;
  }
  if (!covers(voice.ring_ref, place.source_ref, need[0].a)) {
    release_ring(voice.ring_ref);
    if (covers(voice.next_ref, place.source_ref, need[0].a)) {
      voice.ring_ref = voice.next_ref;
      voice.next_ref = 0;
    } else {
      voice.ring_ref = request_for(place, need[0].a, looped);
    }
  }
  if (voice.ring_ref) {
    const PoolRing &ring = pool[voice.ring_ref - 1];
    consume(voice.ring_ref, need[0].a - ring.first - margin_of(ring));
  }

  // What comes after: the rest of this piece past a fixed window, else the next piece
  Piece then{0, 0};
  bool more = false;
  if (voice.ring_ref && pool[voice.ring_ref - 1].end < need[0].b) {
    then = {pool[voice.ring_ref - 1].end, need[0].b};
    more = true;
  } else if (count > 1) {
    then = need[1];
    more = true;
  }
  if (more && !covers(voice.ring_ref, place.source_ref, then.a)) {
    if (!covers(voice.next_ref, place.source_ref, then.a)) {
      release_ring(voice.next_ref);
      voice.next_ref = request_for(place, then.a, looped);
    }
  } else {
    release_ring(voice.next_ref);
  }
}

// The frames a piece needs first are written: the priming, or all of it when it is shorter
bool primed(const Voice &voice, int32_t source_ref, const Piece &need) {
  int32_t ref = covers(voice.ring_ref, source_ref, need.a)
                    ? voice.ring_ref
                    : (covers(voice.next_ref, source_ref, need.a) ? voice.next_ref : 0);
  if (!ref) return false;
  const PoolRing &ring = pool[ref - 1];
  int64_t until = ring.end < need.b ? ring.end : need.b;
  int64_t priming = priming_of(ring);
  int64_t want = until - need.a < priming ? until - need.a : priming;
  return ring.first + written_of(ref - 1) - need.a >= want;
}

// --- Reading ---

// Where the frames of a run are
struct Span {
  const float *data;
  int64_t base;   // block index i is frame base + i of `data` (through the mask)
  uint64_t mask;  // a ring's; 0: a source in memory
  int64_t reach;  // frames there from the run's first; INT64_MAX: all the voice needs
};

// The gain of a frame with `left` frames of its audio there, itself included: a voice running
// out fades out over the declick's frames before its last one, and back in when more comes
inline double starve_gain(Voice &voice, int64_t left) {
  int32_t level = voice.level;
  if (level < 0) {
    level = left >= declick_frames ? declick_frames : 0;
  } else {
    if (level < declick_frames) level++;
    if (left < level) level = static_cast<int32_t>(left);
  }
  voice.level = level;
  if (level == declick_frames) return 1;
  underrun_count++;
  return static_cast<double>(level) / declick_frames;
}

// Source frames of block indices [first, ready), with gain, fades and presence
template <int CHANNELS>
void read_frames(Voice &voice, int64_t rel, int first, int ready, bool fades, const Span &span) {
  const float *data = span.data;
  uint64_t mask = span.mask;
  for (int i = first; i < ready; i++) {
    int64_t frame = rel + i;
    int64_t at = span.base + i;
    if (mask) at = static_cast<int64_t>(static_cast<uint64_t>(at) & mask);
    const float *sample = data + at * CHANNELS;
    double gain = advance(voice.gain);
    if (moving.gain) gain = clamp(gain * moving.gain[i], moving.gain_low, moving.gain_high);
    if (fades && (frame < voice.in_end || frame >= voice.out_start))
      gain = gain * fade_at(voice, frame);
    double presence = advance(voice.presence);
    if (presence != 1) gain = gain * presence;
    int64_t left = span.reach - (i - first);
    if (voice.level != declick_frames || left < declick_frames)
      gain = gain * starve_gain(voice, left);
    double left_sample = sample[0];
    double right_sample = CHANNELS == 2 ? static_cast<double>(sample[1]) : 0.0;
    input[i] = v2d{left_sample * gain, right_sample * gain};
  }
}

// Web Audio's speaker down-mix to stereo (its specification), for sources of more than two
// channels: quad and 5.1 by their coefficients (5.1's LFE left out), any other count keeps its
// first two channels, as the browser does
v2d down_mix(const float *sample, int32_t channels) {
  double left = sample[0], right = sample[1];
  if (channels == 4) return v2d{0.5 * (left + sample[2]), 0.5 * (right + sample[3])};
  if (channels == 6) {
    double center = sample[2];
    return v2d{left + dmath::SQRT1_2 * (center + sample[4]),
               right + dmath::SQRT1_2 * (center + sample[5])};
  }
  return v2d{left, right};
}

// read_frames for more than two channels: each frame down-mixed to stereo first
void read_frames_down_mixed(Voice &voice, int64_t rel, int first, int ready, bool fades,
                            const Span &span) {
  const float *data = span.data;
  uint64_t mask = span.mask;
  for (int i = first; i < ready; i++) {
    int64_t frame = rel + i;
    int64_t at = span.base + i;
    if (mask) at = static_cast<int64_t>(static_cast<uint64_t>(at) & mask);
    double gain = advance(voice.gain);
    if (moving.gain) gain = clamp(gain * moving.gain[i], moving.gain_low, moving.gain_high);
    if (fades && (frame < voice.in_end || frame >= voice.out_start))
      gain = gain * fade_at(voice, frame);
    double presence = advance(voice.presence);
    if (presence != 1) gain = gain * presence;
    int64_t left = span.reach - (i - first);
    if (voice.level != declick_frames || left < declick_frames)
      gain = gain * starve_gain(voice, left);
    input[i] = down_mix(data + at * voice.channels, voice.channels) * splat(gain);
  }
}

inline void read_span(Voice &voice, int64_t rel, int first, int ready, bool fades,
                      const Span &span) {
  if (voice.channels == 2) read_frames<2>(voice, rel, first, ready, fades, span);
  else if (voice.channels == 1) read_frames<1>(voice, rel, first, ready, fades, span);
  else read_frames_down_mixed(voice, rel, first, ready, fades, span);
}

// Block indices [first, end) of a voice read through rings: as far as its frames are written;
// the index reached
int read_rings(Voice &voice, int64_t rel, int first, int end, bool fades) {
  // What this pass needs of the clip: to its end, or to the loop's wrap
  int64_t need = voice.length;
  if (fades && loop_armed && loop_end - voice.start < need) need = loop_end - voice.start;
  int i = first;
  while (i < end) {
    int64_t frame = voice.offset + rel + i;
    int32_t ref = ring_at(voice, frame);
    if (!ref) break;
    const PoolRing &ring = pool[ref - 1];
    int64_t limit = ring.first + written_of(ref - 1);
    if (limit > ring.end) limit = ring.end;
    int64_t reach = limit - frame;
    if (reach <= 0) break;
    int count = end - i < reach ? end - i : static_cast<int>(reach);
    int64_t wanted = voice.offset + need - frame;
    if (reach < wanted && limit == ring.end && voice.next_ref) {
      // Past a fixed window, its next ring goes on from there
      const PoolRing &next = pool[voice.next_ref - 1];
      if (next.source == ring.source && next.first == ring.end) {
        int64_t more = written_of(voice.next_ref - 1);
        reach += more < next.end - next.first ? more : next.end - next.first;
      }
    }
    Span span{ring.data, frame - ring.first - i, ring.mask, reach >= wanted ? INT64_MAX : reach};
    read_span(voice, rel, i, i + count, fades, span);
    i += count;
  }
  if (i < end) {
    voice.level = 0;
    underrun_count += end - i;
  }
  return i;
}

// Run a set's filters over block indices [first, end) of `buffer`
void filter(EqSet &set, v2d *buffer, int first, int end) {
  for (int k = 0; k < set.count; k++) {
    const Section &f = set.section[k];
    v2d b0 = splat(f.b0), b1 = splat(f.b1), b2 = splat(f.b2), a1 = splat(f.a1), a2 = splat(f.a2);
    v2d s1 = set.s1[k], s2 = set.s2[k];
    for (int i = first; i < end; i++) {
      v2d x = buffer[i];
      v2d y = b0 * x + s1;
      s1 = b1 * x - a1 * y + s2;
      s2 = b2 * x - a2 * y;
      buffer[i] = y;
    }
    set.s1[k] = flush(s1);
    set.s2[k] = flush(s2);
  }
}

// An EQ over block indices [first, b) of `input`: the set heard, crossfaded from the other one
// while a change settles
void run_eq(EqSet *sets, int32_t active, int32_t &xfade_left, int first, int b) {
  if (xfade_left > 0) {
    for (int i = first; i < b; i++) previous[i] = input[i];
    filter(sets[1 - active], previous, first, b);
  }
  filter(sets[active], input, first, b);
  if (xfade_left > 0) {
    for (int i = first; i < b && xfade_left > 0; i++) {
      double w = static_cast<double>(xfade_frames - xfade_left) / xfade_frames;
      input[i] = previous[i] * splat(1 - w) + input[i] * splat(w);
      xfade_left--;
    }
  }
}

// The tapped voice's or bus's frames after its chain, and what its dynamics reduced
void tap_frames(const double *reduced, int first, int b) {
  for (int k = 0; k < 3; k++) tapped_reduction[k] = max(tapped_reduction[k], reduced[k]);
  for (int i = first; i < b; i++) tapped_block[i] = input[i];
  uint32_t written = tap_rings.voice_written;
  for (int i = first; i < b; i++, written++) {
    uint32_t slot = (written & (VOICE_TAP_FRAMES - 1)) * 2;
    tap_rings.voice_ring[slot] = static_cast<float>(input[i][0]);
    tap_rings.voice_ring[slot + 1] = static_cast<float>(input[i][1]);
  }
  __atomic_store_n(&tap_rings.voice_written, written, __ATOMIC_RELEASE);
}

// A bus that is there, else Master
inline int32_t bus_at(int32_t index) {
  return index >= 0 && index < MAX_BUSES && buses[index].used ? index : 0;
}

// Frames [first, b) of `from` into a bus, times a gain ramped frame by frame (and, when given,
// the share of the sender still heard)
void add_to(Bus &to, const v2d *from, int first, int b, Ramp &gain, const double *heard) {
  to.fed = true;
  if (gain.left == 0 && !heard) {
    v2d g = splat(gain.value);
    for (int i = first; i < b; i++) to.sum[i] += from[i] * g;
    return;
  }
  for (int i = first; i < b; i++) {
    double g = advance(gain);
    if (heard) g = g * heard[i];
    to.sum[i] += from[i] * splat(g);
  }
}

// A send's frames, and its end once it has faded out
void send_frames(Send &send, const v2d *from, int first, int b, const double *heard) {
  add_to(buses[bus_at(send.to)], from, first, b, send.gain, heard);
  if (send.leaving && send.gain.value == 0 && send.gain.left == 0) send = Send{-1, false, false, {}};
}

// Frames [first, b) of `from` to where something goes: all to `output`, or from `previous` while
// `away` fades out after a change
void route(int32_t output, int32_t previous, Ramp &away, const v2d *from, int first, int b) {
  Bus &to = buses[bus_at(output)];
  to.fed = true;
  if (away.value == 0 && away.left == 0) {
    for (int i = first; i < b; i++) to.sum[i] += from[i];
    return;
  }
  Bus &was = buses[bus_at(previous)];
  was.fed = true;
  for (int i = first; i < b; i++) {
    double w = advance(away);
    to.sum[i] += from[i] * splat(1 - w);
    was.sum[i] += from[i] * splat(w);
  }
}

// A send set from a record: to a bus (-1: none, fading out first while heard), at `db` dB
void set_send(Send &send, int32_t to, double db, bool pre, bool live) {
  if (to < 0 || to >= MAX_BUSES) {
    if (send.to < 0) return;
    if (live) {
      send.leaving = true;
      ramp_to(send.gain, 0, ramp_frames);
    } else {
      send = Send{-1, false, false, {}};
    }
    return;
  }
  double gain = dmath::pow10(db / 20);
  if (send.to != to) {
    send = Send{to, pre, false, {}};
    ramp_to(send.gain, gain, live ? ramp_frames : 0);
    return;
  }
  send.leaving = false;
  if (send.flipping) {
    // Back to the side it is on: no flip after all
    if (pre == send.pre) {
      send.flipping = false;
      ramp_to(send.gain, gain, live ? ramp_frames : 0);
    } else {
      send.next_gain = gain;
    }
    return;
  }
  // To the other side of the fader while it sounds: out, across, back in
  if (pre != send.pre && live) {
    send.flipping = true;
    send.next_pre = pre;
    send.next_gain = gain;
    ramp_to(send.gain, 0, ramp_frames);
    return;
  }
  send.pre = pre;
  ramp_to(send.gain, gain, live ? ramp_frames : 0);
}

// A voice's frames after its pan into its bus, and into the buses it sends to
void route_voice(Voice &voice, int first, int b) {
  route(voice.output, voice.previous, voice.away, voice_out, first, b);
  for (Send &send : voice.sends)
    if (send.to >= 0) send_frames(send, voice_out, first, b, nullptr);
}

// One voice over block indices [a, b); `rel` is its frame at block index 0; into `out_l` and
// `out_r` (the audition's, heard as it is), or else into the buses it goes to
void render_voice(Voice &voice, int64_t rel, int a, int b, bool fades, bool tapped, double *out_l,
                  double *out_r) {
  if (voice.run == OVER || rel + b <= 0) return;
  int first = rel + a < 0 ? static_cast<int>(-rel) : a;
  if (voice.run == NOT_YET) voice.run = SOUNDING;

  // A muted voice, or one whose audio is not there, makes no sound until it fades back in
  bool silent = voice.presence.value == 0 && voice.presence.left == 0;
  if (silent) {
    if (rel + b >= voice.length) voice.run = OVER;
    return;
  }
  prepare_lanes(voice, rel, first, b);

  // [first, ready) reads the source; [ready, end) is not written yet; from `end` it is over
  int64_t to_end = voice.length - rel;
  int end = to_end < b ? (to_end > first ? static_cast<int>(to_end) : first) : b;
  int ready = end;
  if (voice.source_ref) {
    ready = read_rings(voice, rel, first, end, fades);
  } else {
    read_span(voice, rel, first, end, fades, Span{voice.data, voice.offset + rel, 0, INT64_MAX});
  }
  bool any_input = ready > first;
  for (int i = ready; i < b; i++) input[i] = splat(0);

  // The chain in its order (ADR 017): gate, compressor before the EQ, the EQ, compressor after
  // it, de-esser
  double reduced[3];
  int32_t place = voice.compressor_place;
  reduced[0] = run_slot(voice.gate, voice.gate_wet, moving.wet[1], first, b,
                        [&](int from, int to) { return run_gate(voice, rel, from, to); });
  reduced[1] = run_slot(
      voice.compressor[1], voice.compressor_wet[1], place == 1 ? moving.wet[2] : nullptr, first,
      b, [&](int from, int to) { return run_compressor(voice, 1, rel, from, to); });

  // The EQ, crossfaded from the previous one while a change settles; its switch automated, heard
  // as far as its lane says
  const double *eq_wet = moving.wet[0];
  if (eq_wet)
    for (int i = first; i < b; i++) dry[i] = input[i];
  run_eq(voice.eq, voice.active, voice.xfade_left, first, b);
  if (eq_wet)
    for (int i = first; i < b; i++) input[i] = dry[i] + splat(eq_wet[i]) * (input[i] - dry[i]);

  double after_eq = run_slot(
      voice.compressor[0], voice.compressor_wet[0], place == 0 ? moving.wet[2] : nullptr, first,
      b, [&](int from, int to) { return run_compressor(voice, 0, rel, from, to); });
  reduced[1] = max(reduced[1], after_eq);
  reduced[2] = run_slot(voice.deesser, voice.deesser_wet, moving.wet[3], first, b,
                        [&](int from, int to) { return run_deesser(voice, rel, from, to); });

  if (tapped) tap_frames(reduced, first, b);

  // Its level as a compared clip's version, then pan, ramped while they move, then into the sum
  // in the voices' fixed order
  bool leveled = voice.unheard.value != 0 || voice.unheard.left > 0 || voice.trim.value != 0 ||
                 voice.trim.left > 0;
  double steady = -1;
  for (int i = first; i < b; i++) {
    if (moving.pan) {
      double pan = clamp(advance(voice.pan) + moving.pan[i], -1, 1);
      if (pan != voice.placed) place_pan(voice, pan);
    } else if (voice.pan.left > 0) {
      place_pan(voice, advance(voice.pan));
    }
    double l = input[i][0], r = input[i][1];
    if (leveled) {
      bool moving = voice.unheard.left > 0 || voice.trim.left > 0;
      double g = steady;
      if (moving || g < 0) {
        g = level_of(advance(voice.unheard), advance(voice.trim));
        if (!moving) steady = g;
      }
      l *= g;
      r *= g;
    }
    if (out_l) {
      out_l[i] += voice.ll * l + voice.rl * r;
      out_r[i] += voice.lr * l + voice.rr * r;
    } else {
      voice_out[i] = v2d{voice.ll * l + voice.rl * r, voice.lr * l + voice.rr * r};
    }
  }
  if (!out_l) route_voice(voice, first, b);

  // Past its end the voice rings on through its filters, until they fall silent
  if (!any_input && rel + first >= voice.length) {
    double state = 0;
    for (int i = first; i < b; i++) state = max(state, peak(input[i]));
    for (int s = 0; s < 2; s++)
      for (int k = 0; k < voice.eq[s].count; k++)
        state = max(state, max(peak(voice.eq[s].s1[k]), peak(voice.eq[s].s2[k])));
    state = max(state, voice.deesser.ringing());
    if (state < TAIL_SILENCE) {
      clear(voice.eq[0]);
      clear(voice.eq[1]);
      clear_dynamics(voice);
      voice.run = OVER;
    } else {
      voice.run = RINGING;
    }
  }
}

// A bus or an effect as new: zeroes in place (no temporary of its size on the stack)
template <class T>
void reset(T &value) {
  __builtin_memset(static_cast<void *>(&value), 0, sizeof value);
}

void Insert::clear() {
  ::mixer::clear(eq[0]);
  ::mixer::clear(eq[1]);
  xfade_left = 0;
  gate.clear();
  compressor.clear();
  deesser.clear();
}

// A balance on stereo: one side turned down, equal-power, the other as it is
void place_balance(Bus &bus, double pan) {
  bus.placed = pan;
  bus.left = pan > 0 ? dmath::cos(pan * dmath::HALF_PI) : 1;
  bus.right = pan < 0 ? dmath::sin((pan + 1) * dmath::HALF_PI) : 1;
}

// Master's limiter over block indices [a, b) of `input`: off, it only keeps what goes in (so that
// it comes on with its delay full); on, its delayed and limited output; between, the two
// crossfaded
void limit(Insert &insert, int a, int b) {
  Ramp &wet = insert.wet;
  if (wet.value == 0 && wet.left == 0) {
    master_limiter.feed(input, a, b);
    return;
  }
  bool mixing = wet.left > 0 || wet.value != 1;
  if (mixing)
    for (int i = a; i < b; i++) dry[i] = input[i];
  limiter_reduction = max(limiter_reduction, master_limiter.process(input, a, b));
  if (mixing) {
    for (int i = a; i < b; i++) {
      double w = advance(wet);
      input[i] = dry[i] + splat(w) * (input[i] - dry[i]);
    }
  }
}

// Something of the bus still sounds or moves: the frames just rendered (after its fader), a ramp
// under way, or an effect not at rest
bool rings(const Bus &bus, int a, int b) {
  for (int i = a; i < b; i++)
    if (peak(input[i]) >= TAIL_SILENCE) return true;
  if (bus.gain.left || bus.pan.left || bus.muted.left || bus.unheard.left || bus.away.left ||
      bus.dip.left || bus.reordering)
    return true;
  for (const Send &send : bus.sends)
    if (send.to >= 0 && send.gain.left) return true;
  for (int k = 0; k < bus.chain_count; k++) {
    const Insert &insert = bus.inserts[bus.chain[k]];
    if (insert.wet.left > 0 || insert.xfade_left > 0) return true;
    if (insert.wet.value == 0 && insert.type != INSERT_LIMITER) continue;
    switch (insert.type) {
      case INSERT_EQ:
        for (const EqSet &set : insert.eq)
          for (int s = 0; s < set.count; s++)
            if (peak(set.s1[s]) >= TAIL_SILENCE || peak(set.s2[s]) >= TAIL_SILENCE) return true;
        break;
      case INSERT_GATE:
        if (!insert.gate.at_rest()) return true;
        break;
      case INSERT_COMPRESSOR:
        if (!insert.compressor.at_rest()) return true;
        break;
      case INSERT_DEESSER:
        if (!insert.deesser.at_rest()) return true;
        break;
      case INSERT_LIMITER:
        if (!master_limiter.at_rest()) return true;
        break;
      default:
        break;
    }
  }
  return false;
}

// A bus over block indices [a, b): what came into it, its effects, sends, fader, balance and
// mute, out to where it goes; Master's input first through the transport's gain, and out to the
// speakers. A bus nothing goes into and that no longer rings is skipped: it would only give
// silence.
void render_bus(int32_t index, int a, int b) {
  Bus &bus = buses[index];
  bool master = index == 0;
  if (!bus.fed && bus.quiet) return;
  bool fed = bus.fed;
  bus.fed = false;
  // A solo leaves it out, or it is gone: nothing of it is heard anywhere
  if (!master && bus.unheard.value == 1 && bus.unheard.left == 0) {
    for (int i = a; i < b; i++) bus.sum[i] = splat(0);
    return;
  }
  bus.quiet = false;
  for (int i = a; i < b; i++) {
    input[i] = master ? bus.sum[i] * splat(transport_gain[i]) : bus.sum[i];
    bus.sum[i] = splat(0);
  }

  double reduced[3] = {0, 0, 0};
  for (int k = 0; k < bus.chain_count; k++) {
    Insert &insert = bus.inserts[bus.chain[k]];
    switch (insert.type) {
      case INSERT_EQ:
        run_slot(insert, insert.wet, nullptr, a, b, [&](int from, int to) {
          run_eq(insert.eq, insert.active, insert.xfade_left, from, to);
          return 0.0;
        });
        break;
      case INSERT_GATE:
        reduced[0] = max(reduced[0], run_slot(insert.gate, insert.wet, nullptr, a, b,
                                              [&](int from, int to) {
                                                return insert.gate.process(input, from, to);
                                              }));
        break;
      case INSERT_COMPRESSOR:
        reduced[1] = max(reduced[1], run_slot(insert.compressor, insert.wet, nullptr, a, b,
                                              [&](int from, int to) {
                                                return insert.compressor.process(input, from, to);
                                              }));
        break;
      case INSERT_DEESSER:
        reduced[2] = max(reduced[2], run_slot(insert.deesser, insert.wet, nullptr, a, b,
                                              [&](int from, int to) {
                                                return insert.deesser.process(input, from, to);
                                              }));
        break;
      case INSERT_LIMITER:
        limit(insert, a, b);
        break;
      default:
        break;
    }
  }
  if (index == tap_bus) tap_frames(reduced, a, b);

  // Dipped while its effects change order
  if (bus.dip.value != 0 || bus.dip.left > 0)
    for (int i = a; i < b; i++) input[i] = input[i] * splat(1 - advance(bus.dip));

  // How much of it is heard, while a solo or its removal changes that
  bool hearing = bus.unheard.value != 0 || bus.unheard.left > 0;
  if (hearing)
    for (int i = a; i < b; i++) heard_now[i] = 1 - advance(bus.unheard);
  const double *heard = hearing ? heard_now : nullptr;

  for (Send &send : bus.sends)
    if (send.to >= 0 && send.pre) send_frames(send, input, a, b, heard);

  // Its fader, balance and mute
  bool moving = bus.gain.left || bus.pan.left || bus.muted.left;
  if (moving || hearing || bus.gain.value != 1 || bus.placed != 0 || bus.muted.value != 0) {
    for (int i = a; i < b; i++) {
      double g = advance(bus.gain);
      if (bus.pan.left > 0) place_balance(bus, advance(bus.pan));
      double mute = advance(bus.muted);
      if (mute != 0) g = g * (1 - mute);
      if (heard) g = g * heard[i];
      input[i] = input[i] * v2d{g * bus.left, g * bus.right};
    }
  }

  for (Send &send : bus.sends)
    if (send.to >= 0 && !send.pre) send_frames(send, input, a, b, nullptr);

  // A send faded out to change sides of the fader comes back on the other side; effects that
  // change order do so once the bus has dipped to nothing, then it comes back
  for (Send &send : bus.sends) {
    if (!send.flipping || send.gain.value != 0 || send.gain.left) continue;
    send.flipping = false;
    send.pre = send.next_pre;
    ramp_to(send.gain, send.next_gain, ramp_frames);
  }
  if (bus.reordering && bus.dip.value == 1 && bus.dip.left == 0) {
    for (int32_t k = 0; k < bus.next_count; k++) bus.chain[k] = bus.next_chain[k];
    bus.chain_count = bus.next_count;
    bus.reordering = false;
    ramp_to(bus.dip, 0, ramp_frames);
  }

  if (master) {
    for (int i = a; i < b; i++) {
      master_l[i] += input[i][0];
      master_r[i] += input[i][1];
    }
  } else {
    route(bus.output, bus.previous, bus.away, input, a, b);
  }

  for (int i = a; i < b; i++) {
    double l = dmath::fabs(input[i][0]), r = dmath::fabs(input[i][1]);
    if (l > bus.peak_left) bus.peak_left = l;
    if (r > bus.peak_right) bus.peak_right = r;
    bus.squares += input[i][0] * input[i][0] + input[i][1] * input[i][1];
  }
  bus.level_frames += b - a;

  // Nothing came in and nothing rings: its filters' last whispers end, and it rests until
  // something comes in
  if (!fed && !rings(bus, a, b)) {
    for (int k = 0; k < bus.chain_count; k++) {
      Insert &insert = bus.inserts[bus.chain[k]];
      clear(insert.eq[0]);
      clear(insert.eq[1]);
    }
    bus.quiet = true;
  }
}

// At a play's start: every bus from rest, its values reached, nothing in its sums
void rest_buses() {
  for (Bus &bus : buses) {
    if (!bus.used) continue;
    for (v2d &frame : bus.sum) frame = splat(0);
    for (Insert &insert : bus.inserts) {
      insert.clear();
      ramp_to(insert.wet, insert.wet.target, 0);
    }
    for (Send &send : bus.sends) {
      if (send.flipping) {
        send.flipping = false;
        send.pre = send.next_pre;
        send.gain.target = send.next_gain;
      }
      ramp_to(send.gain, send.gain.target, 0);
      if (send.leaving) send = Send{-1, false, false, {}};
    }
    if (bus.reordering) {
      for (int32_t k = 0; k < bus.next_count; k++) bus.chain[k] = bus.next_chain[k];
      bus.chain_count = bus.next_count;
      bus.reordering = false;
    }
    ramp_to(bus.dip, 0, 0);
    ramp_to(bus.gain, bus.gain.target, 0);
    ramp_to(bus.pan, bus.pan.target, 0);
    place_balance(bus, bus.pan.value);
    ramp_to(bus.muted, bus.muted.target, 0);
    ramp_to(bus.unheard, bus.unheard.target, 0);
    ramp_to(bus.away, 0, 0);
    bus.fed = false;
    bus.quiet = true;
  }
  master_limiter.clear();
}

// The order buses are mixed in: by rank, Master last
void sort_buses() {
  bus_count = 0;
  for (int i = 1; i < MAX_BUSES; i++)
    if (buses[i].used) bus_order[bus_count++] = &buses[i];
  for (int i = 1; i < bus_count; i++) {
    Bus *moving = bus_order[i];
    int j = i - 1;
    while (j >= 0 && bus_order[j]->rank > moving->rank) {
      bus_order[j + 1] = bus_order[j];
      j--;
    }
    bus_order[j + 1] = moving;
  }
  bus_order[bus_count++] = &buses[0];
  bus_order_dirty = false;
}

// The frames Master's limiter delays what plays: its latency while it is on, else none
int32_t limiter_latency() {
  const Bus &master = buses[0];
  for (int k = 0; k < master.chain_count; k++) {
    const Insert &insert = master.inserts[master.chain[k]];
    if (insert.type == INSERT_LIMITER && insert.wet.target == 1) return master_limiter.latency();
  }
  return 0;
}

// An effect's values, as a BUS_CHAIN record gives them
void set_insert(Insert &insert, const double *v, int32_t count, bool live) {
  switch (insert.type) {
    case INSERT_EQ:
      insert.band_count = 0;
      for (int32_t k = 0; k + 5 <= count && insert.band_count < MAX_BANDS; k += 5)
        insert.bands[insert.band_count++] = {v[k], v[k + 1], v[k + 2], v[k + 3], v[k + 4], 1};
      insert.eq_dirty = true;
      break;
    case INSERT_GATE:
      if (count >= 5) insert.gate.set(v[0], v[1], v[2], v[3], v[4], rate);
      break;
    case INSERT_COMPRESSOR:
      if (count >= 6) {
        insert.compressor.set(v[0], v[1], v[2], v[3], v[4], rate);
        insert.compressor.set_makeup(v[5], live ? ramp_frames : 0);
      }
      break;
    case INSERT_DEESSER:
      if (count >= 2) insert.deesser.set(v[0], v[1], rate);
      break;
    case INSERT_LIMITER:
      if (count >= 3) master_limiter.set(v[0], v[1], v[2], live ? ramp_frames : 0);
      break;
    default:
      break;
  }
}

// A bus's effects, in order (abi.h, BUS_CHAIN): each slot's state kept while it stays; an effect
// switched or gone crossfades while the bus sounds; one gone fades out at its place
void apply_chain(Bus &bus, const double *data, int32_t doubles) {
  bool live = !bus.quiet;
  bool kept[MAX_BUS_INSERTS] = {};
  int32_t order[MAX_BUS_INSERTS];
  int32_t count = 0;
  int32_t effects = doubles > 0 ? static_cast<int32_t>(data[0]) : 0;
  int32_t at = 1;
  for (int32_t e = 0; e < effects && at + 4 <= doubles; e++) {
    int32_t slot = static_cast<int32_t>(data[at]);
    int32_t type = static_cast<int32_t>(data[at + 1]);
    bool on = data[at + 2] != 0;
    int32_t values = static_cast<int32_t>(data[at + 3]);
    const double *v = data + at + 4;
    at += 4 + values;
    if (slot < 0 || slot >= MAX_BUS_INSERTS || at > doubles || kept[slot]) continue;
    if (type < INSERT_EQ || type > INSERT_LIMITER) continue;
    Insert &insert = bus.inserts[slot];
    if (insert.type != type) {
      reset(insert);
      insert.type = type;
    }
    insert.leaving = false;
    kept[slot] = true;
    order[count++] = slot;
    set_insert(insert, v, values, live);
    double target = on ? 1 : 0;
    if (insert.wet.target != target) {
      // One that comes on from off starts from nothing (the limiter from what it was fed)
      if (on && insert.wet.value == 0 && insert.wet.left == 0) {
        insert.clear();
        if (type == INSERT_LIMITER) {
          if (live) master_limiter.warm();
          else master_limiter.clear();
        }
      }
      ramp_to(insert.wet, target, live ? xfade_frames : 0);
    }
  }

  // The effects that left: faded out where they were while the bus sounds, else gone at once
  int32_t chain[2 * MAX_BUS_INSERTS];
  int32_t length = 0;
  for (int32_t k = 0; k < count; k++) chain[length++] = order[k];
  for (int32_t k = 0; k < bus.chain_count; k++) {
    int32_t slot = bus.chain[k];
    if (kept[slot]) continue;
    Insert &insert = bus.inserts[slot];
    if (live && (insert.wet.value != 0 || insert.wet.left > 0)) {
      insert.leaving = true;
      ramp_to(insert.wet, 0, xfade_frames);
      int32_t place = k < length ? k : length;
      for (int32_t j = length; j > place; j--) chain[j] = chain[j - 1];
      chain[place] = slot;
      length++;
    } else {
      reset(insert);
    }
  }
  // The effects it had and keeps, in another order: while it sounds, it dips first
  int32_t before[2 * MAX_BUS_INSERTS], after[2 * MAX_BUS_INSERTS];
  int32_t kept_before = 0, kept_after = 0;
  for (int32_t k = 0; k < bus.chain_count; k++)
    if (kept[bus.chain[k]]) before[kept_before++] = bus.chain[k];
  for (int32_t k = 0; k < count; k++) {
    bool had = false;
    for (int32_t j = 0; j < bus.chain_count; j++)
      if (bus.chain[j] == order[k]) had = true;
    if (had) after[kept_after++] = order[k];
  }
  bool moved = false;
  for (int32_t k = 0; k < kept_after; k++)
    if (before[k] != after[k]) moved = true;
  if (moved && live) {
    for (int32_t k = 0; k < length; k++) bus.next_chain[k] = chain[k];
    bus.next_count = length;
    bus.reordering = true;
    ramp_to(bus.dip, 1, ramp_frames);
    return;
  }
  for (int32_t k = 0; k < length; k++) bus.chain[k] = chain[k];
  bus.chain_count = length;
  // An order that waited goes, and the bus comes back
  if (bus.reordering) {
    bus.reordering = false;
    ramp_to(bus.dip, 0, live ? ramp_frames : 0);
  }
}

// After a block: what has faded out goes (effects, sends, buses removed); each bus's levels are
// published, as the largest since the page last read them
void finish_buses() {
  for (int32_t index = 0; index < MAX_BUSES; index++) {
    Bus &bus = buses[index];
    if (!bus.used) continue;
    int32_t length = 0;
    for (int32_t k = 0; k < bus.chain_count; k++) {
      Insert &insert = bus.inserts[bus.chain[k]];
      if (insert.leaving && insert.wet.value == 0 && insert.wet.left == 0) {
        reset(insert);
        continue;
      }
      bus.chain[length++] = bus.chain[k];
    }
    bus.chain_count = length;
    // An order waiting for its dip keeps only the effects still there
    int32_t waiting = 0;
    for (int32_t k = 0; k < bus.next_count; k++)
      if (bus.inserts[bus.next_chain[k]].type != INSERT_NONE)
        bus.next_chain[waiting++] = bus.next_chain[k];
    bus.next_count = waiting;

    double rms = bus.level_frames ? dmath::sqrt(bus.squares / (2.0 * bus.level_frames)) : 0;
    const double values[3] = {bus.peak_left, bus.peak_right, rms};
    int32_t *slots[3] = {&published_levels.peak_left[index], &published_levels.peak_right[index],
                         &published_levels.rms[index]};
    for (int k = 0; k < 3; k++) {
      int32_t bits = __builtin_bit_cast(int32_t, static_cast<float>(values[k]));
      int32_t old = __atomic_load_n(slots[k], __ATOMIC_RELAXED);
      while (bits > old &&
             !__atomic_compare_exchange_n(slots[k], &old, bits, true, __ATOMIC_RELEASE,
                                          __ATOMIC_RELAXED)) {
      }
    }
    bus.peak_left = bus.peak_right = bus.squares = 0;
    bus.level_frames = 0;

    if (bus.removing && bus.unheard.value == 1 && bus.unheard.left == 0) {
      reset(bus);
      bus_order_dirty = true;
      if (index == tap_bus) tap_bus = -1;
    }
  }
}

void sort_voices() {
  sorted_count = 0;
  for (int i = 0; i < MAX_VOICES; i++)
    if (voices[i].used) sorted[sorted_count++] = &voices[i];
  for (int i = 1; i < sorted_count; i++) {
    Voice *moving = sorted[i];
    int j = i - 1;
    while (j >= 0 && sorted[j]->order > moving->order) {
      sorted[j + 1] = sorted[j];
      j--;
    }
    sorted[j + 1] = moving;
  }
  order_dirty = false;
}

// The voices that sound in a play's first second, from `from`
bool needed_at(const Voice &voice, int64_t from) {
  return voice.used && !voice.muted && voice.start < from + static_cast<int64_t>(rate) &&
         voice.start + voice.length > from;
}

// The voice's audio for a play from `from` is there: in memory, or primed in its ring
bool there(const Voice &voice, int64_t from) {
  if (!voice.ready) return voice.missing;
  if (!voice.source_ref) return true;
  Piece need[2];
  Place place = place_of(voice);
  if (!pieces_of(place, from, loop_from(from), need)) return true;
  return primed(voice, place.source_ref, need[0]);
}

void begin_wait(int64_t from, int64_t wait) {
  transport = WAITING;
  play_from = from;
  position = from;
  wait_left = wait;
}

// At a block's start: a waiting play starts once the audio of its first second is there, or
// when its time is up, with what is missing silent
void try_start() {
  if (transport != WAITING) return;
  bool all = true;
  for (int i = 0; i < MAX_VOICES; i++)
    if (needed_at(voices[i], play_from) && !there(voices[i], play_from)) all = false;
  if (!all && wait_left > 0) {
    wait_left -= BLOCK;
    return;
  }

  silenced_count = 0;
  for (int i = 0; i < MAX_VOICES; i++) {
    Voice &voice = voices[i];
    if (!voice.used) continue;
    restart(voice);
    voice.silenced = needed_at(voice, play_from) && !there(voice, play_from);
    if (voice.silenced) silenced_count++;
  }
  rest_buses();
  transport = PLAYING;
  // Loudness since the play's start
  master_meter.reset();
  voice_meter.reset();
  position = play_from;
  cursor = play_from;
  declick_left = play_from > 0 ? declick_frames : 0;
  start_count++;
  // A pass that starts inside the loop's last frames starts as low as they are
  loop_armed = loop_from(play_from);
  loop_level = declick_frames;
  if (loop_armed && loop_end - play_from < loop_level)
    loop_level = static_cast<int32_t>(loop_end - play_from);
}

// An audition waits for its audio as a play does, then starts
// An auditioned voice's audio from where the audition is: in memory, or primed in its ring
bool audition_there(const Voice &voice) {
  if (!voice.ready || !voice.source_ref) return true;
  Place place = place_of(voice);
  Piece need{place.offset + audition_position, place.offset + place.length};
  return need.a >= need.b || primed(voice, place.source_ref, need);
}

void try_audition() {
  if (audition_state != PRIMING) return;
  bool is_there = audition_there(audition) &&
                  (audition_twin_source < 0 || audition_there(audition_twin));
  if (!is_there && audition_wait > 0) {
    audition_wait -= BLOCK;
    return;
  }
  audition_state = AUDITIONING;
  voice_meter.reset();
}

// A voice of the timeline copied to be auditioned from the start of its play
void start_audition(Voice &heard, int32_t index) {
  release_ring(heard.ring_ref);
  release_ring(heard.next_ref);
  heard = voices[index];
  // Its own rings: a window that fits is shared with the voice's, by its request
  heard.ring_ref = heard.next_ref = 0;
  heard.deferring = heard.has_place = heard.has_source = false;
  heard.muted = false;
  restart(heard);
  design(heard, heard.eq[heard.active]);
}

// --- Records ---

// Set while a deferred change applies: it is not deferred again
bool settling = false;

// A change that would jump under a heard voice: kept until its presence has faded out
void defer(Voice &voice, const Record &record) {
  if (record.type == VOICE_PLACE) {
    voice.deferred_place = record;
    voice.has_place = true;
  } else {
    voice.deferred_source = record;
    voice.has_source = true;
  }
  if (!voice.deferring) {
    voice.deferring = true;
    ramp_to(voice.presence, 0, declick_frames);
  }
}

void apply_voice(Voice &voice, const Record &record, bool is_audition) {
  const double *v = record.v;
  switch (record.type) {
    case VOICE_SOURCE: {
      const float *data = reinterpret_cast<const float *>(static_cast<uintptr_t>(v[0]));
      int32_t source_ref = static_cast<int32_t>(v[3]);
      if (source_ref < 0 || source_ref > MAX_SOURCES) source_ref = 0;
      bool ready = v[5] != 0;
      // Another audio under a voice that is heard: after its fade-out
      bool jump = sounding(voice, is_audition) && audible(voice) &&
                  (ready != voice.ready || source_ref != voice.source_ref || data != voice.data);
      if (!settling && (voice.deferring || jump)) {
        defer(voice, record);
        break;
      }
      if (source_ref != voice.source_ref) {
        release_ring(voice.ring_ref);
        release_ring(voice.next_ref);
      }
      voice.data = data;
      voice.source_ref = source_ref;
      voice.channels = clamp_channels(source_ref ? sources[source_ref - 1].channels
                                                 : static_cast<int32_t>(v[1]));
      voice.frames = static_cast<int64_t>(v[2]);
      voice.ready = ready;
      voice.missing = !ready && v[4] != 0;
      // Audio arriving during a play fades in where the play is
      ramp_to(voice.presence, ready && !voice.muted ? 1 : 0,
              sounding(voice, is_audition) ? declick_frames : 0);
      place_pan(voice, voice.pan.value);
      break;
    }
    case VOICE_PLACE: {
      int64_t start = to_frames(v[0]);
      int64_t offset = static_cast<int64_t>(v[1]);
      bool moved = start != voice.start || offset != voice.offset;
      // Another place under a voice that is heard: after its fade-out
      if (!settling &&
          (voice.deferring || (voice.used && moved && sounding(voice, false) && audible(voice)))) {
        defer(voice, record);
        break;
      }
      bool was_muted = voice.muted;
      bool is_new = !voice.used;
      if (is_new) order_dirty = true;
      voice.used = true;
      voice.start = start;
      voice.offset = offset;
      voice.length = static_cast<int64_t>(v[2]);
      voice.duration = v[3];
      voice.muted = v[4] != 0;
      if (voice.order != static_cast<uint32_t>(v[5])) order_dirty = true;
      voice.order = static_cast<uint32_t>(v[5]);
      voice.fades_dirty = true;
      bool on = !voice.muted && voice.ready;
      if ((is_new || moved) && (transport == PLAYING || transport == STOPPING)) {
        // Placed while the timeline plays: it starts afresh, from silence when under the playhead
        voice.run = NOT_YET;
        voice.level = -1;
        clear(voice.eq[0]);
        clear(voice.eq[1]);
        clear_dynamics(voice);
        if (sounding(voice, false)) {
          ramp_to(voice.presence, 0, 0);
          ramp_to(voice.presence, on ? 1 : 0, declick_frames);
        }
      } else if (voice.muted != was_muted) {
        ramp_to(voice.presence, on ? 1 : 0, sounding(voice, is_audition) ? declick_frames : 0);
      }
      break;
    }
    case VOICE_MIX: {
      // Ramped where it is heard; a voice not heard yet takes its values at once
      int32_t frames = sounding(voice, is_audition) && audible(voice) ? ramp_frames : 0;
      ramp_to(voice.gain, v[0], frames);
      ramp_to(voice.pan, v[1], frames);
      if (!frames) place_pan(voice, voice.pan.value);
      break;
    }
    case VOICE_FADES:
      voice.fade_in_given = v[0];
      voice.in_curve_given = static_cast<int32_t>(v[1]);
      voice.fade_out_given = v[2];
      voice.out_curve_given = static_cast<int32_t>(v[3]);
      voice.fades_dirty = true;
      break;
    case VOICE_EQ:
      voice.band_count = 0;
      voice.eq_dirty = true;
      break;
    case VOICE_BAND:
      if (voice.band_count < MAX_BANDS) {
        voice.bands[voice.band_count++] = {v[0], v[1], v[2], v[3], v[4], v[5]};
      }
      voice.eq_dirty = true;
      break;
    case VOICE_LISTEN:
      voice.listening = v[0] != 0;
      voice.listen_frequency = v[1];
      voice.listen_q = v[2];
      voice.eq_dirty = true;
      break;
    case VOICE_GATE: {
      bool on = v[0] != 0;
      if (on) {
        set_base(voice, GATE_PARAMS, 5, v + 1);
        voice.gate.set(v[1], v[2], v[3], v[4], v[5], rate);
      }
      switch_slot(voice, voice.gate, voice.gate_wet, on, is_audition);
      break;
    }
    case VOICE_COMPRESSOR: {
      int32_t was = voice.compressor_place;
      if (v[0] == 0) {
        switch_slot(voice, voice.compressor[was], voice.compressor_wet[was], false, is_audition);
        break;
      }
      int32_t place = v[0] == 2 ? 1 : 0;
      set_base(voice, COMPRESSOR_PARAMS, 5, v + 1);
      voice.compressor[0].set(v[1], v[2], v[3], v[4], v[5], rate);
      voice.compressor[1].set(v[1], v[2], v[3], v[4], v[5], rate);
      if (place != was && voice.compressor_wet[was].target == 1) {
        // It moves in the chain: it goes on from where it was, while its old place fades out
        voice.compressor[place].take_state(voice.compressor[was]);
        int32_t frames = sounding(voice, is_audition) && audible(voice) ? xfade_frames : 0;
        ramp_to(voice.compressor_wet[place], 1, frames);
        ramp_to(voice.compressor_wet[was], 0, frames);
      } else {
        switch_slot(voice, voice.compressor[place], voice.compressor_wet[place], true,
                    is_audition);
      }
      voice.compressor_place = place;
      break;
    }
    case VOICE_MAKEUP: {
      // Ramped like the gain where it is heard
      int32_t frames = sounding(voice, is_audition) && audible(voice) ? ramp_frames : 0;
      voice.compressor[0].set_makeup(v[0], frames);
      voice.compressor[1].set_makeup(v[0], frames);
      break;
    }
    case VOICE_DEESSER:
      voice.deesser_asked = v[0] != 0;
      if (voice.deesser_asked) {
        set_base(voice, DEESSER_PARAMS, 2, v + 1);
        voice.deesser.set(v[1], v[2], rate);
      }
      switch_deesser(voice, is_audition);
      break;
    case VOICE_LEVEL: {
      int32_t frames = sounding(voice, is_audition) && audible(voice) ? compare_frames : 0;
      ramp_to(voice.unheard, v[0] != 0 ? 0 : 1, frames);
      ramp_to(voice.trim, v[1], frames);
      break;
    }
    case VOICE_LANES: {
      const double *data = reinterpret_cast<const double *>(static_cast<uintptr_t>(v[0]));
      int64_t frame = is_audition ? audition_position : cursor - voice.start;
      swap_lanes(voice, data, static_cast<int32_t>(v[1]), is_audition,
                 sounding(voice, is_audition) && audible(voice), frame < 0 ? 0 : frame);
      break;
    }
    case VOICE_ROUTE: {
      int32_t output = static_cast<int32_t>(v[0]);
      if (output < 0 || output >= MAX_BUSES) output = 0;
      if (output == voice.output) break;
      // Heard: from where it went to where it goes, over a crossfade
      if (sounding(voice, is_audition) && audible(voice)) {
        voice.previous = voice.output;
        voice.away.value = 1;
        ramp_to(voice.away, 0, xfade_frames);
      } else {
        ramp_to(voice.away, 0, 0);
      }
      voice.output = output;
      break;
    }
    case VOICE_SEND: {
      int32_t slot = static_cast<int32_t>(v[0]);
      if (slot < 0 || slot >= MAX_SENDS) break;
      set_send(voice.sends[slot], static_cast<int32_t>(v[1]) - 1, v[2], false,
               sounding(voice, is_audition) && audible(voice));
      break;
    }
    default:
      break;
  }
}

// A bus's record (abi.h, BUS_PLACE to BUS_REMOVE). A bus that sounds ramps or crossfades what
// changes; one that is quiet takes it at once.
void apply_bus(int32_t index, const Record &record) {
  const double *v = record.v;
  Bus &bus = buses[index];
  bool master = index == 0;
  bool live = bus.used && !bus.quiet;
  switch (record.type) {
    case BUS_PLACE: {
      int32_t output = master ? -1 : static_cast<int32_t>(v[0]) - 1;
      if (!master && (output < 0 || output >= MAX_BUSES || output == index)) output = 0;
      int32_t rank = static_cast<int32_t>(v[1]);
      bool heard = v[2] != 0;
      if (!bus.used) {
        reset(bus);
        bus.used = true;
        bus.quiet = true;
        bus.output = bus.previous = output;
        ramp_to(bus.gain, 1, 0);
        place_balance(bus, 0);
        ramp_to(bus.unheard, heard ? 0 : 1, 0);
        bus_order_dirty = true;
      } else {
        if (output != bus.output) {
          if (live) {
            bus.previous = bus.output;
            bus.away.value = 1;
            ramp_to(bus.away, 0, xfade_frames);
          } else {
            ramp_to(bus.away, 0, 0);
          }
          bus.output = output;
        }
        bus.removing = false;
        ramp_to(bus.unheard, heard ? 0 : 1, live ? xfade_frames : 0);
      }
      if (bus.rank != rank || master) bus_order_dirty = true;
      bus.rank = rank;
      break;
    }
    case BUS_MIX:
      if (!bus.used) break;
      ramp_to(bus.gain, v[0], live ? ramp_frames : 0);
      ramp_to(bus.pan, v[1], live ? ramp_frames : 0);
      if (!live) place_balance(bus, bus.pan.value);
      ramp_to(bus.muted, v[2] != 0 ? 1 : 0, live ? xfade_frames : 0);
      break;
    case BUS_CHAIN:
      if (!bus.used) break;
      apply_chain(bus, reinterpret_cast<const double *>(static_cast<uintptr_t>(v[0])),
                  static_cast<int32_t>(v[1]));
      break;
    case BUS_SEND: {
      int32_t slot = static_cast<int32_t>(v[0]);
      if (!bus.used || slot < 0 || slot >= MAX_SENDS) break;
      int32_t to = static_cast<int32_t>(v[1]) - 1;
      set_send(bus.sends[slot], to == index ? -1 : to, v[2], v[3] != 0, live);
      break;
    }
    case BUS_REMOVE:
      if (!bus.used || master) break;
      if (live) {
        bus.removing = true;
        ramp_to(bus.unheard, 1, xfade_frames);
      } else {
        reset(bus);
        bus_order_dirty = true;
        if (index == tap_bus) tap_bus = -1;
      }
      break;
    default:
      break;
  }
}

// Its fade-out done, a voice's deferred change applies: it starts afresh there, and fades in
void settle(Voice &voice, bool is_audition) {
  voice.deferring = false;
  settling = true;
  if (voice.has_source) {
    voice.has_source = false;
    apply_voice(voice, voice.deferred_source, is_audition);
  }
  if (voice.has_place) {
    voice.has_place = false;
    apply_voice(voice, voice.deferred_place, is_audition);
  }
  settling = false;
  place_fades(voice);
  voice.fades_dirty = false;
  voice.run = NOT_YET;
  voice.level = -1;
  voice.xfade_left = 0;
  clear(voice.eq[0]);
  clear(voice.eq[1]);
  clear_dynamics(voice);
  for (Ramp &ramp : voice.swap) ramp_to(ramp, 0, 0);
  ramp_to(voice.presence, voice.ready && !voice.muted ? 1 : 0, declick_frames);
}

// The loop wraps in this pass when the playhead is before its end, far enough for its fade
void arm_loop() {
  bool moving = transport == PLAYING || transport == STOPPING;
  loop_armed = loop_from(cursor) && (!moving || loop_end - cursor >= loop_level);
}

void apply_record(const Record &record);

void apply_group_records(const Record *records, uint32_t count) {
  for (uint32_t i = 0; i < count; i++) apply_record(records[i]);
}

void apply_record(const Record &record) {
  int32_t index = record.index;
  switch (record.type) {
    case PLAN: {
      const Record *staged =
          reinterpret_cast<const Record *>(static_cast<uintptr_t>(record.v[0]));
      uint32_t count = static_cast<uint32_t>(record.v[1]);
      for (uint32_t i = 0; i < count; i++)
        if (staged[i].type != PLAN && staged[i].type != COMMIT) apply_record(staged[i]);
      break;
    }
    case EDGE:
      edge = record.v[0];
      for (int i = 0; i < MAX_VOICES; i++) voices[i].fades_dirty = true;
      break;
    case SOURCE:
      if (index < 0 || index >= MAX_SOURCES) break;
      sources[index] = {static_cast<int32_t>(record.v[0]), static_cast<int64_t>(record.v[1])};
      break;
    case POOL: {
      uint32_t address = static_cast<uint32_t>(record.v[0]);
      int32_t added = static_cast<int32_t>(record.v[1]);
      int32_t samples = static_cast<int32_t>(record.v[2]);
      int32_t count = shared_rings.count;
      if (count == 0) ring_samples = samples;
      if (samples != ring_samples || samples <= 0) break;
      for (int32_t k = 0; k < added && count < MAX_RINGS; k++, count++) {
        pool[count] = PoolRing{};
        pool[count].data = reinterpret_cast<const float *>(
            static_cast<uintptr_t>(address + static_cast<uint32_t>(k) * samples * 4));
        shared_rings.ring[count].data = address + static_cast<uint32_t>(k) * samples * 4;
        shared_rings.ring[count].source = -1;
        free_rings[free_count++] = count;
      }
      __atomic_store_n(&shared_rings.samples, ring_samples, __ATOMIC_SEQ_CST);
      __atomic_store_n(&shared_rings.count, count, __ATOMIC_SEQ_CST);
      break;
    }
    case PARAMS:
      priming_frames = static_cast<int64_t>(record.v[0]);
      horizon_frames = static_cast<int64_t>(record.v[1]);
      margin_frames = static_cast<int64_t>(record.v[2]);
      break;
    case LOOP:
      loop_on = record.v[0] != 0;
      loop_start = record.frame;
      loop_end = static_cast<int64_t>(record.v[1]);
      arm_loop();
      break;
    case VOICE_SOURCE:
    case VOICE_PLACE:
    case VOICE_MIX:
    case VOICE_FADES:
    case VOICE_EQ:
    case VOICE_BAND:
    case VOICE_LISTEN:
    case VOICE_GATE:
    case VOICE_COMPRESSOR:
    case VOICE_MAKEUP:
    case VOICE_DEESSER:
    case VOICE_LEVEL:
    case VOICE_LANES:
    case VOICE_ROUTE:
    case VOICE_SEND:
      if (index < 0 || index >= MAX_VOICES) break;
      apply_voice(voices[index], record, false);
      // The audition hears the voice's sound as it changes, not its place or its mute
      if (record.type != VOICE_PLACE && record.type != VOICE_FADES) {
        if (index == audition_source) apply_voice(audition, record, true);
        if (index == audition_twin_source) apply_voice(audition_twin, record, true);
      }
      break;
    case VOICE_REMOVE:
      if (index < 0 || index >= MAX_VOICES) break;
      release_ring(voices[index].ring_ref);
      release_ring(voices[index].next_ref);
      voices[index] = Voice{};
      order_dirty = true;
      if (index == audition_source) {
        audition_state = IDLE;
        audition_source = -1;
        audition_twin_source = -1;
      }
      if (index == audition_twin_source) audition_twin_source = -1;
      if (index == tap_voice) tap_voice = -1;
      break;
    case TAP: {
      // A voice, or a bus (v0 1)
      bool bus = record.v[0] == 1;
      if (bus ? index != tap_bus : index != tap_voice) voice_meter.reset();
      tap_voice = bus ? -1 : index;
      tap_bus = bus && index >= 0 && index < MAX_BUSES ? index : -1;
      __atomic_store_n(&tap_rings.voice, tap_voice, __ATOMIC_RELEASE);
      break;
    }
    case BUS_PLACE:
    case BUS_MIX:
    case BUS_CHAIN:
    case BUS_SEND:
    case BUS_REMOVE:
      if (index < 0 || index >= MAX_BUSES) break;
      apply_bus(index, record);
      break;
    case METER:
      if (index != 1) master_meter.reset();
      if (index != 0) voice_meter.reset();
      break;
    case METER_END:
      meter_end = static_cast<int64_t>(record.v[0]);
      break;
    case PLAY: {
      int64_t wait = static_cast<int64_t>(record.v[0]);
      if (transport == STOPPED || transport == WAITING) {
        begin_wait(record.frame, wait);
        play_id = static_cast<int32_t>(record.v[1]);
      } else {
        // Playing or stopping: the new play starts once the old one has faded out
        play_pending = true;
        pending_from = record.frame;
        pending_wait = wait;
        pending_id = static_cast<int32_t>(record.v[1]);
        if (transport == PLAYING) {
          transport = STOPPING;
          stop_level = declick_left > 0
                           ? static_cast<double>(declick_frames - declick_left) / declick_frames
                           : 1;
          stop_left = declick_frames;
          declick_left = 0;
          stop_at = record.frame;
        }
      }
      break;
    }
    case PAUSE:
      play_pending = false;
      if (transport == PLAYING) {
        transport = STOPPING;
        // From the level a start's fade-in has reached
        stop_level = declick_left > 0
                         ? static_cast<double>(declick_frames - declick_left) / declick_frames
                         : 1;
        stop_left = declick_frames;
        declick_left = 0;
        stop_at = record.frame;
      } else if (transport == STOPPING) {
        stop_at = record.frame;
      } else {
        transport = STOPPED;
        position = record.frame;
      }
      break;
    case AUDITION_PLAY: {
      if (index < 0 || index >= MAX_VOICES || !voices[index].used) break;
      start_audition(audition, index);
      audition_source = index;
      int32_t twin = static_cast<int32_t>(record.v[1]) - 1;
      audition_twin_source = -1;
      if (twin >= 0 && twin < MAX_VOICES && twin != index && voices[twin].used) {
        start_audition(audition_twin, twin);
        audition_twin_source = twin;
      }
      audition_position = record.frame;
      audition_wait = static_cast<int64_t>(record.v[0]);
      audition_state = PRIMING;
      break;
    }
    case AUDITION_STOP:
      audition_state = IDLE;
      audition_source = -1;
      audition_twin_source = -1;
      break;
    default:
      break;
  }
}

// After a group: fades and EQs of the voices it changed, the voices' order
void finish_group() {
  for (int i = 0; i < MAX_VOICES; i++) {
    Voice &voice = voices[i];
    if (!voice.used) continue;
    if (voice.fades_dirty) {
      place_fades(voice);
      voice.fades_dirty = false;
    }
    if (voice.eq_dirty) {
      redesign(voice, false);
      voice.eq_dirty = false;
    }
  }
  if (audition_state == AUDITIONING) {
    Voice *both[2] = {&audition, &audition_twin};
    for (Voice *heard : both) {
      if (heard == &audition_twin && audition_twin_source < 0) continue;
      if (heard->fades_dirty) heard->fades_dirty = false;
      if (heard->eq_dirty) {
        redesign(*heard, true);
        heard->eq_dirty = false;
      }
    }
  }
  if (order_dirty) sort_voices();
  // The buses' EQs that changed: crossfaded from the old ones while the bus sounds
  for (Bus &bus : buses) {
    if (!bus.used) continue;
    for (Insert &insert : bus.inserts) {
      if (!insert.eq_dirty) continue;
      insert.eq_dirty = false;
      if (!bus.quiet) {
        int32_t next = 1 - insert.active;
        design_bands(insert.bands, insert.band_count, insert.eq[next]);
        clear(insert.eq[next]);
        insert.active = next;
        insert.xfade_left = xfade_frames;
      } else {
        design_bands(insert.bands, insert.band_count, insert.eq[insert.active]);
        clear(insert.eq[insert.active]);
        insert.xfade_left = 0;
      }
    }
  }
  if (bus_order_dirty) sort_buses();
}

// After every block: deferred changes whose fade-out is done apply, and each voice gets the
// rings for what it will play within the horizon, from where the playhead is or stands
void plan_rings() {
  rings_wanted = 0;
  bool moving = transport == PLAYING || transport == STOPPING;
  bool wraps = moving ? loop_armed : loop_from(position);
  Piece need[2];
  for (int i = 0; i < MAX_VOICES; i++) {
    Voice &voice = voices[i];
    if (!voice.used) continue;
    if (voice.deferring && (!moving || !audible(voice))) settle(voice, false);
    Place place = place_of(voice);
    if (!place.source_ref && !voice.ring_ref && !voice.next_ref) continue;
    int count = place.source_ref && place.on ? pieces_of(place, position, wraps, need) : 0;
    assign(voice, place, need, count, voice.deferring, true);
  }

  bool auditioning = audition_state == AUDITIONING || audition_state == PRIMING;
  Voice *both[2] = {&audition, &audition_twin};
  for (Voice *heard : both) {
    if (!auditioning || (heard == &audition_twin && audition_twin_source < 0)) {
      release_ring(heard->ring_ref);
      release_ring(heard->next_ref);
      continue;
    }
    if (heard->deferring && !audible(*heard)) settle(*heard, true);
    Place place = place_of(*heard);
    int count = 0;
    if (place.source_ref && place.on && audition_position < place.length) {
      need[count++] = {place.offset + audition_position, place.offset + place.length};
    }
    if (place.source_ref || heard->ring_ref || heard->next_ref)
      assign(*heard, place, need, count, heard->deferring, false);
  }

  if (wake_reader) {
    wake_reader = false;
    __atomic_add_fetch(&shared_rings.wake, 1, __ATOMIC_SEQ_CST);
#if defined(__wasm__)
    __builtin_wasm_memory_atomic_notify(&shared_rings.wake, 1);
#endif
  }
}

// The next whole group in the queue: its first record and count, and its COMMIT
bool next_group(uint32_t &first, uint32_t &count, const Record *&commit) {
  uint32_t written = __atomic_load_n(&command_queue.written, __ATOMIC_ACQUIRE);
  uint32_t read = command_queue.read;
  for (uint32_t at = read; at != written; at++) {
    const Record &record = command_queue.records[at % QUEUE_RECORDS];
    if (record.type == COMMIT) {
      first = read;
      count = at - read;
      commit = &record;
      return true;
    }
  }
  return false;
}

void apply_queued(uint32_t first, uint32_t count, const Record &commit) {
  for (uint32_t i = 0; i < count; i++)
    apply_record(command_queue.records[(first + i) % QUEUE_RECORDS]);
  finish_group();
  __atomic_store_n(&published.applied, static_cast<int32_t>(commit.v[0]), __ATOMIC_RELEASE);
  __atomic_store_n(&command_queue.read, first + count + 1, __ATOMIC_RELEASE);
}

// --- Rendering ---

// Block indices [a, b) at timeline frame `block_start` (block index 0)
void render(int64_t block_start, int a, int b) {
  bool timeline = transport == PLAYING || transport == STOPPING;
  if (timeline) {
    for (int i = 0; i < sorted_count; i++) {
      Voice &voice = *sorted[i];
      int32_t index = static_cast<int32_t>(&voice - voices);
      bool auditioned = audition_source == index || audition_twin_source == index;
      render_voice(voice, block_start - voice.start, a, b, true,
                   index == tap_voice && !auditioned, nullptr, nullptr);
    }
  }

  // The transport: a start inside the timeline fades in, a stop fades out, and a loop's wrap
  // fades out before its end and in after its start
  for (int i = a; i < b; i++) {
    double gain = 0;
    if (transport == PLAYING) {
      gain = 1;
      if (declick_left > 0) {
        gain = static_cast<double>(declick_frames - declick_left) / declick_frames;
        declick_left--;
      }
    } else if (transport == STOPPING) {
      gain = stop_level * static_cast<double>(stop_left) / declick_frames;
      if (--stop_left == 0) transport = STOPPED;
    }
    if (timeline && (loop_armed || loop_level != declick_frames)) {
      int64_t target = declick_frames;
      if (loop_armed && loop_end - (block_start + i) < target) target = loop_end - (block_start + i);
      if (loop_level < declick_frames) loop_level++;
      if (loop_level > target) loop_level = static_cast<int32_t>(target);
      if (loop_level != declick_frames)
        gain = gain * (static_cast<double>(loop_level) / declick_frames);
    }
    transport_gain[i] = gain;
  }

  // The buses in their order, Master last: its input through the transport's gain, so that the
  // declick reaches the speakers with the audio it fades, through its limiter's delay too
  for (int k = 0; k < bus_count; k++)
    render_bus(static_cast<int32_t>(bus_order[k] - buses), a, b);

  if (audition_state == AUDITIONING) {
    render_voice(audition, audition_position, a, b, false, tap_voice == audition_source,
                 master_l, master_r);
    if (audition_twin_source >= 0) {
      render_voice(audition_twin, audition_position, a, b, false,
                   tap_voice == audition_twin_source, master_l, master_r);
    }
  }
}

// The loop's wrap, at block index `at`: the playhead is at its start, voices play from there.
// The master is silent at this frame, so what is cut here makes no click.
void wrap(int64_t &block_start, int at) {
  block_start = loop_start - at;
  cursor = loop_start;
  loop_level = 0;
  loop_armed = loop_from(loop_start);
  for (int i = 0; i < MAX_VOICES; i++) {
    Voice &voice = voices[i];
    if (!voice.used) continue;
    int64_t rel = loop_start - voice.start;
    if (rel >= 0 && rel < voice.length) {
      // It plays on from another frame of its audio: its dynamics from rest
      if (voice.run == OVER) voice.run = NOT_YET;
      rest_dynamics(voice);
      continue;
    }
    // Not under the playhead any more: its tail ends here
    clear(voice.eq[0]);
    clear(voice.eq[1]);
    clear_dynamics(voice);
    voice.xfade_left = 0;
    voice.level = -1;
    voice.run = rel < 0 ? NOT_YET : OVER;
  }
}

// Block indices [a, b), through a loop's wrap when one falls in them
void render_span(int64_t &block_start, int a, int b, BlockInfo &info) {
  while (a < b) {
    int stop = b;
    bool wraps = false;
    if (loop_armed && (transport == PLAYING || transport == STOPPING)) {
      int64_t to_wrap = loop_end - (block_start + a);
      if (to_wrap <= 0) {
        loop_armed = false;
      } else if (to_wrap <= b - a) {
        stop = a + static_cast<int>(to_wrap);
        wraps = true;
      }
    }
    render(block_start, a, stop);
    if (wraps && (transport == PLAYING || transport == STOPPING)) {
      wrap(block_start, stop);
      info.split = stop;
      info.after = loop_start;
    }
    a = stop;
  }
}

}  // namespace

double fade_gain(int32_t curve, double t) {
  double p = t < 0 ? 0 : (t > 1 ? 1 : t);
  if (curve == LINEAR) return p;
  if (curve == S_CURVE) return 0.5 - 0.5 * dmath::cos(dmath::PI * p);
  return dmath::sin(p * dmath::PI / 2);
}

void init(double sample_rate) {
  rate = sample_rate;
  init_loudness();
  master_meter.reset();
  voice_meter.reset();
  published_meters = Meters{};
  meter_end = -1;
  published_reductions = Reductions{};
  for (double &reduced : tapped_reduction) reduced = 0;
  // Master alone, as nothing: no effect, at 0 dB, to the speakers
  for (Bus &bus : buses) reset(bus);
  Bus &master = buses[0];
  master.used = true;
  master.quiet = true;
  master.output = master.previous = -1;
  ramp_to(master.gain, 1, 0);
  place_balance(master, 0);
  tap_bus = -1;
  master_limiter.init(sample_rate, BLOCK);
  limiter_reduction = 0;
  for (BlockInfo &block : block_history) block = BlockInfo{0, INT64_MIN, 0, BLOCK, 0};
  history_count = 0;
  for (int i = 0; i < MAX_BUSES; i++)
    published_levels.peak_left[i] = published_levels.peak_right[i] = published_levels.rms[i] = 0;
  for (v2d &frame : tapped_block) frame = splat(0);
  ramp_frames = static_cast<int32_t>(to_frames(0.005));
  xfade_frames = static_cast<int32_t>(to_frames(0.010));
  declick_frames = static_cast<int32_t>(to_frames(0.004));
  compare_frames = static_cast<int32_t>(to_frames(0.020));
  switch_frames = static_cast<int32_t>(to_frames(0.030));
  for (int i = 0; i < MAX_VOICES; i++) voices[i] = Voice{};
  audition = Voice{};
  audition_twin = Voice{};
  audition_source = -1;
  audition_twin_source = -1;
  audition_state = IDLE;
  sorted_count = 0;
  edge = 0;
  transport = STOPPED;
  position = 0;
  cursor = 0;
  play_pending = false;
  tap_voice = -1;
  silenced_count = 0;
  underrun_count = 0;
  block_count = 0;
  start_count = 0;
  loop_on = loop_armed = false;
  loop_start = loop_end = 0;
  loop_level = declick_frames;
  free_count = 0;
  ring_samples = 0;
  rings_wanted = 0;
  wake_reader = false;
  priming_frames = to_frames(0.5);
  horizon_frames = to_frames(1);
  margin_frames = to_frames(0.25);
  for (int i = 0; i < MAX_SOURCES; i++) sources[i] = Source{};
  __atomic_store_n(&shared_rings.count, 0, __ATOMIC_SEQ_CST);
  command_queue.written = command_queue.read = 0;
  tap_rings.voice_written = tap_rings.master_written = 0;
  tap_rings.voice = -1;
  published = Status{};
  sort_buses();
}

void apply(const Record *records, uint32_t count) {
  cursor = position;
  apply_group_records(records, count);
  finish_group();
}

const float *process(int64_t context_frame) {
  for (int i = 0; i < BLOCK; i++) master_l[i] = master_r[i] = 0;
  int64_t block_start = position;
  bool playing_at_start = transport == PLAYING || transport == STOPPING;
  BlockInfo info{context_frame, INT64_MIN, 0, BLOCK, play_id};
  cursor = position;
  try_audition();

  // Groups due now: those for the next block, and those stamped for a frame already reached
  uint32_t first, count;
  const Record *commit;
  int a = 0;
  bool started = false;
  while (next_group(first, count, commit)) {
    int64_t stamp = commit->frame;
    bool timed = stamp >= 0 && (transport == PLAYING || transport == STOPPING);
    if (timed) {
      int64_t at = stamp - block_start;
      if (at >= BLOCK) break;
      if (!started) {
        try_start();
        started = true;
      }
      if (at > a) {
        if (info.timeline == INT64_MIN) info.timeline = block_start;
        render_span(block_start, a, static_cast<int>(at), info);
        a = static_cast<int>(at);
      }
    }
    cursor = block_start + a;
    apply_queued(first, count, *commit);
  }
  if (!started) try_start();
  if (transport == PLAYING && !playing_at_start) {
    block_start = position;
    info.play = play_id;
  }
  bool moving = playing_at_start || transport == PLAYING || transport == STOPPING;
  if (moving && info.timeline == INT64_MIN) info.timeline = block_start;
  render_span(block_start, a, BLOCK, info);

  // The timeline moves on with the block; a finished stop stands where it was asked to
  if (transport == STOPPED && moving) {
    position = stop_at;
    for (int i = 0; i < MAX_VOICES; i++)
      if (voices[i].used) restart(voices[i]);
    if (play_pending) {
      play_pending = false;
      begin_wait(pending_from, pending_wait);
      play_id = pending_id;
    }
  } else if (transport == PLAYING || transport == STOPPING) {
    position = block_start + BLOCK;
  }
  cursor = position;

  if (audition_state == AUDITIONING) {
    audition_position += BLOCK;
    // Over (both versions of a compared clip): its voice is the timeline's again (the tap,
    // record mirroring)
    if (audition.run == OVER && (audition_twin_source < 0 || audition_twin.run == OVER)) {
      audition_state = ENDED;
      audition_source = -1;
      audition_twin_source = -1;
    }
  }

  plan_rings();

  for (int i = 0; i < BLOCK; i++) {
    output[i] = static_cast<float>(master_l[i]);
    output[BLOCK + i] = static_cast<float>(master_r[i]);
  }
  finish_buses();

  // The master's tap, each block with where it was heard from: what plays now went into Master's
  // limiter its latency ago, a whole number of blocks
  int32_t latency = limiter_latency();
  block_history[history_count & (HISTORY - 1)] = info;
  BlockInfo heard_from = info;
  if (latency > 0) {
    heard_from = block_history[(history_count - latency / BLOCK) & (HISTORY - 1)];
    heard_from.context = info.context;
  }
  history_count++;
  uint32_t written = tap_rings.master_written;
  uint32_t slot = written & (MASTER_TAP_FRAMES - 1);
  tap_rings.block[slot / BLOCK] = heard_from;
  for (int i = 0; i < BLOCK; i++) {
    tap_rings.master_ring[(slot + i) * 2] = output[i];
    tap_rings.master_ring[(slot + i) * 2 + 1] = output[BLOCK + i];
  }
  __atomic_store_n(&tap_rings.master_written, written + BLOCK, __ATOMIC_SEQ_CST);

  // Loudness of what plays, and of the tapped voice, up to where they stop
  int64_t metered = meter_end < 0 ? BLOCK : meter_end - context_frame;
  int measured = metered < 0 ? 0 : metered > BLOCK ? BLOCK : static_cast<int>(metered);
  v2d heard_block[BLOCK];
  for (int i = 0; i < BLOCK; i++) heard_block[i] = v2d{output[i], output[BLOCK + i]};
  master_meter.add(heard_block, measured);
  master_meter.publish(published_meters.master);
  bool tapping = tap_voice >= 0 || tap_bus >= 0;
  if (tapping) {
    voice_meter.add(tapped_block, measured);
    voice_meter.publish(published_meters.voice);
  }
  for (int i = 0; i < BLOCK; i++) tapped_block[i] = splat(0);

  // What the tapped voice's or bus's dynamics reduced in this block, and Master's limiter
  {
    uint32_t written = published_reductions.written;
    float *entry = published_reductions.blocks[written & (REDUCTION_BLOCKS - 1)];
    for (int k = 0; k < 3; k++) entry[k] = static_cast<float>(tapped_reduction[k]);
    entry[3] = static_cast<float>(limiter_reduction);
    __atomic_store_n(&published_reductions.written, written + 1, __ATOMIC_RELEASE);
  }
  for (double &reduced : tapped_reduction) reduced = 0;
  limiter_reduction = 0;

  // The status, odd while it is written
  int32_t heard = 0;
  for (int i = 0; i < sorted_count; i++)
    if (sorted[i]->run == SOUNDING || sorted[i]->run == RINGING) heard++;
  int32_t sequence = published.sequence;
  __atomic_store_n(&published.sequence, sequence + 1, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.transport, transport, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.audition, audition_state, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.silenced, silenced_count, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.underruns, underrun_count, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.blocks, ++block_count, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.sounding, moving ? heard : 0, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.starts, start_count, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.rings, shared_rings.count, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.rings_free, free_count, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.rings_wanted, rings_wanted, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.audition_frame, audition_position, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.context_frame, context_frame + BLOCK, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.timeline_frame, position, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.latency, latency, __ATOMIC_SEQ_CST);
  __atomic_store_n(&published.sequence, sequence + 2, __ATOMIC_SEQ_CST);
  return output;
}

Queue *queue() { return &command_queue; }
Status *status() { return &published; }
Taps *taps() { return &tap_rings; }
Rings *rings() { return &shared_rings; }
Meters *meters() { return &published_meters; }
Reductions *reductions() { return &published_reductions; }
BusLevels *levels() { return &published_levels; }
const double *last_block(int channel) { return channel ? master_r : master_l; }

}  // namespace mixer
