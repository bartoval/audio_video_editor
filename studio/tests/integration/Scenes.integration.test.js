/**
 * Integration test: scene detection in a real browser, on a video made here — frames decoded
 * with WebCodecs, shrunk on a canvas and compared.
 */
import { describe, it, expect } from 'vitest';
import { BufferTarget, CanvasSource, Output, Quality, WebMOutputFormat } from 'mediabunny';
import { detectScenes } from '../../src/lib/video/detectScenes';

/** A WebM video at 10 fps, one shot per [color, seconds] */
const makeVideo = async shots => {
  const canvas = new OffscreenCanvas(320, 180);
  const context = canvas.getContext('2d');
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  const source = new CanvasSource(canvas, { codec: 'vp9', quality: new Quality('medium') });
  output.addVideoTrack(source, { frameRate: 10 });
  await output.start();
  let frame = 0;
  for (const [color, seconds] of shots) {
    for (let index = 0; index < seconds * 10; index++, frame++) {
      context.fillStyle = color;
      context.fillRect(0, 0, 320, 180);
      // Some movement inside a shot, which is not a cut
      context.fillStyle = '#888';
      context.fillRect(index * 8, 60, 40, 40);
      await source.add(frame / 10, 1 / 10);
    }
  }
  await output.finalize();

  return new Blob([output.target.buffer], { type: 'video/webm' });
};

describe('detectScenes', () => {
  it('finds the cuts between shots, with their times, and reports progress', async () => {
    const video = await makeVideo([
      ['#c00', 1],
      ['#00c', 1],
      ['#0a0', 1]
    ]);
    const progress = [];

    const scenes = await detectScenes(video, { onProgress: done => progress.push(done) });

    expect(scenes).toEqual([
      { time: 1, type: 'cut' },
      { time: 2, type: 'cut' }
    ]);
    expect(progress.at(-1)).toBeGreaterThan(0.9);
  }, 30000);

  it('merges a shot shorter than the minimum scene length into the one before', async () => {
    const video = await makeVideo([
      ['#c00', 2],
      ['#00c', 0.5],
      ['#0a0', 2]
    ]);

    expect(await detectScenes(video, { minSceneLength: 1 })).toEqual([{ time: 2, type: 'cut' }]);
    expect(await detectScenes(video, { minSceneLength: 0.3 })).toEqual([
      { time: 2, type: 'cut' },
      { time: 2.5, type: 'cut' }
    ]);
  }, 30000);
});
