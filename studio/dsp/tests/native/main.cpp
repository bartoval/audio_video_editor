// The fixture rendered by a native build (with ASan and UBSan): its raw output and then its
// meters' readings (<file>.meters), to compare with the WASM module's byte for byte
// (dsp/tests/mixer.test.js); then the same with its lanes (<file>.automated) and through buses
// (<file>.routed).
// Usage: native-fixture from0.raw inside.raw
#include <stdint.h>
#include <stdio.h>

#include "../../src/abi.h"

extern "C" {
uintptr_t fx_render(double from, double seconds);
uintptr_t fx_render_automated(double from, double seconds);
uintptr_t fx_render_routed(double from, double seconds);
uint32_t fx_frames();
void fx_release();
uintptr_t mx_meters();
}

static int save(const char *path, const void *data, size_t bytes) {
  FILE *file = fopen(path, "wb");
  if (!file) return 1;
  size_t written = fwrite(data, 1, bytes, file);
  fclose(file);
  return written == bytes ? 0 : 1;
}

static int write(const char *path, double from, double seconds) {
  const void *data = reinterpret_cast<const void *>(fx_render(from, seconds));
  char meters[4096];
  snprintf(meters, sizeof meters, "%s.meters", path);
  int failed = save(path, data, static_cast<size_t>(fx_frames()) * 2 * sizeof(float)) |
               save(meters, reinterpret_cast<const void *>(mx_meters()), sizeof(mixer::Meters));
  char automated[4096];
  snprintf(automated, sizeof automated, "%s.automated", path);
  data = reinterpret_cast<const void *>(fx_render_automated(from, seconds));
  failed |= save(automated, data, static_cast<size_t>(fx_frames()) * 2 * sizeof(float));
  char routed[4096];
  snprintf(routed, sizeof routed, "%s.routed", path);
  data = reinterpret_cast<const void *>(fx_render_routed(from, seconds));
  return failed | save(routed, data, static_cast<size_t>(fx_frames()) * 2 * sizeof(float));
}

int main(int argc, char **argv) {
  if (argc != 3) {
    fprintf(stderr, "usage: %s from0.raw inside.raw\n", argv[0]);
    return 2;
  }
  int failed = write(argv[1], 0, 8) | write(argv[2], 1.5, 4);
  fx_release();
  return failed;
}
