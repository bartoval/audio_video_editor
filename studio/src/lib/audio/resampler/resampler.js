// @ts-check

/**
 * The import's resampler (ADR 016, section 2): r8brain-free-src built to WASM with wasi-libc, in
 * its own memory. One stream per file: fed decoded audio in pieces of any size, it gives the same
 * samples whatever the pieces; finished, it has given round(frames × to / from) frames, aligned
 * with the input. WASM's arithmetic is the same everywhere, so its output is the same bytes in
 * every browser.
 */

/** Frames the module takes at a time */
const MAX_IN = 4096;

/**
 * WASI's functions the module imports: libc's file and clock calls, reached only on its error
 * paths. A call is a bug, reported as one.
 */
const WASI = Object.fromEntries(
  ['clock_time_get', 'fd_close', 'fd_seek', 'fd_write'].map(name => [
    name,
    () => {
      throw new Error(`The resampler called WASI's ${name}`);
    }
  ])
);

/**
 * @typedef {Object} ResampleStream
 * @property {(channels: Float32Array[]) => Float32Array} push - planar input, any length; the
 *   interleaved output it gave (often shorter than its input at first, the filter filling up)
 * @property {() => Float32Array} finish - the interleaved output still owed
 * @property {() => number} frames - output frames given so far
 * @property {() => void} close - free its memory; the stream cannot be used after
 */

/**
 * The module, ready to open streams
 * @param {BufferSource | WebAssembly.Module} bytes - resampler.wasm
 */
export async function loadResampler(bytes) {
  const module = bytes instanceof WebAssembly.Module ? bytes : await WebAssembly.compile(bytes);
  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: WASI });
  const exports = /** @type {any} */ (instance.exports);
  exports._initialize();
  /** @type {WebAssembly.Memory} */
  const memory = exports.memory;

  return {
    /**
     * @param {{ from: number, to: number, channels: number }} options - rates in Hz
     * @returns {ResampleStream}
     */
    open({ from, to, channels }) {
      const handle = exports.rs_create(from, to, channels, MAX_IN);
      if (!handle) throw new Error(`The resampler cannot take ${channels} channels`);
      let given = 0;

      /** The output of the last call, copied out of the module's memory (it can grow) */
      const take = (/** @type {number} */ frames) => {
        given += frames;
        return new Float32Array(
          memory.buffer,
          exports.rs_output(handle),
          frames * channels
        ).slice();
      };
      /** @param {Float32Array[]} pieces */
      const join = pieces => {
        const out = new Float32Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
        let at = 0;
        for (const piece of pieces) {
          out.set(piece, at);
          at += piece.length;
        }
        return out;
      };

      return {
        push(input) {
          const length = input[0]?.length ?? 0;
          const pieces = [];
          for (let start = 0; start < length; start += MAX_IN) {
            const frames = Math.min(MAX_IN, length - start);
            const base = exports.rs_input(handle) / 4;
            const heap = new Float32Array(memory.buffer);
            for (let c = 0; c < channels; c++) {
              heap.set(input[c].subarray(start, start + frames), base + c * MAX_IN);
            }
            pieces.push(take(exports.rs_process(handle, frames)));
          }
          return join(pieces);
        },
        finish() {
          const pieces = [];
          for (
            let frames = exports.rs_finish(handle);
            frames > 0;
            frames = exports.rs_finish(handle)
          )
            pieces.push(take(frames));
          return join(pieces);
        },
        frames: () => given,
        close: () => exports.rs_destroy(handle)
      };
    }
  };
}
