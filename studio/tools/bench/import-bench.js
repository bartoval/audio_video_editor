/**
 * Import benchmark page (ADR 016), driven by run-import-bench.mjs through the app's own
 * services: `importBench` imports files (one minute each) as the library does; `importSources`
 * imports N copies of a file and keeps them; `openBench` loads a project of a clip of each
 * through an engine, as opening does, until every clip is ready, then plays it until its first
 * frame is heard.
 */
import { createEngine } from '../../src/lib/audio/engine';
import { mix } from '../../src/project/mix';
import { createClip, createProject } from '../../src/project';
import IndexedDB from '../../src/services/local/IndexedDB';
import * as LocalMedia from '../../src/services/local/LocalMedia';
import BufferLoader from '../../src/services/local/BufferLoader';
import * as Workspace from '../../src/services/workspace';

const UUID = 'import-bench';

const ready = async () => {
  Workspace.init(UUID);
  await IndexedDB.init();
};

/** Each file imported as the library imports it: time, decoder, bytes kept */
window.importBench = async ({ files }) => {
  await ready();
  const results = [];
  for (const { url, name } of files) {
    const file = new File([await (await fetch(url)).blob()], name);
    const start = performance.now();
    const { file: id } = await LocalMedia.importAudio(file, UUID);
    const ms = performance.now() - start;
    const { media } = await LocalMedia.audioRecord(UUID, id);
    results.push({
      name,
      ms,
      seconds: media.frames / media.rate,
      decoder: media.decoder,
      originalBytes: media.originalBytes,
      conformedBytes: media.conformedBytes
    });
    await LocalMedia.remove(UUID, id);
  }
  return results;
};

/** N copies of a file, imported as the library imports them and kept: their ids */
window.importSources = async ({ url, sources }) => {
  await ready();
  const blob = await (await fetch(url)).blob();
  const ids = [];
  for (let index = 0; index < sources; index++) {
    const { file } = await LocalMedia.importAudio(new File([blob], `source-${index}.mp3`), UUID);
    ids.push(file);
  }
  return ids;
};

/**
 * A project of a clip per id, loaded by an engine as opening loads it: ms until all are ready,
 * then from play to the first frame heard
 */
window.openBench = async ({ ids, seconds, mixer = false }) => {
  await ready();
  const rows = ids.map((_, index) => ({ id: `row-${index}` }));
  const clips = Object.fromEntries(
    ids.map((audioId, index) => [
      `clip-${index}`,
      createClip({
        id: `clip-${index}`,
        rowId: `row-${index}`,
        audioId,
        source: { start: 0, end: seconds }
      })
    ])
  );
  const engine = createEngine({ loader: new BufferLoader(), native: !mixer });
  const start = performance.now();
  engine.setMix(mix({ ...createProject(), rows, clips }));
  const failed = await new Promise(resolve => {
    const check = status => {
      const states = Object.keys(clips).map(id => status.clips[id]?.state);
      if (!states.every(state => state === 'ready' || state === 'error')) return;
      unsubscribe();
      resolve(states.filter(state => state === 'error').length);
    };
    const unsubscribe = engine.status.subscribe(check);
    check(engine.status.get());
  });
  const ms = performance.now() - start;

  const played = performance.now();
  engine.play(0);
  while (engine.heardTime() === null) await new Promise(resolve => setTimeout(resolve, 1));
  const playMs = performance.now() - played;
  engine.pause(0);
  return { ms, playMs, failed };
};
