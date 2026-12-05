// @ts-check
/**
 * Stem separation in this browser (ADR 010, ADR 011, ADR 026): the track decoded at its own rate,
 * separated on the GPU (SCNet on WebGPU) or, without WebGPU, on the CPU (HT Demucs on
 * WebAssembly), each with its model downloaded once from Hugging Face. The four stems are added
 * to the library as float32 WAV files at the track's rate.
 */
import { ASSETS } from '../config/routes';
import { decode } from '../lib/audio/engine';
import { LABEL } from '../config/constants';
import { HTDEMUCS, SCNET_LARGE, isModelStored, loadModel } from '../lib/stems/model';
import { STEMS } from '../lib/stems/separate';
import { createCpuStemSeparator, createGpuStemSeparator } from '../lib/stems/stems';
import { gpuStatus } from './GpuStatus';
import * as LocalMedia from './local/LocalMedia';
import { clearTempFiles, createTempWav } from './local/TempWav';
import { getUuid } from './workspace';

/**
 * @typedef {import('@types').StemsEngine} StemsEngine
 * @typedef {ReturnType<typeof createGpuStemSeparator>} Separator
 * @typedef {(channels: Float32Array[], sampleRate: number,
 *   onOutput: (output: import('../lib/stems/separate').Output) => Promise<void>) => Promise<void>} Run
 */

/** Each engine's model and where it is published. */
const MODELS = {
  gpu: { model: SCNET_LARGE, url: ASSETS.stemsModel },
  cpu: { model: HTDEMUCS, url: ASSETS.stemsCpuModel }
};

/** @type {Separator | null} the GPU's, kept for the session once started */
let gpuSeparator = null;

/**
 * Where stems run here: on the GPU with WebGPU; without, on the CPU (slower, ADR 026).
 * @returns {Promise<StemsEngine>}
 */
export async function pickEngine() {
  return (await gpuStatus()).webgpu === 'on' ? 'gpu' : 'cpu';
}

/**
 * What an engine downloads before its first separation: its model's bytes, 0 once the model is
 * on this device.
 * @param {StemsEngine} engine
 */
export async function modelDownload(engine) {
  const { model } = MODELS[engine];
  return (await isModelStored(model)) ? 0 : model.bytes;
}

/**
 * The track's channels at its own sample rate: the container tells the rate (mediabunny), and the
 * browser decodes at that rate, so nothing is resampled before the model's own conversion. A
 * container mediabunny cannot read is decoded at the app's audio rate.
 * @param {Blob} blob
 */
async function decodeAtOwnRate(blob) {
  let sampleRate = 0;
  const { ALL_FORMATS, BlobSource, Input } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    sampleRate = (await input.getPrimaryAudioTrack())?.sampleRate ?? 0;
  } catch {
    // not a container mediabunny reads
  } finally {
    input.dispose();
  }
  const buffer = await decode(blob, sampleRate ? { sampleRate } : {});
  // The model takes one or two channels; more are reduced to the first two
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, index) =>
    buffer.getChannelData(index)
  );
  return { channels, sampleRate: buffer.sampleRate };
}

/**
 * @typedef {{ onDownload?: (received: number, total: number) => void,
 *   onProgress?: (fraction: number) => void, signal?: AbortSignal }} Progress onDownload: the
 *   model's bytes, the first time; onProgress: the separation, from 0 to 1
 */

/**
 * An engine's separator with its model loaded (downloaded first if needed) and its workers
 * started. The GPU's is kept for the session.
 * @param {StemsEngine} engine
 * @param {Pick<Progress, 'onDownload' | 'signal'>} options
 * @returns {Promise<Separator>}
 */
async function loadSeparator(engine, { onDownload, signal }) {
  const { model, url } = MODELS[engine];
  const weights = await loadModel(url, { model, signal, onProgress: onDownload });
  const separator =
    engine === 'gpu'
      ? createGpuStemSeparator({ manifest: SCNET_LARGE.manifest, weights })
      : createCpuStemSeparator(weights);
  try {
    await separator.ready;
  } catch (error) {
    separator.destroy();
    throw error;
  }
  if (engine === 'gpu') gpuSeparator = separator;
  return separator;
}

/**
 * The engine's separation of one track, handing its output stretches to `onOutput`. The CPU's
 * engine stops after each track: its model holds about 1.5 GB of memory.
 * @param {StemsEngine} engine
 * @param {Progress} options
 * @returns {Run}
 */
function engineRun(engine, { onDownload, onProgress, signal }) {
  return async (channels, sampleRate, onOutput) => {
    const separator =
      (engine === 'gpu' && gpuSeparator) || (await loadSeparator(engine, { onDownload, signal }));
    try {
      onProgress?.(0);
      await separator.separate(channels, sampleRate, {
        signal,
        onOutput,
        onProgress: (done, total) => onProgress?.(done / total)
      });
    } finally {
      if (engine === 'cpu') separator.destroy();
    }
  };
}

/**
 * Separates a library audio into four new library audios ("<name> – Vocals", ...), and
 * returns them for the timeline.
 * @param {{ id: string, name?: string }} item
 * @param {{ engine?: StemsEngine } & Progress} [options] engine: pickEngine()'s, the GPU by
 *   default
 */
export async function separateAudio(item, { engine = 'gpu', onDownload, onProgress, signal } = {}) {
  const uuid = getUuid();
  const audio = await LocalMedia.audioFile(uuid, item.id);
  if (!audio) throw new Error(LABEL.AUDIO_MISSING);

  const run = engineRun(engine, { onDownload, onProgress, signal });
  signal?.throwIfAborted();

  const { channels, sampleRate } = await decodeAtOwnRate(audio);
  const name = item.name || 'audio';
  // The previous separation's files: the library has its own copies by now
  await clearTempFiles();
  const files = await Promise.all(
    STEMS.map(stem =>
      createTempWav(`${crypto.randomUUID()}-${stem}.wav`, channels.length, sampleRate)
    )
  );
  let imported = false;
  /** @type {Array<{ id: string, label: string, duration: number, stem: string }>} */
  const added = [];
  try {
    await run(channels, sampleRate, async ({ stems }) => {
      await Promise.all(stems.map((stem, index) => files[index].write(stem)));
    });
    for (const [index, file] of files.entries()) {
      const wav = await file.finish();
      const label = LABEL.STEM_NAMES[STEMS[index]];
      // Marked as a stem: the library offers no separation of a stem. Made here, it is kept
      // conformed only, at the project's rate (ADR 016)
      const { metadata } = await LocalMedia.importAudio(
        new File([wav], `${name} – ${label}.wav`, { type: 'audio/wav' }),
        uuid,
        undefined,
        { stem: STEMS[index], stemOf: item.id },
        { keepOriginal: false }
      );
      added.push({
        id: metadata.id,
        label: metadata.name,
        duration: metadata.duration / 1000,
        stem: STEMS[index]
      });
    }
    imported = true;
  } finally {
    // Kept after an import: the library reads them in the background (waveforms)
    if (!imported) await Promise.all(files.map(file => file.remove()));
  }

  return added;
}
