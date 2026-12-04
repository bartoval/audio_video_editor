// The mixer core: one plan of voices, mixed a block at a time. Real-time rules inside process():
// no allocation, no locks, no exceptions; all memory is set aside when the plan is made.
#pragma once

#include <stdint.h>

namespace mixer {

constexpr int BLOCK = 128;
constexpr int MAX_VOICES = 512;
constexpr int MAX_BANDS = 8;
constexpr int MAX_SECTIONS = MAX_BANDS * 4;  // a 48 dB cut is four filters

// A voice whose filters' state and output stay below this after its source ended is over:
// its state is set to exactly 0 (WASM cannot flush denormals, so they must never be reached)
constexpr double TAIL_SILENCE = 1e-10;  // -200 dBFS

enum Curve : int32_t { LINEAR = 0, EQUAL_POWER = 1, S_CURVE = 2 };
enum BandType : int32_t { HIGHPASS = 0, LOWSHELF = 1, PEAKING = 2, NOTCH = 3, HIGHSHELF = 4, LOWPASS = 5 };

struct Band {
  double type, frequency, gain, q, slope, on;  // as JS sends them: six doubles
};

struct VoiceSpec {
  uint32_t order;        // place in the sum: clips sorted by id
  const float *data;     // interleaved, `channels` per frame
  int32_t channels;      // 1 or 2
  double file_frames;    // memory source: frames in `data`; ring source: ignored
  uint32_t ring_frames;  // 0: memory source; else a ring of this many frames (power of two)
  double clip_start;     // timeline seconds
  double source_start;   // seconds of the source where the clip starts (memory sources)
  double source_end;
  double gain;
  double pan;
  double fade_in;
  int32_t fade_in_curve;
  double fade_out;
  int32_t fade_out_curve;
};

void init(double sample_rate, double edge_fade);
void reset();
int add_voice(const VoiceSpec &spec);
void set_eq(int voice, const Band *bands, int count);
int32_t *ring_count(int voice);
void commit();
void seek(double frame);
const float *process();
uint32_t underruns();
int playing_voices();
int32_t *playhead();

// The fade gain of a curve at progress t (0..1), as project/fades.js defines it
double fade_gain(int32_t curve, double t);

}  // namespace mixer
