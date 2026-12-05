// The module's interface (ADR 016): the ABI version, where the queue, the status and the taps
// are, where JavaScript may place its data (the heap), and the calls the hosting thread makes.
// Nothing here allocates: JavaScript owns the heap.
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

// Where JavaScript's data starts: everything above is its own
EXPORT(mx_heap_base) uintptr_t mx_heap_base() { return reinterpret_cast<uintptr_t>(&__heap_base); }
#else
#define EXPORT(name) extern "C"
#endif

EXPORT(mx_abi) int32_t mx_abi() { return mixer::ABI_VERSION; }

EXPORT(mx_init) void mx_init(double sample_rate) { mixer::init(sample_rate); }

EXPORT(mx_queue) uintptr_t mx_queue() { return reinterpret_cast<uintptr_t>(mixer::queue()); }

EXPORT(mx_status) uintptr_t mx_status() { return reinterpret_cast<uintptr_t>(mixer::status()); }

EXPORT(mx_meters) uintptr_t mx_meters() { return reinterpret_cast<uintptr_t>(mixer::meters()); }
EXPORT(mx_reductions) uintptr_t mx_reductions() {
  return reinterpret_cast<uintptr_t>(mixer::reductions());
}

EXPORT(mx_levels) uintptr_t mx_levels() { return reinterpret_cast<uintptr_t>(mixer::levels()); }

EXPORT(mx_taps) uintptr_t mx_taps() { return reinterpret_cast<uintptr_t>(mixer::taps()); }

EXPORT(mx_rings) uintptr_t mx_rings() { return reinterpret_cast<uintptr_t>(mixer::rings()); }

// A group of records at `records`, applied now: offline renders and tests, on the thread that
// runs the module
EXPORT(mx_apply) void mx_apply(uintptr_t records, uint32_t count) {
  mixer::apply(reinterpret_cast<const mixer::Record *>(records), count);
}

// One block at a context frame: 128 frames of left, then 128 of right, float32
EXPORT(mx_process) uintptr_t mx_process(double context_frame) {
  return reinterpret_cast<uintptr_t>(mixer::process(static_cast<int64_t>(context_frame)));
}

EXPORT(mx_fade_gain) double mx_fade_gain(int32_t curve, double t) {
  return mixer::fade_gain(curve, t);
}
