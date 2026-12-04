// The fixture rendered by a native build (with ASan and UBSan): its raw output, to compare with
// the WASM module's byte for byte (dsp/tests/mixer.test.js). Usage: native-fixture from0.raw inside.raw
#include <stdint.h>
#include <stdio.h>

extern "C" {
uintptr_t fx_render(double from, double seconds);
uint32_t fx_frames();
void fx_release();
}

static int write(const char *path, double from, double seconds) {
  const float *data = reinterpret_cast<const float *>(fx_render(from, seconds));
  uint32_t frames = fx_frames();
  FILE *file = fopen(path, "wb");
  if (!file) return 1;
  size_t written = fwrite(data, sizeof(float), static_cast<size_t>(frames) * 2, file);
  fclose(file);
  return written == static_cast<size_t>(frames) * 2 ? 0 : 1;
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
