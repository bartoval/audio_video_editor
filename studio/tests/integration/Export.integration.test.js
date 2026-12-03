/**
 * Integration test: the export in a real browser — the mix rendered offline through the
 * playback nodes, the MP4 written by mediabunny, and the file kept in OPFS.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  BufferSource,
  BufferTarget,
  CanvasSource,
  EncodedPacketSink,
  Input,
  ALL_FORMATS,
  Output,
  Quality,
  WebMOutputFormat
} from 'mediabunny';
import IndexedDB, { STORES } from '../../src/services/local/IndexedDB';
import * as LocalMedia from '../../src/services/local/LocalMedia';
import * as Workspace from '../../src/services/workspace';
import { audioBufferToWavBlob } from '../../src/lib/audio/utils/AudioBufferSerializer';
import { createClip } from '../../src/project';
import { mix as mixOf } from '../../src/project/mix';
import { PROJECT_RATE } from '../../src/lib/audio/engine';
import audioEngine from '../../src/services/audioEngine';
import { muxVideo } from '../../src/lib/export/muxVideo';
import { discardExport, exportProject } from '../../src/services/local/LocalExport';

const RATE = PROJECT_RATE;

/** The export's mix of a project, `duration` seconds long */
const renderMix = (project, duration) =>
  audioEngine.renderOffline(mixOf(project), { end: duration });

/** A library file of one second at a constant level on both channels */
const storeLevel = async (id, level) => {
  const buffer = new AudioBuffer({ length: RATE, numberOfChannels: 2, sampleRate: RATE });
  buffer.getChannelData(0).fill(level);
  buffer.getChannelData(1).fill(level);
  await LocalMedia.store('export-test', id, audioBufferToWavBlob(buffer), { filename: id });
};

const project = clips => ({
  version: 2,
  video: null,
  bpm: 120,
  rows: [{ id: 'r' }],
  clips: Object.fromEntries(clips.map(clip => [clip.id, createClip({ rowId: 'r', ...clip })])),
  markers: []
});

const at = (mix, seconds, channel = 0) => mix.getChannelData(channel)[Math.round(seconds * RATE)];

/** A WritableStream like StreamTarget expects (writes at positions), kept in memory */
const memoryFile = () => {
  let bytes = new Uint8Array(0);
  const stream = new WritableStream({
    write({ data, position }) {
      if (position + data.byteLength > bytes.byteLength) {
        const grown = new Uint8Array(position + data.byteLength);
        grown.set(bytes);
        bytes = grown;
      }
      bytes.set(data, position);
    }
  });

  return { stream, bytes: () => bytes };
};

/** A two-second WebM video at 10 fps with no sound, made in the browser */
const makeVideo = async () => {
  const canvas = new OffscreenCanvas(64, 64);
  const context = canvas.getContext('2d');
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  const source = new CanvasSource(canvas, { codec: 'vp9', quality: new Quality('low') });
  output.addVideoTrack(source, { frameRate: 10 });
  await output.start();
  for (let frame = 0; frame < 20; frame++) {
    context.fillStyle = `hsl(${frame * 18} 80% 50%)`;
    context.fillRect(0, 0, 64, 64);
    await source.add(frame / 10, 1 / 10);
  }
  await output.finalize();

  return new Blob([output.target.buffer], { type: 'video/webm' });
};

const countPackets = async track => {
  let count = 0;
  for await (const packet of new EncodedPacketSink(track).packets()) count += packet ? 1 : 0;
  return count;
};

describe('Export', () => {
  beforeEach(async () => {
    Workspace.init('export-test');
    await IndexedDB.init();
    await IndexedDB.getInstance().clear(STORES.LOCAL_MEDIA);
    await IndexedDB.getInstance().clear(STORES.WORKSPACES);
    await storeLevel('level.wav', 0.8);
  });

  it('mixes the clips where they start, with their gain, fades and mute', async () => {
    const mix = await renderMix(
      project([
        { id: 'a', audioId: 'level.wav', start: 1, source: { start: 0, end: 1 }, gain: 0.5 },
        {
          id: 'b',
          audioId: 'level.wav',
          start: 2.5,
          source: { start: 0, end: 1 },
          fadeIn: 0.5,
          fadeInCurve: 'linear'
        },
        { id: 'muted', audioId: 'level.wav', start: 0, source: { start: 0, end: 1 }, muted: true }
      ]),
      4
    );

    expect(mix.sampleRate).toBe(RATE);
    expect(mix.numberOfChannels).toBe(2);
    expect(mix.duration).toBeCloseTo(4, 3);
    expect(at(mix, 0.5)).toBeCloseTo(0, 3);
    expect(at(mix, 1.5)).toBeCloseTo(0.4, 2);
    expect(at(mix, 1.5, 1)).toBeCloseTo(0.4, 2);
    expect(at(mix, 2.75)).toBeCloseTo(0.4, 1);
    expect(at(mix, 3.25)).toBeCloseTo(0.8, 2);
  });

  it('pans a clip like playback does', async () => {
    const mix = await renderMix(
      project([{ id: 'a', audioId: 'level.wav', start: 0, source: { start: 0, end: 1 }, pan: 1 }]),
      1
    );

    expect(Math.abs(at(mix, 0.5, 0))).toBeLessThan(0.01);
    expect(at(mix, 0.5, 1)).toBeGreaterThan(0.8);
  });

  it('copies the picture as it is and adds the mix as the sound of an MP4', async () => {
    const video = await makeVideo();
    const mix = await renderMix(
      project([{ id: 'a', audioId: 'level.wav', start: 0, source: { start: 0, end: 1 } }]),
      2
    );
    const file = memoryFile();

    await muxVideo(video, mix, file.stream);

    const original = new Input({
      source: new BufferSource(await video.arrayBuffer()),
      formats: ALL_FORMATS
    });
    const exported = new Input({ source: new BufferSource(file.bytes()), formats: ALL_FORMATS });
    const picture = await exported.getPrimaryVideoTrack();
    const sound = await exported.getPrimaryAudioTrack();

    expect((await exported.getFormat()).name).toBe('MP4');
    expect(await picture.getCodec()).toBe('vp9');
    expect(await countPackets(picture)).toBe(
      await countPackets(await original.getPrimaryVideoTrack())
    );
    expect(['aac', 'opus']).toContain(await sound.getCodec());
    expect(await sound.computeDuration()).toBeCloseTo(2, 1);
  }, 30000);

  it('plays each clip through its EQ, as playback does', async () => {
    const eq = {
      on: true,
      bands: [{ type: 'lowshelf', frequency: 200, gain: -12, q: 1, on: true }]
    };
    const clip = { id: 'a', audioId: 'level.wav', start: 0, source: { start: 0, end: 1 } };

    const mix = await renderMix(project([{ ...clip, eq }]), 1);
    const bypassed = await renderMix(project([{ ...clip, eq: { ...eq, on: false } }]), 1);

    // A constant level is all low end: the shelf takes 12 dB off it
    expect(at(mix, 0.5)).toBeCloseTo(0.8 * 10 ** (-12 / 20), 2);
    expect(at(bypassed, 0.5)).toBeCloseTo(0.8, 3);
  });

  it('writes the mix of a project without video to a WAV file on this device, until discarded', async () => {
    const result = await exportProject({
      project: project([{ id: 'a', audioId: 'level.wav', start: 0, source: { start: 0, end: 1 } }]),
      duration: 1.5,
      withVideo: false
    });

    expect(result).toMatchObject({ filename: 'export.wav', type: 'audio' });
    const file = await (await fetch(result.url)).arrayBuffer();
    expect(file.byteLength).toBe(44 + 1.5 * RATE * 2 * 2);

    await discardExport();
    const root = await navigator.storage.getDirectory();
    await expect(root.getDirectoryHandle('exports')).rejects.toThrow();
  });

  it('says so when the video file of the project is missing', async () => {
    await expect(
      exportProject({ project: project([]), duration: 1, withVideo: true })
    ).rejects.toThrow('The video file is not on this device.');
  });
});
