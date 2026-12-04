// The module's interface: plain functions over numbers and addresses in its memory. Everything
// that needs memory sets it aside here, while the plan is made; process() never does.
#include <stddef.h>
#include <stdint.h>

#include "mixer.h"

#if defined(__wasm__)
#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

// Freestanding: the compiler may still call these for copies and clears
extern "C" void *memset(void *dest, int value, size_t count) {
  unsigned char *d = static_cast<unsigned char *>(dest);
  while (count--) *d++ = static_cast<unsigned char>(value);
  return dest;
}

extern "C" void *memcpy(void *dest, const void *src, size_t count) {
  unsigned char *d = static_cast<unsigned char *>(dest);
  const unsigned char *s = static_cast<const unsigned char *>(src);
  while (count--) *d++ = *s++;
  return dest;
}

extern "C" unsigned char __heap_base;
static uintptr_t arena_top = 0;

// Memory set aside from the heap's start, growing the module's memory if needed
static void *arena_reserve(size_t bytes) {
  if (!arena_top) arena_top = reinterpret_cast<uintptr_t>(&__heap_base);
  uintptr_t at = (arena_top + 15) & ~static_cast<uintptr_t>(15);
  uintptr_t end = at + bytes;
  uintptr_t size = __builtin_wasm_memory_size(0) * 65536;
  if (end > size) {
    size_t pages = (end - size + 65535) / 65536;
    if (__builtin_wasm_memory_grow(0, pages) == static_cast<size_t>(-1)) return nullptr;
  }
  arena_top = end;
  return reinterpret_cast<void *>(at);
}

static void arena_release() { arena_top = 0; }
#else
#include <stdlib.h>
#define EXPORT(name) extern "C"

static void *blocks[1 << 16];
static int block_count = 0;

static void *arena_reserve(size_t bytes) {
  void *block = aligned_alloc(16, (bytes + 15) & ~static_cast<size_t>(15));
  if (block && block_count < (1 << 16)) blocks[block_count++] = block;
  return block;
}

static void arena_release() {
  while (block_count) free(blocks[--block_count]);
}
#endif

EXPORT(mx_init) void mx_init(double sample_rate, double edge_fade) {
  mixer::init(sample_rate, edge_fade);
}

// Clears the plan and the memory set aside for it
EXPORT(mx_reset) void mx_reset() {
  mixer::reset();
  arena_release();
}

EXPORT(mx_reserve) uintptr_t mx_reserve(uint32_t bytes) {
  return reinterpret_cast<uintptr_t>(arena_reserve(bytes));
}

EXPORT(mx_add_voice)
int mx_add_voice(uint32_t order, uintptr_t data, int32_t channels, double file_frames,
                 uint32_t ring_frames, double clip_start, double source_start, double source_end,
                 double gain, double pan, double fade_in, int32_t fade_in_curve, double fade_out,
                 int32_t fade_out_curve) {
  mixer::VoiceSpec spec{order,      reinterpret_cast<const float *>(data),
                        channels,   file_frames,
                        ring_frames, clip_start,
                        source_start, source_end,
                        gain,       pan,
                        fade_in,    fade_in_curve,
                        fade_out,   fade_out_curve};
  return mixer::add_voice(spec);
}

// bands: `count` × six doubles (type, frequency, gain, q, slope, on)
EXPORT(mx_set_eq) void mx_set_eq(int voice, uintptr_t bands, int count) {
  mixer::set_eq(voice, reinterpret_cast<const mixer::Band *>(bands), count);
}

EXPORT(mx_ring_count) uintptr_t mx_ring_count(int voice) {
  return reinterpret_cast<uintptr_t>(mixer::ring_count(voice));
}

EXPORT(mx_commit) void mx_commit() { mixer::commit(); }

EXPORT(mx_seek) void mx_seek(double frame) { mixer::seek(frame); }

// The block's output: 128 frames of left, then 128 of right, float32
EXPORT(mx_process) uintptr_t mx_process() { return reinterpret_cast<uintptr_t>(mixer::process()); }

EXPORT(mx_underruns) uint32_t mx_underruns() { return mixer::underruns(); }

EXPORT(mx_playing_voices) int mx_playing_voices() { return mixer::playing_voices(); }

EXPORT(mx_playhead) uintptr_t mx_playhead() {
  return reinterpret_cast<uintptr_t>(mixer::playhead());
}

EXPORT(mx_fade_gain) double mx_fade_gain(int32_t curve, double t) {
  return mixer::fade_gain(curve, t);
}
