// The ring protocol (ADR 016, section 3) on a native build with ASan and UBSan: seeded random
// sequences as dsp/tests/sequences.js runs them on the WASM module, with a reader simulated here
// (latency, stalls) that poisons with NaN every frame the mixer may not read. Each block's output
// must be finite, no generation may go back, and once everything stops every ring is free.
// A sanitizer finding aborts the run. Usage: native-rings [sequences] [first seed]
//
// The ring path takes 32-bit addresses (the module is wasm32): the pool is mapped below 2 GiB.
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>

#include "../../src/abi.h"

extern "C" {
void mx_init(double sample_rate);
uintptr_t mx_status();
uintptr_t mx_rings();
void mx_apply(uintptr_t records, uint32_t count);
uintptr_t mx_process(double context_frame);
}

using mixer::BLOCK;
using mixer::Record;

namespace {

constexpr double RATE = 48000;
constexpr int32_t RING_SAMPLES = 4096;
constexpr int32_t FIRST_RINGS = 12;
constexpr int32_t MAX_POOL = 96;
constexpr int64_t LOW_WATER = 1024;
constexpr int64_t CHUNK = 512;
constexpr int MAX_SOURCES = 6;
constexpr int MAX_SLOTS = 24;

// mulberry32, as sequences.js: the same numbers for a seed
struct Random {
  uint32_t state;
  double next() {
    state += 0x6d2b79f5u;
    uint32_t t = state;
    t = (t ^ (t >> 15)) * (1u | t);
    t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
    return static_cast<double>(t ^ (t >> 14)) / 4294967296.0;
  }
  int64_t range(int64_t low, int64_t high) {
    return low + static_cast<int64_t>(next() * static_cast<double>(high - low + 1));
  }
  bool chance(double share) { return next() < share; }
};

struct Source {
  int32_t channels;
  int64_t frames;
  float *data;
};

struct Slot {
  bool used;
  int64_t length;
};

// What the simulated reader knows of a ring
struct ReaderRing {
  int32_t generation;
  int64_t written;
  bool filling;
  int32_t due;         // blocks until its read completes, -1: none pending
  int64_t frame, count;
  int64_t poisoned;    // frames from `first` poisoned once consumed
};

float *pool = nullptr;
Source sources[MAX_SOURCES];
int source_count = 0;
Slot slots[MAX_SLOTS];
ReaderRing reader[MAX_POOL];
int32_t seen_request[MAX_POOL];
Random random_numbers{1};
int64_t latency_most = 0;
bool reader_paused = false;
int64_t context = 0;
long blocks_run = 0, reads = 0, dropped = 0, starved_blocks = 0;

mixer::Rings &rings() { return *reinterpret_cast<mixer::Rings *>(mx_rings()); }
const mixer::Status &status() { return *reinterpret_cast<const mixer::Status *>(mx_status()); }

[[noreturn]] void fail(const char *what, uint32_t seed) {
  fprintf(stderr, "native-rings: seed %u: %s\n", seed, what);
  exit(1);
}

Record record(uint32_t type, int32_t index, const double *v, int count, int64_t frame = -1) {
  Record made{type, index, frame, {0, 0, 0, 0, 0, 0}};
  for (int i = 0; i < count; i++) made.v[i] = v[i];
  return made;
}

void apply(const Record *records, uint32_t count) {
  mx_apply(reinterpret_cast<uintptr_t>(records), count);
}

void apply_one(uint32_t type, int32_t index, const double *v, int count, int64_t frame = -1) {
  Record one = record(type, index, v, count, frame);
  apply(&one, 1);
}

void add_rings(int32_t count) {
  int32_t have = rings().count;
  if (have + count > MAX_POOL) count = MAX_POOL - have;
  if (count <= 0) return;
  double v[3] = {static_cast<double>(reinterpret_cast<uintptr_t>(pool + have * RING_SAMPLES)),
                 static_cast<double>(count), static_cast<double>(RING_SAMPLES)};
  apply_one(mixer::POOL, -1, v, 3);
}

// A request as the reader sees it, between two equal, even readings of its sequence
bool read_request(int32_t index, int32_t &generation, mixer::RingHeader &copy) {
  mixer::RingHeader &header = rings().ring[index];
  generation = __atomic_load_n(&header.request, __ATOMIC_SEQ_CST);
  if (generation & 1) return false;
  copy.source = __atomic_load_n(&header.source, __ATOMIC_SEQ_CST);
  copy.first = __atomic_load_n(&header.first, __ATOMIC_SEQ_CST);
  copy.end = __atomic_load_n(&header.end, __ATOMIC_SEQ_CST);
  copy.consumed = __atomic_load_n(&header.consumed, __ATOMIC_SEQ_CST);
  copy.frames = header.frames;
  copy.channels = header.channels;
  return __atomic_load_n(&header.request, __ATOMIC_SEQ_CST) == generation;
}

float *ring_data(int32_t index) { return pool + static_cast<size_t>(index) * RING_SAMPLES; }

void poison(int32_t index, int64_t from, int64_t to, const mixer::RingHeader &request) {
  float *data = ring_data(index);
  for (int64_t frame = from; frame < to; frame++) {
    int64_t slot = (frame % request.frames) * request.channels;
    for (int32_t c = 0; c < request.channels; c++) data[slot + c] = NAN;
  }
}

void complete(int32_t index, ReaderRing &state) {
  int32_t generation;
  mixer::RingHeader request;
  if (!read_request(index, generation, request) || generation != state.generation ||
      request.source < 0) {
    dropped++;
    return;
  }
  const Source &source = sources[request.source];
  float *data = ring_data(index);
  for (int64_t i = 0; i < state.count; i++) {
    int64_t frame = state.frame + i;
    int64_t slot = ((frame - request.first) % request.frames) * request.channels;
    for (int32_t c = 0; c < request.channels; c++) {
      data[slot + c] = frame < source.frames ? source.data[frame * source.channels + c] : 0.0f;
    }
  }
  state.written = state.frame - request.first + state.count;
  int64_t word = (static_cast<int64_t>(state.generation & 0xFFFFFF) << 40) | state.written;
  __atomic_store_n(&rings().ring[index].written, word, __ATOMIC_SEQ_CST);
  reads++;
}

// One pass of the reader, after a block: reads that are due complete, then new ones start
void reader_step(uint32_t seed) {
  int32_t count = rings().count;
  for (int32_t index = 0; index < count; index++) {
    ReaderRing &state = reader[index];
    int32_t generation;
    mixer::RingHeader request;
    if (!read_request(index, generation, request)) continue;
    if (generation < seen_request[index]) fail("a ring's generation went back", seed);
    seen_request[index] = generation;
    if (generation != state.generation) {
      // A new request: a read still under way for the old one is dropped, and no frame is this
      // window's until written for it
      if (state.due > 0) dropped++;
      state = ReaderRing{generation, 0, true, -1, 0, 0, 0};
      if (request.frames > 0) {
        float *data = ring_data(index);
        for (int32_t i = 0; i < RING_SAMPLES; i++) data[i] = NAN;
      }
    }
    if (request.source < 0 || reader_paused) continue;

    bool fixed = request.end - request.first <= request.frames;
    if (!fixed) {
      // What the mixer consumed may be written over: poison it until then
      int64_t from = state.poisoned > state.written - request.frames
                         ? state.poisoned
                         : state.written - request.frames;
      if (from < 0) from = 0;
      int64_t to = request.consumed < state.written ? request.consumed : state.written;
      if (to > from) poison(index, from, to, request);
      if (to > state.poisoned) state.poisoned = to;
    }
    if (state.due > 0) state.due--;
    if (state.due == 0) {
      state.due = -1;
      complete(index, state);
      continue;
    }
    if (state.due > 0) continue;

    int64_t consumed = fixed ? 0 : request.consumed;
    if (state.written < consumed) state.written = consumed;
    int64_t length = request.end - request.first;
    int64_t limit = fixed ? length : (consumed + request.frames < length ? consumed + request.frames
                                                                          : length);
    int64_t room = limit - state.written;
    if (room <= 0) {
      state.filling = false;
      continue;
    }
    int64_t ahead = state.written - consumed;
    int64_t low = LOW_WATER < request.frames / 2 ? LOW_WATER : request.frames / 2;
    if (!fixed && !state.filling && ahead >= low) continue;
    state.filling = true;
    state.frame = request.first + state.written;
    state.count = room < CHUNK ? room : CHUNK;
    state.due = static_cast<int32_t>(random_numbers.range(0, latency_most));
    if (state.due == 0) complete(index, state);
    else state.due++;
  }
}

void run(int64_t count, uint32_t seed) {
  for (int64_t b = 0; b < count; b++) {
    const float *out = reinterpret_cast<const float *>(mx_process(static_cast<double>(context)));
    context += BLOCK;
    for (int i = 0; i < 2 * BLOCK; i++) {
      if (!isfinite(out[i]) || fabsf(out[i]) > 64.0f) fail("poison or garbage in the output", seed);
    }
    blocks_run++;
    reader_step(seed);
    if (status().rings_wanted > 0) add_rings(8);
  }
}

void place(int32_t slot) {
  Random &r = random_numbers;
  const Source &source = sources[r.range(0, source_count - 1)];
  int32_t source_index = static_cast<int32_t>(&source - sources);
  int64_t offset = r.chance(0.5) ? 0 : r.range(0, source.frames / 2);
  int64_t length = r.range(1, source.frames - offset);
  double start = static_cast<double>(r.range(0, 20000)) / RATE;
  double placed[6] = {start, static_cast<double>(offset), static_cast<double>(length),
                      static_cast<double>(length) / RATE, r.chance(0.1) ? 1.0 : 0.0,
                      static_cast<double>(slot)};
  double mix[2] = {0.2 + r.next() * 0.8, r.next() * 2 - 1};
  double fades[4] = {r.chance(0.3) ? r.next() * 0.02 : 0, static_cast<double>(r.range(0, 2)),
                     r.chance(0.3) ? r.next() * 0.02 : 0, 1};
  bool eq = r.chance(0.3);
  double bands[1] = {eq ? 1.0 : 0.0};
  double band[6] = {static_cast<double>(r.range(0, 5)), 200 + r.next() * 4000, 6, 1.5, 12, 1};
  double listen[3] = {0, 1000, 1};
  // A voice without audio yet (5%), one whose audio will not come (3%), else its source
  double v_source[6] = {0, 2, 0, static_cast<double>(source_index + 1), 0, 1};
  double roll = r.next();
  if (roll < 0.05) v_source[3] = 0, v_source[5] = 0;
  else if (roll < 0.08) v_source[3] = 0, v_source[4] = 1, v_source[5] = 0;
  // The band follows only an EQ that has one
  Record group[7];
  uint32_t count = 0;
  group[count++] = record(mixer::VOICE_PLACE, slot, placed, 6);
  group[count++] = record(mixer::VOICE_MIX, slot, mix, 2);
  group[count++] = record(mixer::VOICE_FADES, slot, fades, 4);
  group[count++] = record(mixer::VOICE_EQ, slot, bands, 1);
  if (eq) group[count++] = record(mixer::VOICE_BAND, slot, band, 6);
  group[count++] = record(mixer::VOICE_LISTEN, slot, listen, 3);
  group[count++] = record(mixer::VOICE_SOURCE, slot, v_source, 6);
  apply(group, count);
  slots[slot] = Slot{true, length};
}

int32_t pick_slot() {
  int32_t used[MAX_SLOTS];
  int32_t count = 0;
  for (int32_t i = 0; i < MAX_SLOTS; i++)
    if (slots[i].used) used[count++] = i;
  return count ? used[random_numbers.range(0, count - 1)] : -1;
}

void play(int64_t frame, int64_t wait) {
  double v[2] = {static_cast<double>(wait), 0};
  apply_one(mixer::PLAY, -1, v, 2, frame);
}

void sequence(uint32_t seed) {
  Random &r = random_numbers;
  r = Random{seed};
  mx_init(RATE);
  memset(reader, 0, sizeof reader);
  for (auto &state : reader) state.due = -1;
  reader_paused = false;
  latency_most = r.chance(0.15) ? r.range(3, 12) : r.range(0, 2);
  double params[3] = {512, 1536, 256};
  apply_one(mixer::PARAMS, -1, params, 3);
  add_rings(FIRST_RINGS);

  for (int i = 0; i < source_count; i++) free(sources[i].data);
  source_count = static_cast<int>(r.range(2, 5));
  const int32_t channel_choices[6] = {1, 2, 2, 2, 6, 8};
  for (int i = 0; i < source_count; i++) {
    int32_t channels = channel_choices[r.range(0, 5)];
    int64_t frames = r.chance(0.4) ? r.range(300, 1900) : r.range(6000, 50000);
    float *data = static_cast<float *>(malloc(static_cast<size_t>(frames * channels) * 4));
    for (int64_t s = 0; s < frames * channels; s++) {
      data[s] = static_cast<float>(sin(static_cast<double>(s) * (0.01 + 0.003 * i)) * 0.4);
    }
    sources[i] = Source{channels, frames, data};
    double v[2] = {static_cast<double>(channels), static_cast<double>(frames)};
    apply_one(mixer::SOURCE, i, v, 2);
  }
  memset(slots, 0, sizeof slots);
  int64_t first_voices = r.range(2, 7);
  for (int32_t slot = 0; slot < first_voices; slot++) place(slot);

  play(r.range(0, 30000), r.range(4, 40) * BLOCK);
  run(r.range(1, 30), seed);
  int64_t steps = r.range(8, 30);
  for (int64_t step = 0; step < steps; step++) {
    int64_t op = r.range(0, 15);
    int32_t slot = pick_slot();
    switch (op) {
      case 0: case 1: play(r.range(0, 30000), r.range(4, 40) * BLOCK); break;
      case 2: apply_one(mixer::PAUSE, -1, nullptr, 0, r.range(0, 30000)); break;
      case 3: {
        int64_t at = status().timeline_frame - r.range(0, 400);
        apply_one(mixer::PAUSE, -1, nullptr, 0, at < 0 ? 0 : at);
        run(r.range(2, 5), seed);
        play(at < 0 ? 0 : at, 40 * BLOCK);
        break;
      }
      case 4: {
        int64_t start = r.range(0, 20000);
        double v[2] = {1, static_cast<double>(start + (r.chance(0.5) ? r.range(64, 1800)
                                                                       : r.range(2500, 12000)))};
        apply_one(mixer::LOOP, -1, v, 2, start);
        break;
      }
      case 5: apply_one(mixer::LOOP, -1, nullptr, 0, 0); break;
      case 6: {
        int32_t free_slot = -1;
        for (int32_t i = 0; i < MAX_SLOTS && free_slot < 0; i++)
          if (!slots[i].used) free_slot = i;
        if (free_slot >= 0) place(free_slot);
        break;
      }
      case 7: case 8: if (slot >= 0) place(slot); break;
      case 9:
        if (slot >= 0) {
          slots[slot].used = false;
          apply_one(mixer::VOICE_REMOVE, slot, nullptr, 0);
        }
        break;
      case 10:
        if (slot >= 0) {
          double v[1] = {static_cast<double>(r.range(4, 40) * BLOCK)};
          apply_one(mixer::AUDITION_PLAY, slot, v, 1, r.range(0, slots[slot].length - 1));
        }
        break;
      case 11: apply_one(mixer::AUDITION_STOP, -1, nullptr, 0); break;
      case 12:
        reader_paused = true;
        run(r.range(1, 40), seed);
        reader_paused = false;
        break;
      case 13: {
        // Steps back in a row, each under the 256-frame margin, the rings filled to their limit
        run(r.range(4, 12), seed);
        for (int64_t back = r.range(2, 5); back > 0; back--) {
          int64_t at = status().timeline_frame - r.range(1, 255);
          play(at < 0 ? 0 : at, 40 * BLOCK);
          run(r.range(0, 2), seed);
        }
        break;
      }
      case 14: {
        double v[1] = {static_cast<double>(slot)};
        apply_one(mixer::TAP, slot, v, 1);
        break;
      }
      default: {
        if (slot < 0) break;
        double v[2] = {r.next(), r.next() * 2 - 1};
        apply_one(mixer::VOICE_MIX, slot, v, 2);
      }
    }
    run(r.range(1, 40), seed);
  }

  // Everything stops: no ring may stay held
  for (int32_t i = 0; i < MAX_SLOTS; i++)
    if (slots[i].used) apply_one(mixer::VOICE_REMOVE, i, nullptr, 0);
  apply_one(mixer::AUDITION_STOP, -1, nullptr, 0);
  apply_one(mixer::PAUSE, -1, nullptr, 0, 0);
  run(6, seed);
  if (status().rings_free != status().rings) fail("rings still held after everything stopped", seed);
  if (status().underruns > 0) starved_blocks++;
}

}  // namespace

int main(int argc, char **argv) {
  long count = argc > 1 ? strtol(argv[1], nullptr, 10) : 300;
  uint32_t first = argc > 2 ? static_cast<uint32_t>(strtoul(argv[2], nullptr, 10)) : 1;
  void *mapped = mmap(nullptr, static_cast<size_t>(MAX_POOL) * RING_SAMPLES * 4,
                      PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_32BIT, -1, 0);
  if (mapped == MAP_FAILED) {
    fprintf(stderr, "native-rings: no memory below 2 GiB for the pool\n");
    return 1;
  }
  pool = static_cast<float *>(mapped);
  for (long n = 0; n < count; n++) sequence(first + static_cast<uint32_t>(n));
  for (int i = 0; i < source_count; i++) free(sources[i].data);
  munmap(mapped, static_cast<size_t>(MAX_POOL) * RING_SAMPLES * 4);
  printf("native-rings: %ld sequences, %ld blocks, %ld reads, %ld dropped, %ld with starved frames\n",
         count, blocks_run, reads, dropped, starved_blocks);
  return 0;
}
