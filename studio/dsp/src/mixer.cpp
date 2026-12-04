#include "mixer.h"

#include "dmath.h"

namespace mixer {
namespace {

typedef double v2d __attribute__((vector_size(16)));  // left, right

struct Section {
  double b0, b1, b2, a1, a2;  // divided by a0
};

enum State : int32_t { WAITING, PLAYING, TAIL, DONE };

struct Voice {
  uint32_t order;
  State state;
  const float *data;
  int32_t channels;
  uint32_t ring_mask;      // 0: memory source
  int32_t ring_count;      // ring sources: frames written so far (by the producer)
  int64_t start;           // timeline frame of the clip's first frame
  int64_t offset;          // memory sources: first frame of the clip in `data`
  int64_t length;          // frames the clip plays
  double gain;
  double duration;         // seconds the clip lasts, for its fades
  double fade_in, fade_out;
  int32_t in_curve, out_curve;
  int64_t in_end;          // first frame past the fade-in
  int64_t out_start;       // first frame of the fade-out (past the clip: none)
  double ll, rl, lr, rr;   // pan: left = ll*L + rl*R, right = lr*L + rr*R
  int32_t sections;
  Section section[MAX_SECTIONS];
  v2d s1[MAX_SECTIONS], s2[MAX_SECTIONS];
};

Voice voices[MAX_VOICES];
Voice *order[MAX_VOICES];
int voice_count = 0;
double rate = 48000;
double edge = 0.004;
int64_t position = 0;  // timeline frame of the next block
int64_t declick_left = 0;
int64_t declick_frames = 0;
uint32_t underrun_count = 0;
int32_t published_playhead = 0;

v2d input[BLOCK];
double master_l[BLOCK], master_r[BLOCK];
float output[2 * BLOCK];

inline int64_t to_frames(double seconds, double sample_rate) {
  return static_cast<int64_t>(dmath::floor(seconds * sample_rate + 0.5));
}

inline double min(double a, double b) { return a < b ? a : b; }
inline double max(double a, double b) { return a > b ? a : b; }

// The first frame whose time (frame / rate) is at or past `seconds`
int64_t first_frame_at(double seconds) {
  if (seconds <= 0) return 0;
  int64_t frame = static_cast<int64_t>(dmath::floor(seconds * rate));
  while (frame > 0 && static_cast<double>(frame - 1) / rate >= seconds) frame--;
  while (static_cast<double>(frame) / rate < seconds) frame++;
  return frame;
}

// project/fades.js: withEdgeFades then fitFades
void place_fades(Voice &voice, const VoiceSpec &spec) {
  double fade_in = spec.fade_in, fade_out = spec.fade_out;
  int32_t in_curve = spec.fade_in_curve, out_curve = spec.fade_out_curve;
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

  // The frames where the fades start and end, by the same comparisons fade_at() makes: between
  // them the gain is the clip's alone
  voice.in_end = first_frame_at(fade_in);
  voice.out_start = fade_out > 0 ? first_frame_at(duration - fade_out) : INT64_MAX;
}

// StereoPannerNode's equal-power law, for one or two channels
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

// Audio EQ Cookbook, as lib/audio/eq.js computes it
Section coefficients(int32_t type, double frequency, double gain, double q) {
  double w0 = 2 * dmath::PI * min(frequency, rate / 2) / rate;
  double c = dmath::cos(w0);
  double s = dmath::sin(w0);
  double A = dmath::pow10(gain / 40);
  double b0, b1, b2, a0, a1, a2;

  switch (type) {
    case LOWPASS:
    case HIGHPASS: {
      double alpha = s / (2 * q);
      double b = type == LOWPASS ? (1 - c) / 2 : (1 + c) / 2;
      b0 = b;
      b1 = type == LOWPASS ? 1 - c : -(1 + c);
      b2 = b;
      a0 = 1 + alpha;
      a1 = -2 * c;
      a2 = 1 - alpha;
      break;
    }
    case NOTCH: {
      double alpha = s / (2 * q);
      b0 = 1; b1 = -2 * c; b2 = 1;
      a0 = 1 + alpha; a1 = -2 * c; a2 = 1 - alpha;
      break;
    }
    case PEAKING: {
      double alpha = s / (2 * q);
      b0 = 1 + alpha * A; b1 = -2 * c; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * c; a2 = 1 - alpha / A;
      break;
    }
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

inline v2d splat(double value) { return v2d{value, value}; }

// A filter fed silence decays toward denormals, which WASM computes slowly and cannot flush:
// each block, a state this small becomes exactly 0 (a change far below any float32 output)
constexpr double DENORMAL_GUARD = 1e-30;

inline v2d flush(v2d value) {
  return v2d{dmath::fabs(value[0]) < DENORMAL_GUARD ? 0.0 : value[0],
             dmath::fabs(value[1]) < DENORMAL_GUARD ? 0.0 : value[1]};
}

inline double peak(v2d value) {
  double l = dmath::fabs(value[0]), r = dmath::fabs(value[1]);
  return l > r ? l : r;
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

// Source frames of block indices [first, ready), with the clip's gain and fades
template <int CHANNELS>
void read_frames(const Voice &voice, int64_t rel, int first, int ready) {
  const float *data = voice.data;
  uint64_t mask = voice.ring_mask;
  int64_t offset = voice.offset;
  for (int i = first; i < ready; i++) {
    int64_t frame = rel + i;
    int64_t at = mask ? static_cast<int64_t>(static_cast<uint64_t>(frame) & mask) : offset + frame;
    const float *sample = data + at * CHANNELS;
    double gain = voice.gain;
    if (frame < voice.in_end || frame >= voice.out_start) gain = voice.gain * fade_at(voice, frame);
    double left = sample[0];
    double right = CHANNELS == 2 ? static_cast<double>(sample[1]) : 0.0;
    input[i] = v2d{left * gain, right * gain};
  }
}

// One voice's block: from its first frame in the block, sample-accurate
void run_voice(Voice &voice) {
  int64_t rel = position - voice.start;  // the clip's frame at the block's first frame
  if (rel + BLOCK <= 0) return;          // not started yet
  int first = rel < 0 ? static_cast<int>(-rel) : 0;
  if (voice.state == WAITING) voice.state = PLAYING;

  // Frames of the source this block can read: the clip's end, and for a ring what is written
  int64_t available = voice.length;
  if (voice.ring_mask) {
    int64_t written = __atomic_load_n(&voice.ring_count, __ATOMIC_ACQUIRE);
    if (written < available) available = written;
  }

  // Block frames [first, ready) read the source; [ready, end) were not written yet (underrun);
  // from `end` the clip is over
  int64_t to_end = voice.length - rel;
  int end = to_end < BLOCK ? (to_end > first ? static_cast<int>(to_end) : first) : BLOCK;
  int64_t to_ready = available - rel;
  int ready = to_ready < end ? (to_ready > first ? static_cast<int>(to_ready) : first) : end;
  underrun_count += static_cast<uint32_t>(end - ready);
  bool any_input = ready > first;

  if (voice.channels == 2) read_frames<2>(voice, rel, first, ready);
  else read_frames<1>(voice, rel, first, ready);
  for (int i = ready; i < BLOCK; i++) input[i] = splat(0);

  // The EQ: transposed direct form II, double precision, left and right at once
  for (int k = 0; k < voice.sections; k++) {
    const Section &f = voice.section[k];
    v2d b0 = splat(f.b0), b1 = splat(f.b1), b2 = splat(f.b2), a1 = splat(f.a1), a2 = splat(f.a2);
    v2d s1 = voice.s1[k], s2 = voice.s2[k];
    for (int i = first; i < BLOCK; i++) {
      v2d x = input[i];
      v2d y = b0 * x + s1;
      s1 = b1 * x - a1 * y + s2;
      s2 = b2 * x - a2 * y;
      input[i] = y;
    }
    voice.s1[k] = flush(s1);
    voice.s2[k] = flush(s2);
  }

  // Pan, then into the master in the voices' fixed order
  double ll = voice.ll, rl = voice.rl, lr = voice.lr, rr = voice.rr;
  for (int i = first; i < BLOCK; i++) {
    double l = input[i][0], r = input[i][1];
    master_l[i] += ll * l + rl * r;
    master_r[i] += lr * l + rr * r;
  }

  // Past its end the voice rings on through its filters, until they fall silent
  if (!any_input && rel + first >= voice.length) {
    double state = 0;
    for (int i = first; i < BLOCK; i++) {
      double level = peak(input[i]);
      if (level > state) state = level;
    }
    for (int k = 0; k < voice.sections; k++) {
      double a = peak(voice.s1[k]), b = peak(voice.s2[k]);
      if (a > state) state = a;
      if (b > state) state = b;
    }
    if (state < TAIL_SILENCE) {
      for (int k = 0; k < voice.sections; k++) {
        voice.s1[k] = splat(0);
        voice.s2[k] = splat(0);
      }
      voice.state = DONE;
    } else {
      voice.state = TAIL;
    }
  }
}

void sort_voices() {
  for (int i = 0; i < voice_count; i++) order[i] = &voices[i];
  for (int i = 1; i < voice_count; i++) {
    Voice *moving = order[i];
    int j = i - 1;
    while (j >= 0 && order[j]->order > moving->order) {
      order[j + 1] = order[j];
      j--;
    }
    order[j + 1] = moving;
  }
}

}  // namespace

double fade_gain(int32_t curve, double t) {
  double p = t < 0 ? 0 : (t > 1 ? 1 : t);
  if (curve == LINEAR) return p;
  if (curve == S_CURVE) return 0.5 - 0.5 * dmath::cos(dmath::PI * p);
  return dmath::sin(p * dmath::PI / 2);
}

void init(double sample_rate, double edge_fade) {
  rate = sample_rate;
  edge = edge_fade;
  reset();
}

void reset() {
  voice_count = 0;
  position = 0;
  declick_left = 0;
  underrun_count = 0;
}

int add_voice(const VoiceSpec &spec) {
  if (voice_count >= MAX_VOICES) return -1;
  Voice &voice = voices[voice_count];
  voice = Voice{};
  voice.order = spec.order;
  voice.state = WAITING;
  voice.data = spec.data;
  voice.channels = spec.channels;
  voice.start = to_frames(spec.clip_start, rate);
  voice.gain = spec.gain;
  voice.duration = spec.source_end - spec.source_start;

  if (spec.ring_frames) {
    voice.ring_mask = spec.ring_frames - 1;
    voice.offset = 0;
    voice.length = to_frames(spec.source_end, rate) - to_frames(spec.source_start, rate);
  } else {
    // As the reference mixer: the region from round(start) to round(end), within the file
    int64_t first = to_frames(spec.source_start, rate);
    int64_t last = to_frames(spec.source_end, rate);
    int64_t file = static_cast<int64_t>(spec.file_frames);
    if (last > file) last = file;
    voice.offset = first;
    voice.length = last > first ? last - first : 0;
  }

  place_fades(voice, spec);
  place_pan(voice, spec.pan);
  return voice_count++;
}

void set_eq(int index, const Band *bands, int count) {
  Voice &voice = voices[index];
  voice.sections = 0;
  for (int b = 0; b < count && b < MAX_BANDS; b++) {
    const Band &band = bands[b];
    int32_t type = static_cast<int32_t>(band.type);
    bool flat = (type == PEAKING || type == LOWSHELF || type == HIGHSHELF) && band.gain == 0;
    if (band.on == 0 || flat) continue;

    if (type != HIGHPASS && type != LOWPASS) {
      voice.section[voice.sections++] = coefficients(type, band.frequency, band.gain, band.q);
      continue;
    }

    // A Butterworth cut of slope/12 filters, its resonance on the sharpest (the last)
    int n = static_cast<int>(band.slope / 12);
    if (n < 1) n = 1;
    double qs[4];
    for (int k = 0; k < n; k++) qs[k] = 1 / (2 * dmath::cos((2 * k + 1) * dmath::PI / (4 * n)));
    for (int i = 1; i < n; i++)
      for (int j = i; j > 0 && qs[j - 1] > qs[j]; j--) {
        double t = qs[j]; qs[j] = qs[j - 1]; qs[j - 1] = t;
      }
    double resonance = band.q / dmath::SQRT1_2;
    for (int k = 0; k < n; k++) {
      double q = k == n - 1 ? qs[k] * resonance : qs[k];
      voice.section[voice.sections++] = coefficients(type, band.frequency, band.gain, q);
    }
  }
}

int32_t *ring_count(int index) { return &voices[index].ring_count; }

void commit() { sort_voices(); }

void seek(double frame) {
  position = static_cast<int64_t>(frame);
  for (int i = 0; i < voice_count; i++) {
    Voice &voice = voices[i];
    voice.state = WAITING;
    for (int k = 0; k < voice.sections; k++) {
      voice.s1[k] = splat(0);
      voice.s2[k] = splat(0);
    }
  }
  // Played from inside the timeline, the mix fades in linearly over its first 4 ms
  declick_frames = to_frames(0.004, rate);
  declick_left = position > 0 ? declick_frames : 0;
}

const float *process() {
  for (int i = 0; i < BLOCK; i++) master_l[i] = master_r[i] = 0;

  for (int i = 0; i < voice_count; i++) {
    Voice &voice = *order[i];
    if (voice.state != DONE) run_voice(voice);
  }

  for (int i = 0; i < BLOCK; i++) {
    double l = master_l[i], r = master_r[i];
    if (declick_left > 0) {
      double g = static_cast<double>(declick_frames - declick_left) / declick_frames;
      l *= g;
      r *= g;
      declick_left--;
    }
    output[i] = static_cast<float>(l);
    output[BLOCK + i] = static_cast<float>(r);
  }

  position += BLOCK;
  __atomic_store_n(&published_playhead, static_cast<int32_t>(position), __ATOMIC_RELEASE);
  return output;
}

uint32_t underruns() { return underrun_count; }

int playing_voices() {
  int count = 0;
  for (int i = 0; i < voice_count; i++)
    if (voices[i].state == PLAYING || voices[i].state == TAIL) count++;
  return count;
}

int32_t *playhead() { return &published_playhead; }

}  // namespace mixer
