/**
 * Export benchmark page (ADR 022), driven by run-export-bench.mjs through the app's own export
 * service: a song of `minutes` with `stems` buses, each a 60-second source played over and over,
 * rendered alone (the engine's pieces, dropped), then exported as its mix and as its stems.
 * Each step's time; the page's JS heap every half second (`heap`), for the runner to set beside
 * the renderer's memory it samples itself.
 */
import { createProject, createProjectStore } from '../../src/project';
import { mix } from '../../src/project/mix';
import IndexedDB from '../../src/services/local/IndexedDB';
import * as LocalMedia from '../../src/services/local/LocalMedia';
import { interleave, wavHeader } from '../../src/services/local/TempWav';
import * as Workspace from '../../src/services/workspace';
import audioEngine from '../../src/services/audioEngine';
import { discardExport, exportAudio } from '../../src/services/local/LocalExport';

const UUID = 'export-bench';
const RATE = 48000;
const SOURCE_SECONDS = 60;

/** A music-like stereo source of its own for each stem: tones, overtones and noise */
const source = index => {
  let seed = index + 1;
  const channels = [0, 1].map(channel =>
    Float32Array.from({ length: SOURCE_SECONDS * RATE }, (_, i) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const base = 110 * (index + 1) * (1 + channel / 2);
      return (
        0.2 * Math.sin((2 * Math.PI * base * i) / RATE) +
        0.05 * Math.sin((2 * Math.PI * 3 * base * i) / RATE) +
        0.03 * (seed / 2 ** 32 - 0.5)
      );
    })
  );
  return new File(
    [wavHeader(SOURCE_SECONDS * RATE, 2, RATE), interleave(channels)],
    `stem-${index}.wav`
  );
};

/** The page's JS heap, sampled while `work` runs */
const sampled = async work => {
  const heap = [];
  const start = performance.now();
  const timer = setInterval(
    () =>
      heap.push({
        s: (performance.now() - start) / 1000,
        mb: /** @type {any} */ (performance).memory?.usedJSHeapSize / 1e6
      }),
    500
  );
  try {
    const result = await work();
    return { ms: performance.now() - start, heap, result };
  } finally {
    clearInterval(timer);
  }
};

window.exportBench = async ({ minutes, stems }) => {
  Workspace.init(UUID);
  await IndexedDB.init();
  for (const record of await LocalMedia.list(UUID)) await LocalMedia.remove(UUID, record.id);
  const ids = [];
  for (let index = 0; index < stems; index++) {
    ids.push((await LocalMedia.importAudio(source(index), UUID)).file);
  }

  const store = createProjectStore({ ...createProject(), edgeFades: false, rows: [{ id: 'r' }] });
  const run = command => {
    const result = store.execute(command);
    if (!result.ok) throw new Error(result.error);
  };
  ids.forEach((audioId, index) => {
    run({ type: 'bus.add', bus: { id: `bus-${index}`, name: `Stem ${index + 1}` } });
    for (let at = 0; at < minutes * 60; at += SOURCE_SECONDS) {
      const id = `clip-${index}-${at}`;
      run({
        type: 'clip.add',
        clip: { id, rowId: 'r', audioId, start: at, source: { start: 0, end: SOURCE_SECONDS } }
      });
      run({ type: 'clip.setOutput', clipId: id, output: `bus-${index}` });
    }
  });
  const project = store.getProject();
  const range = { start: 0, end: minutes * 60 };

  const rendered = await sampled(async () => {
    for await (const piece of audioEngine.renderPieces(mix(project), range)) piece.length;
  });
  const mixed = await sampled(() => exportAudio({ project, preset: 'streaming', range }));
  const split = await sampled(() =>
    exportAudio({ project, what: 'stems', preset: 'streaming', range })
  );
  const bytes = split.result.files.reduce((sum, file) => sum + file.report.frames * 6 + 44, 0);
  await discardExport();
  for (const id of ids) await LocalMedia.remove(UUID, id);

  return {
    seconds: range.end,
    render: { ms: rendered.ms, heap: rendered.heap },
    mix: { ms: mixed.ms, heap: mixed.heap },
    stems: { ms: split.ms, heap: split.heap, files: split.result.files.length, bytes }
  };
};
