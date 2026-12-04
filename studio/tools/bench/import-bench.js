/**
 * Import benchmark page (ADR 016 stage 2b), driven by run-import-bench.mjs through the app's own
 * services: `importBench` imports files (one minute each) as the library does; `storeLegacy`
 * keeps N copies of a file as audio was kept before this stage (a blob in its record);
 * `openBench` loads a project of N clips through the engine, as opening does, until every clip
 * is ready; `migrateBench` moves the kept blobs to their files.
 */
import { createEngine } from '../../src/lib/audio/engine';
import { mix } from '../../src/project/mix';
import { createClip, createProject } from '../../src/project';
import IndexedDB from '../../src/services/local/IndexedDB';
import * as LocalMedia from '../../src/services/local/LocalMedia';
import * as MediaMigration from '../../src/services/local/MediaMigration';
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

/** N copies of a file kept as before this stage: a blob in each record */
window.storeLegacy = async ({ url, sources }) => {
  await ready();
  const blob = await (await fetch(url)).blob();
  const ids = Array.from({ length: sources }, (_, index) => `source-${index}.mp3`);
  for (const id of ids) await LocalMedia.store(UUID, id, blob, { id, name: id, format: 'mp3' });
  return ids;
};

/** A project of a clip per id, loaded by the engine as opening loads it: ms until all are ready */
window.openBench = async ({ ids, seconds }) => {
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
  const engine = createEngine({ loader: new BufferLoader() });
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
  return { ms: performance.now() - start, failed };
};

/** The move of the kept blobs to their files */
window.migrateBench = async () => {
  await ready();
  const start = performance.now();
  const state = await MediaMigration.migrate();
  return { ms: performance.now() - start, moved: state.done, failed: state.failed.length };
};
