#include "mixer.h"

#include "dmath.h"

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

struct Voice {
  bool used, ready, muted, silenced;
  uint32_t order;
  const float *data;
  int32_t channels;
  int64_t frames;          // memory source: frames in `data`
  uint32_t ring_mask;      // 0: memory source
  const int32_t *ring_count;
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
  Run run;
};

Voice voices[MAX_VOICES];
Voice audition;
int32_t audition_source = -1;
int64_t audition_position = 0;  // frames into the auditioned voice, at the block's start
Voice *sorted[MAX_VOICES];
int32_t sorted_count = 0;
bool order_dirty = false;

double rate = 48000;
double edge = 0;
int32_t ramp_frames = 240;    // 5 ms: gain and pan
int32_t xfade_frames = 480;   // 10 ms: from one EQ to another
int32_t declick_frames = 192; // 4 ms: transport starts and stops, presence

int32_t transport = STOPPED;
int64_t position = 0;        // timeline frame of the next frame
int64_t play_from = 0;
int64_t wait_left = 0;       // frames a start may still wait for its audio
bool play_pending = false;   // a play asked for while the transport stops
int64_t pending_from = 0, pending_wait = 0;
int64_t stop_at = 0;         // where the transport stands once stopped
int32_t declick_left = 0;    // a start inside the timeline fades in
int32_t stop_left = 0;       // a stop fades out from stop_level
double stop_level = 1;
int32_t audition_state = IDLE;
int32_t tap_voice = -1;
int32_t silenced_count = 0;
int32_t underrun_count = 0;
int32_t block_count = 0;

Queue command_queue;
Status published;
Taps tap_rings;

v2d input[BLOCK], previous[BLOCK];
double timeline_l[BLOCK], timeline_r[BLOCK], master_l[BLOCK], master_r[BLOCK];
float output[2 * BLOCK];

// A filter fed silence decays toward denormals, which WASM computes slowly and cannot flush:
// each block, a state this small becomes exactly 0 (a change far below any float32 output)
constexpr double DENORMAL_GUARD = 1e-30;

inline double min(double a, double b) { return a < b ? a : b; }
inline double max(double a, double b) { return a > b ? a : b; }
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

// The filters of the voice's bands (or the band heard alone), into a set
void design(const Voice &voice, EqSet &set) {
  set.count = 0;
  if (voice.listening) {
    set.section[set.count++] = coefficients(BANDPASS, voice.listen_frequency, 0, voice.listen_q);
    return;
  }

  for (int b = 0; b < voice.band_count; b++) {
    const Band &band = voice.bands[b];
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

void clear(EqSet &set) {
  for (int k = 0; k < MAX_SECTIONS; k++) {
    set.s1[k] = splat(0);
    set.s2[k] = splat(0);
  }
}

// The voice is heard in the play under way
inline bool sounding(const Voice &voice, bool is_audition) {
  if (is_audition) return audition_state == AUDITIONING;
  return (transport == PLAYING || transport == STOPPING) &&
         (voice.run == SOUNDING || voice.run == RINGING);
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

// A voice ready to start a play: no state from before, its values reached
void restart(Voice &voice) {
  voice.run = NOT_YET;
  clear(voice.eq[0]);
  clear(voice.eq[1]);
  voice.xfade_left = 0;
  ramp_to(voice.gain, voice.gain.target, 0);
  ramp_to(voice.pan, voice.pan.target, 0);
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

// Source frames of block indices [first, ready), with gain, fades and presence
template <int CHANNELS>
void read_frames(Voice &voice, int64_t rel, int first, int ready, bool fades) {
  const float *data = voice.data;
  uint64_t mask = voice.ring_mask;
  int64_t offset = voice.offset;
  for (int i = first; i < ready; i++) {
    int64_t frame = rel + i;
    int64_t at = mask ? static_cast<int64_t>(static_cast<uint64_t>(frame) & mask) : offset + frame;
    const float *sample = data + at * CHANNELS;
    double gain = advance(voice.gain);
    if (fades && (frame < voice.in_end || frame >= voice.out_start))
      gain = gain * fade_at(voice, frame);
    double presence = advance(voice.presence);
    if (presence != 1) gain = gain * presence;
    double left = sample[0];
    double right = CHANNELS == 2 ? static_cast<double>(sample[1]) : 0.0;
    input[i] = v2d{left * gain, right * gain};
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
void read_frames_down_mixed(Voice &voice, int64_t rel, int first, int ready, bool fades) {
  const float *data = voice.data;
  uint64_t mask = voice.ring_mask;
  int64_t offset = voice.offset;
  for (int i = first; i < ready; i++) {
    int64_t frame = rel + i;
    int64_t at = mask ? static_cast<int64_t>(static_cast<uint64_t>(frame) & mask) : offset + frame;
    double gain = advance(voice.gain);
    if (fades && (frame < voice.in_end || frame >= voice.out_start))
      gain = gain * fade_at(voice, frame);
    double presence = advance(voice.presence);
    if (presence != 1) gain = gain * presence;
    input[i] = down_mix(data + at * voice.channels, voice.channels) * splat(gain);
  }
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

// One voice over block indices [a, b); `rel` is its frame at block index 0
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

  // [first, ready) reads the source; [ready, end) is not written yet; from `end` it is over
  int64_t to_end = voice.length - rel;
  int end = to_end < b ? (to_end > first ? static_cast<int>(to_end) : first) : b;
  int ready = end;
  if (voice.ring_mask) {
    int64_t written = __atomic_load_n(voice.ring_count, __ATOMIC_ACQUIRE);
    int64_t to_ready = written - rel;
    ready = to_ready < end ? (to_ready > first ? static_cast<int>(to_ready) : first) : end;
    underrun_count += end - ready;
  }
  bool any_input = ready > first;

  if (voice.channels == 2) read_frames<2>(voice, rel, first, ready, fades);
  else if (voice.channels == 1) read_frames<1>(voice, rel, first, ready, fades);
  else read_frames_down_mixed(voice, rel, first, ready, fades);
  for (int i = ready; i < b; i++) input[i] = splat(0);

  // The EQ, crossfaded from the previous one while a change settles
  EqSet &heard = voice.eq[voice.active];
  if (voice.xfade_left > 0) {
    for (int i = first; i < b; i++) previous[i] = input[i];
    filter(voice.eq[1 - voice.active], previous, first, b);
  }
  filter(heard, input, first, b);
  if (voice.xfade_left > 0) {
    for (int i = first; i < b && voice.xfade_left > 0; i++) {
      double w = static_cast<double>(xfade_frames - voice.xfade_left) / xfade_frames;
      input[i] = previous[i] * splat(1 - w) + input[i] * splat(w);
      voice.xfade_left--;
    }
  }

  if (tapped) {
    uint32_t written = tap_rings.voice_written;
    for (int i = first; i < b; i++, written++) {
      uint32_t slot = (written & (VOICE_TAP_FRAMES - 1)) * 2;
      tap_rings.voice_ring[slot] = static_cast<float>(input[i][0]);
      tap_rings.voice_ring[slot + 1] = static_cast<float>(input[i][1]);
    }
    __atomic_store_n(&tap_rings.voice_written, written, __ATOMIC_RELEASE);
  }

  // Pan, ramped while it moves, then into the sum in the voices' fixed order
  for (int i = first; i < b; i++) {
    if (voice.pan.left > 0) place_pan(voice, advance(voice.pan));
    double l = input[i][0], r = input[i][1];
    out_l[i] += voice.ll * l + voice.rl * r;
    out_r[i] += voice.lr * l + voice.rr * r;
  }

  // Past its end the voice rings on through its filters, until they fall silent
  if (!any_input && rel + first >= voice.length) {
    double state = 0;
    for (int i = first; i < b; i++) state = max(state, peak(input[i]));
    for (int s = 0; s < 2; s++)
      for (int k = 0; k < voice.eq[s].count; k++)
        state = max(state, max(peak(voice.eq[s].s1[k]), peak(voice.eq[s].s2[k])));
    if (state < TAIL_SILENCE) {
      clear(voice.eq[0]);
      clear(voice.eq[1]);
      voice.run = OVER;
    } else {
      voice.run = RINGING;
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
    if (needed_at(voices[i], play_from) && !voices[i].ready) all = false;
  if (!all && wait_left > 0) {
    wait_left -= BLOCK;
    return;
  }

  silenced_count = 0;
  for (int i = 0; i < MAX_VOICES; i++) {
    Voice &voice = voices[i];
    if (!voice.used) continue;
    restart(voice);
    voice.silenced = needed_at(voice, play_from) && !voice.ready;
    if (voice.silenced) silenced_count++;
  }
  transport = PLAYING;
  position = play_from;
  declick_left = play_from > 0 ? declick_frames : 0;
}

// --- Records ---

void apply_voice(Voice &voice, const Record &record, bool is_audition) {
  const double *v = record.v;
  switch (record.type) {
    case VOICE_SOURCE: {
      bool was_ready = voice.ready;
      voice.data = reinterpret_cast<const float *>(static_cast<uintptr_t>(v[0]));
      voice.channels = clamp_channels(static_cast<int32_t>(v[1]));
      voice.frames = static_cast<int64_t>(v[2]);
      uint32_t ring = static_cast<uint32_t>(v[3]);
      voice.ring_mask = ring ? ring - 1 : 0;
      voice.ring_count = reinterpret_cast<const int32_t *>(static_cast<uintptr_t>(v[4]));
      voice.ready = v[5] != 0;
      if (!voice.ready) {
        ramp_to(voice.presence, 0, 0);
      } else if (!voice.muted) {
        // Audio arriving during a play fades in where the play is
        ramp_to(voice.presence, 1, sounding(voice, is_audition) && !was_ready ? declick_frames : 0);
      }
      place_pan(voice, voice.pan.value);
      break;
    }
    case VOICE_PLACE: {
      bool was_muted = voice.muted;
      if (!voice.used) order_dirty = true;
      voice.used = true;
      voice.start = to_frames(v[0]);
      voice.offset = static_cast<int64_t>(v[1]);
      voice.length = static_cast<int64_t>(v[2]);
      voice.duration = v[3];
      voice.muted = v[4] != 0;
      if (voice.order != static_cast<uint32_t>(v[5])) order_dirty = true;
      voice.order = static_cast<uint32_t>(v[5]);
      voice.fades_dirty = true;
      if (voice.muted != was_muted) {
        bool on = !voice.muted && voice.ready;
        ramp_to(voice.presence, on ? 1 : 0, sounding(voice, is_audition) ? declick_frames : 0);
      }
      break;
    }
    case VOICE_MIX: {
      int32_t frames = sounding(voice, is_audition) ? ramp_frames : 0;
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
    default:
      break;
  }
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
    case VOICE_SOURCE:
    case VOICE_PLACE:
    case VOICE_MIX:
    case VOICE_FADES:
    case VOICE_EQ:
    case VOICE_BAND:
    case VOICE_LISTEN:
      if (index < 0 || index >= MAX_VOICES) break;
      apply_voice(voices[index], record, false);
      // The audition hears the voice's sound as it changes, not its place or its mute
      if (index == audition_source && record.type != VOICE_PLACE && record.type != VOICE_FADES)
        apply_voice(audition, record, true);
      break;
    case VOICE_REMOVE:
      if (index < 0 || index >= MAX_VOICES) break;
      voices[index] = Voice{};
      order_dirty = true;
      if (index == audition_source) {
        audition_state = IDLE;
        audition_source = -1;
      }
      if (index == tap_voice) tap_voice = -1;
      break;
    case TAP:
      tap_voice = index;
      __atomic_store_n(&tap_rings.voice, index, __ATOMIC_RELEASE);
      break;
    case PLAY: {
      int64_t wait = static_cast<int64_t>(record.v[0]);
      if (transport == STOPPED || transport == WAITING) {
        begin_wait(record.frame, wait);
      } else {
        // Playing or stopping: the new play starts once the old one has faded out
        play_pending = true;
        pending_from = record.frame;
        pending_wait = wait;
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
    case AUDITION_PLAY:
      if (index < 0 || index >= MAX_VOICES || !voices[index].used) break;
      audition = voices[index];
      audition.muted = false;
      audition_source = index;
      audition_position = record.frame;
      audition_state = AUDITIONING;
      restart(audition);
      design(audition, audition.eq[audition.active]);
      break;
    case AUDITION_STOP:
      audition_state = IDLE;
      audition_source = -1;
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
    if (audition.fades_dirty) audition.fades_dirty = false;
    if (audition.eq_dirty) {
      redesign(audition, true);
      audition.eq_dirty = false;
    }
  }
  if (order_dirty) sort_voices();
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
      render_voice(voice, block_start - voice.start, a, b, true,
                   index == tap_voice && audition_source != index, timeline_l, timeline_r);
    }
  }

  // The transport: a start inside the timeline fades in, a stop fades out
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
    master_l[i] += timeline_l[i] * gain;
    master_r[i] += timeline_r[i] * gain;
  }

  if (audition_state == AUDITIONING) {
    render_voice(audition, audition_position, a, b, false, tap_voice == audition_source,
                 master_l, master_r);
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
  ramp_frames = static_cast<int32_t>(to_frames(0.005));
  xfade_frames = static_cast<int32_t>(to_frames(0.010));
  declick_frames = static_cast<int32_t>(to_frames(0.004));
  for (int i = 0; i < MAX_VOICES; i++) voices[i] = Voice{};
  audition = Voice{};
  audition_source = -1;
  audition_state = IDLE;
  sorted_count = 0;
  edge = 0;
  transport = STOPPED;
  position = 0;
  play_pending = false;
  tap_voice = -1;
  silenced_count = 0;
  underrun_count = 0;
  block_count = 0;
  command_queue.written = command_queue.read = 0;
  tap_rings.voice_written = tap_rings.master_written = 0;
  tap_rings.voice = -1;
  published = Status{};
}

void apply(const Record *records, uint32_t count) {
  apply_group_records(records, count);
  finish_group();
}

const float *process(int64_t context_frame) {
  for (int i = 0; i < BLOCK; i++) timeline_l[i] = timeline_r[i] = master_l[i] = master_r[i] = 0;
  int64_t block_start = position;
  bool playing_at_start = transport == PLAYING || transport == STOPPING;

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
        render(block_start, a, static_cast<int>(at));
        a = static_cast<int>(at);
      }
    }
    apply_queued(first, count, *commit);
  }
  if (!started) try_start();
  if (transport == PLAYING && !playing_at_start) block_start = position;
  render(block_start, a, BLOCK);

  // The timeline moves on with the block; a finished stop stands where it was asked to
  bool moving = playing_at_start || transport == PLAYING || transport == STOPPING;
  if (transport == STOPPED && moving) {
    position = stop_at;
    for (int i = 0; i < MAX_VOICES; i++)
      if (voices[i].used) restart(voices[i]);
    if (play_pending) {
      play_pending = false;
      begin_wait(pending_from, pending_wait);
    }
  } else if (transport == PLAYING || transport == STOPPING) {
    position = block_start + BLOCK;
  }

  if (audition_state == AUDITIONING) {
    audition_position += BLOCK;
    // Over: its voice is the timeline's again (the tap, record mirroring)
    if (audition.run == OVER) {
      audition_state = ENDED;
      audition_source = -1;
    }
  }

  for (int i = 0; i < BLOCK; i++) {
    output[i] = static_cast<float>(master_l[i]);
    output[BLOCK + i] = static_cast<float>(master_r[i]);
  }

  // The master's tap, each block with its context and timeline frames
  uint32_t written = tap_rings.master_written;
  uint32_t slot = written & (MASTER_TAP_FRAMES - 1);
  uint32_t ring_block = slot / BLOCK;
  tap_rings.master_context[ring_block] = context_frame;
  tap_rings.master_timeline[ring_block] = moving ? block_start : INT64_MIN;
  for (int i = 0; i < BLOCK; i++) {
    tap_rings.master_ring[(slot + i) * 2] = output[i];
    tap_rings.master_ring[(slot + i) * 2 + 1] = output[BLOCK + i];
  }
  __atomic_store_n(&tap_rings.master_written, written + BLOCK, __ATOMIC_RELEASE);

  published.transport = transport;
  published.audition = audition_state;
  published.silenced = silenced_count;
  published.underruns = underrun_count;
  published.blocks = ++block_count;
  int32_t heard = 0;
  for (int i = 0; i < sorted_count; i++)
    if (sorted[i]->run == SOUNDING || sorted[i]->run == RINGING) heard++;
  published.sounding = moving ? heard : 0;
  __atomic_store_n(&published.audition_frame, audition_position, __ATOMIC_RELEASE);
  __atomic_store_n(&published.context_frame, context_frame + BLOCK, __ATOMIC_RELEASE);
  __atomic_store_n(&published.timeline_frame, position, __ATOMIC_RELEASE);
  return output;
}

Queue *queue() { return &command_queue; }
Status *status() { return &published; }
Taps *taps() { return &tap_rings; }

}  // namespace mixer
