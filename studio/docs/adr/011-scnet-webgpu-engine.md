# ADR 011 — SCNet WebGPU engine: design

## Status

Accepted and implemented (2026-12-03): every step of the Work order is done. Details section 3 of ADR 010.

## Context

The engine in `src/lib/stems/` runs all of SCNet-large on WebGPU (JavaScript + WGSL, no dependency) and matches the reference ONNX model block by block (final relative error 7e-6, `npm run test:stems`). It is correct but slow and heavy: one 20 s chunk takes 23 s and allocates 5.7 GB on the development GPU (RTX 4060 Laptop). Native steammeros on the CPU takes about 10 s per chunk, onnxruntime-web about 50 s.

The remaining choices depend on each other: the LSTM kernel sets the memory, memory sets the chunk length, and chunk length sets quality and speed. This ADR fixes them together, from measurements.

### Cost model (one 20 s chunk, 864 frames)

A MAC is one multiply-accumulate. The network needs about 2,260 GMAC per chunk:

| Stage                                                  | GMAC  | Share | Time now |
| ------------------------------------------------------ | ----- | ----- | -------- |
| 12 bidirectional LSTMs (input projection + recurrence) | 1,389 | 61%   | ≈18 s    |
| Linear layers after the LSTMs, DFT along time          | 271   | 12%   | ≈1.5 s   |
| Decoder: 3 fusion convolutions (3×3)                   | 387   | 17%   | ≈2.9 s   |
| Decoder: transposed convolutions                       | 53    | 2%    | ≈0.4 s   |
| Encoder: band, module and 3×3 convolutions             | 163   | 7%    | 1.5 s    |

### Measurements on the development GPU

| What                                                     | Result                      |
| -------------------------------------------------------- | --------------------------- |
| Our tiled GEMM (`gemm.wgsl`) on the model's large shapes | 1.0–1.8 TMAC/s              |
| The same on one LSTM step (170–1,728 rows)               | 0.45–0.9 TMAC/s, 0.1–0.5 ms |
| Our per-output kernels (LSTM, convolutions)              | ≈0.1 TMAC/s                 |
| One small dispatch, recorded and executed                | ≈20 µs                      |

So the kernels that are not tiled run 10–15× below what the same GPU does with tiles, and they hold 88% of the work. Dispatch count is not a cost: the 4,400 LSTM steps of a chunk add about 0.1 s.

Two facts about the model also matter. SCNet-large was trained on 11 s segments, and its original inference defaults to 25% overlap; steammeros (and so our reference) uses 20 s chunks with 50% overlap, which computes every second of audio twice.

## Decision

### 1. All heavy work goes through one tiled GEMM

One tile scheme (64×64 tile per workgroup in shared memory, 4×4 block per invocation, 8 KB of workgroup storage: within WebGPU's default limits) with three ways to load a tile:

- **plain** (today's `gemm.wgsl`): linear layers, and the DFT along time as a matrix product (65 ms per chunk measured: no FFT on the GPU);
- **implicit convolution**: the tile of A is read from the input at the kernel's taps, so no patch matrix is built. For the 3×3 convolutions, the band convolutions and the transposed ones;
- **LSTM step**: see below.

Element-wise kernels and copies stay as they are: a pass over the largest tensor costs about 1 ms. GroupNorm's statistics do not: one workgroup per normalized item takes 10 ms on the separation network's single 18-million-value items (0.5 s per chunk, measured), so the reduction is split across workgroups.

### 2. LSTM: one fused dispatch per step

For both directions at once, a step computes `[x_t, h_(t-1)] · W` and applies the gates in the same kernel.

- **Weights prepared for it** by `tools/stems/weights.py`: per direction, `[W_ih; W_hh]` as one `[C + H, H, 4]` matrix with the four gates of a unit adjacent, and the two biases summed. A 64-column tile then holds 16 whole units, and the invocation that computes a unit's four gates also updates its cell and writes its output.
- **No hidden-state buffers.** `h_(t-1)` is read from the output tensor at the previous position; the cell state is updated in place.
- **No projection buffer.** Today the input projections of all steps are computed first (600 MB at 20 s). Fused, they cost the same MACs and no memory.
- If the small steps of the time path (170 rows) stay below the large ones in throughput, the next lever is projecting a window of steps at a time (tens of MB).

### 3. Convolutions

- **Fusion layers:** the input is repeated on the channel axis before a `2C → 2C` convolution, so the two halves of the weights multiply the same values. `weights.py` adds them: half the MACs (387 → 194 GMAC) and no repeated tensor.
- 3×3, band and transposed convolutions use the implicit-convolution tile loader.

### 4. Plan once, run per chunk

The network is static for a given number of frames. The model code (`scnet.js`) stays as it is, but its calls build a **plan** instead of recording GPU commands:

1. the steps (pipeline, tensors, workgroups) and each tensor's first write and last read;
2. buffers assigned from those lifetimes, largest tensors first, each tensor in a whole buffer (WebGPU does not allow one buffer to be bound read-only and writable in the same dispatch);
3. pipelines, bind groups and uniforms created once.

Running a chunk only uploads the spectrum and encodes the dispatches. `scope()` and the pool go away; tests pin the tensors they inspect. A plan is kept per frame count (in practice one, see section 6).

### 5. Memory is known before running

The plan gives the exact GPU memory. Expected at 20 s: about 1 GB (0.8 GB of tensors, of which 0.34 GB are the encoder's skips, plus 161 MB of weights), against 5.7 GB today. It scales with chunk length.

WebGPU cannot tell how much memory is free. So the plan's buffers are created inside an out-of-memory error scope, and `compile()` rejects on failure or when the largest tensor (180 KB per frame) exceeds the adapter's `maxStorageBufferBindingSize`. The engine does not fall back to shorter chunks: they cost too much quality (section 6). The app says that the GPU has too little memory instead.

### 6. Pipeline

- **Worker.** The engine runs in a dedicated worker, as ADR 010 says.
- **Submission in slices.** A chunk is submitted block by block (tens of ms of GPU work each), waiting for each: the page keeps rendering on the same GPU, Chrome's GPU watchdog never sees a long command buffer, and progress and cancel act between slices.
- **STFT and iSTFT on the CPU**, in a second worker, overlapped with the GPU: while the GPU runs chunk N, the CPU prepares chunk N+1 and reconstructs chunk N−1. In JavaScript they cost about 1.2 s per 20 s chunk, below the GPU's time, so they add nothing. A GPU FFT is reconsidered only if a profile shows the CPU as the limit.
- **Chunks of one length: 20 s, 50% overlap, the last one moved back** to end at the end of the track, so one plan serves the whole track (a track shorter than a chunk gets its own plan). Chosen by SDR on the 16 full MUSDB18-HQ test tracks steammeros keeps (66 minutes, `STEMS_SET=.stems/full`), against native steammeros:

  | Chunks                               | Gate            | Worst track, worst stem      |
  | ------------------------------------ | --------------- | ---------------------------- |
  | 20 s, 50%, last shorter (steammeros) | pass, identical | 0.000 dB                     |
  | **20 s, 50%, last aligned**          | **pass**        | −0.18 dB (vocals)            |
  | 20 s, 25%, last shorter or aligned   | fail            | −1.4 / −1.1 dB (vocals)      |
  | 30 s, 25%, last aligned              | fail            | −0.64 dB (vocals)            |
  | 15 s and 11 s, 25% or 50% (excerpts) | fail            | down to −4.6 dB (bass, 11 s) |

  The 50% overlap stays: 25% would compute a third less but loses more than 1 dB on some tracks. The 25 s excerpts are enough to check correctness, not chunking: on them the aligned last chunk covers most of the audio and loses 0.07 dB, on full tracks it touches the last seconds only.

- **Sample rates:** the model runs at 44.1 kHz. `separateTrack()` converts the track to 44.1 kHz and each stem back to the track's own rate with steammeros' resampler, ported (`resample.js`: julius' windowed-sinc polyphase filter, the one SCNet's own inference uses), the way back streamed a stretch at a time. Stems have the track's rate and length (as native: sometimes a sample shorter), so they line up with it sample by sample and match the project's rate. The browser's resamplers were not used: `OfflineAudioContext` needs the whole stem in memory, and their filters differ from native. Checked against native steammeros on its excerpts at 48 and 22.05 kHz, mono, and a 3.4-minute track (`quality.py compare`): agreement 97–122 dB.
- **Stems are float32**, as the model gives them; no 16-bit rounding.
- **Streaming:** `separate()` hands over each stretch of the stems as soon as every chunk covering it has run (`onOutput`), from a one-chunk window: memory stays at about one chunk (≈30 MB) besides the input, for any length, and the app writes the stretches to OPFS. Chunks are normalized as they are copied, so no normalized copy of the track is kept. Gate unchanged (identical to native).

### 7. Precision

Computation in fp32, as the reference. **The app downloads the weights in fp16** (`weights.py --dtype float16`, 77 MB instead of 155), widened to fp32 on load: on the excerpts every stem stays within 0.002 dB of native, on the full tracks within 0.001 dB of the fp32 weights. The parity tests keep fp32 weights, to compare with the ONNX model exactly. fp16 computation (`shader-f16`) is an experiment for when more speed is needed.

### 8. Verification

- **Parity** per block against the ONNX model, as today, after every kernel change.
- **Quality gate:** the whole pipeline on the 12 excerpts, scored with `sdr.py` next to native steammeros. A change in kernels, weights layout, precision, chunk length or overlap is accepted when the median SDR of each stem stays within 0.05 dB of native and no excerpt loses more than 0.2 dB on a stem.
- **Timing** per kernel with `timestamp-query` in the benchmark, instead of timing whole stages.

## Expected result

Estimates from the measured throughputs, not requirements:

| Stage (20 s chunk) | Now      | Expected |
| ------------------ | -------- | -------- |
| Separation network | 19.6 s   | ≈2.3 s   |
| Decoder            | 3.3 s    | ≈0.4 s   |
| Encoder            | 1.5 s    | ≈0.3 s   |
| **Chunk**          | **23 s** | **≈3 s** |
| GPU memory         | 5.7 GB   | ≈1 GB    |

A 4-minute track at the reference chunking (24 chunks) would take about 70 s, against about 220 s for native steammeros on this machine's CPU. Chunk length and overlap closer to training would lower it further if the quality gate allows.

## Work order

Each step ends with parity green and a benchmark number.

1. ~~**Quality gate:** STFT, chunking and blending around the current engine in the test harness, SDR on the 12 excerpts next to native.~~ Done 2026-12-03 (`tools/stems/quality.py`, `tests/stems/quality.test.js`): SDR identical to native to 0.001 dB on every item and stem.
2. ~~**LSTM fused step** and the per-kernel timers.~~ Done 2026-12-03: separation network 19.6 → 1.8 s per chunk, chunk 23 → 5.1 s, gate identical to native; an excerpt (25 s) now takes 13–15 s against native's 19 s. GPU time per kernel: convolutions 3.2 s, LSTM 1.0 s, GroupNorm statistics 0.5 s, the rest 0.4 s.
3. ~~**Convolutions:** folded fusion weights, implicit-convolution loader; GroupNorm statistics across workgroups.~~ Done 2026-12-03: chunk 5.1 → 1.7 s (the 3×3 convolutions 10× faster), weights 155 MB, gate identical to native; an excerpt (25 s) takes 5.4 s against native's 19 s. The transposed convolutions still use the direct kernel (0.13 s per chunk). GPU time per chunk: LSTM 1.0 s, linear layers and DFT 0.18 s, transposed convolutions 0.13 s, copies 0.08 s, the rest 0.3 s.
4. ~~**Plan, memory and slices** (sections 4–6).~~ Done 2026-12-03 (`gpu.js` createPlan, `engine.js`): GPU memory per 20 s chunk 4.7 GB → 913 MB, compile 84 ms, run 1.78 s in 19 slices of at most 152 ms, gate identical to native. `compile()` rejects when the GPU is out of memory or a tensor exceeds the binding limit; choosing a shorter chunk then belongs with step 5.
5. ~~**Chunk length and overlap** by SDR; fp16 experiment.~~ Done 2026-12-03: 20 s chunks, 50% overlap, last chunk aligned (section 6); fp16 weights (section 7). On the 16 full tracks (66 minutes) the engine takes 18 minutes, 3.6× faster than real time; native steammeros on this machine's CPU about 51.
6. **In the app:** ~~streaming~~ and ~~any sample rate~~ (done 2026-12-03, section 6); ~~workers~~ (`stems.js`, `engine.worker.js`, `separate.worker.js`: the CPU prepares chunk k + 1 and reconstructs k − 1 while the GPU runs k; 16 full tracks, production settings with fp16 weights, 18.3 → 14.5 minutes for 66 minutes of audio, 4.6× faster than real time, gate unchanged) and ~~model download~~ (`model.js`, from Hugging Face, ADR 010 section 6), done 2026-12-03; ~~in the library~~ (done 2026-12-03: "Separate stems" adds four float32 WAV stems at the track's rate to the library, written a stretch at a time to OPFS first; `services/StemsService.js`, end-to-end in `tests/stems/app.test.js`). When the local helper of ADR 013 runs, stems go to it instead (CUDA is faster); its stateless endpoint replaced the server's job. Since ADR 026 (2026-12-05) there is no helper: without WebGPU, HT Demucs runs on the CPU through the same workers.

## Consequences

- The weights file is specific to this engine (LSTM layout, folded fusion weights). `weights.py` generates it from the original checkpoint, so it is reproducible.
- Folded weights and tiled sums change the order of fp32 additions: parity tolerances stay around 1e-4, and the SDR gate is the judge of quality.
- The engine adapts to a GPU by planning a shorter chunk; it does not need per-vendor code. It relies only on default WebGPU limits; `shader-f16` and `timestamp-query` are optional.
- Speed is bounded by the tile kernel in WGSL (1–2 TMAC/s here), well below what CUDA gets from the same GPU. That is the price of running in the browser.

## Alternatives considered

- **Keep the batched LSTM projection:** about 0.3 s faster per chunk on this GPU, but 600 MB more at 20 s.
- **One arena buffer with offsets:** less waste than whole buffers, but a buffer cannot be read-only and writable in one dispatch.
- **FFT kernels on the GPU** for the STFT and for the DFT along time: the DFT as a matrix already costs 65 ms, and the STFT hides behind the GPU on the CPU.
- **Fusing element-wise operations into the GEMM kernels** (GLU, activations, residuals): saves memory traffic that costs about 1 ms per pass. Not worth the kernel variants now.
