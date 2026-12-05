// @ts-check
/**
 * Stem separation (ADR 010, ADR 011, ADR 013): the track decoded at its own rate, separated by
 * the local server when it runs (CUDA where it has it) or in this browser with WebGPU (the model
 * downloaded once from Hugging Face, the workers of lib/stems), and the four stems added to the
 * library as float32 WAV files at the track's rate. Both engines give the same stems.
 */
import { ASSETS } from '../config/routes';
import { decode } from '../lib/audio/engine';
import { LABEL } from '../config/constants';
import { SCNET_LARGE, isModelStored, loadModel } from '../lib/stems/model';
import { STEMS } from '../lib/stems/separate';
import { createStemSeparator } from '../lib/stems/stems';
import { gpuStatus } from './GpuStatus';
import * as LocalMedia from './local/LocalMedia';
import * as StemsServer from './StemsServer';
import { clearTempFiles, createTempWav } from './local/TempWav';
import { getUuid } from './workspace';

/** Bytes of the first download. */
export const MODEL_BYTES = SCNET_LARGE.bytes;

/** Share of a separation's progress that a model download takes. */
const DOWNLOAD_SHARE = 0.1;

/** @type {ReturnType<typeof createStemSeparator> | null} */
let separator = null;

/** Whether stems can be separated in this browser: WebGPU on a real GPU. */
export async function canSeparateHere() {
  return (await gpuStatus()).webgpu === 'on';
}

/**
 * Where stems can be separated now: the local server when it runs (opt-in, and faster with CUDA),
 * otherwise this browser with WebGPU; null when neither.
 * @returns {Promise<'server' | 'browser' | null>}
 */
export async function availableEngine() {
  if (await StemsServer.isAvailable()) return 'server';
  if (await canSeparateHere()) return 'browser';
  return null;
}

/** Whether the first separation in this browser has to download the model. */
export async function needsModelDownload() {
  return !(await isModelStored());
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
 * The separator, created once per session (model loaded, workers started).
 * @param {{ onProgress?: (fraction: number) => void, signal?: AbortSignal }} options
 */
async function getSeparator({ onProgress, signal }) {
  if (separator) return separator;
  const model = await loadModel(ASSETS.stemsModel, {
    signal,
    onProgress: (received, total) => onProgress?.(received / total)
  });
  const created = createStemSeparator(model);
  try {
    await created.ready;
  } catch (error) {
    created.destroy();
    throw error;
  }
  separator = created;
  return separator;
}

/**
 * The engine's separation of one track, handing its output stretches to `onOutput`.
 * @param {'server' | 'browser'} engine
 * @param {{ onProgress?: (fraction: number) => void, signal?: AbortSignal }} options
 * @returns {Promise<(channels: Float32Array[], sampleRate: number,
 *   onOutput: (output: import('../lib/stems/separate').Output) => Promise<void>) => Promise<void>>}
 */
async function engineRun(engine, { onProgress, signal }) {
  if (engine === 'server') {
    return (channels, sampleRate, onOutput) =>
      StemsServer.separate(channels, sampleRate, { signal, onOutput, onProgress });
  }
  const share = !separator && (await needsModelDownload()) ? DOWNLOAD_SHARE : 0;
  const active = await getSeparator({
    signal,
    onProgress: fraction => onProgress?.(fraction * share)
  });
  return (channels, sampleRate, onOutput) =>
    active.separate(channels, sampleRate, {
      signal,
      onOutput,
      onProgress: (done, total) => onProgress?.(share + (1 - share) * (done / total))
    });
}

/**
 * Separates a library audio into four new library audios ("<name> – Vocals", ...), and
 * returns them for the timeline.
 * @param {{ id: string, name?: string }} item
 * @param {{ engine?: 'server' | 'browser', onProgress?: (fraction: number) => void,
 *   signal?: AbortSignal }} [options] engine: from availableEngine(), the browser by default;
 *   onProgress: 0 to 1 over the whole job, model download included
 */
export async function separateAudio(item, { engine = 'browser', onProgress, signal } = {}) {
  const uuid = getUuid();
  const audio = await LocalMedia.audioFile(uuid, item.id);
  if (!audio) throw new Error(LABEL.AUDIO_MISSING);

  const run = await engineRun(engine, { onProgress, signal });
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
  /** @type {Array<{ id: string, label: string, duration: number }>} */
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
      added.push({ id: metadata.id, label: metadata.name, duration: metadata.duration / 1000 });
    }
    imported = true;
  } finally {
    // Kept after an import: the library reads them in the background (waveforms)
    if (!imported) await Promise.all(files.map(file => file.remove()));
  }

  return added;
}
