/**
 * Audio/video sync (ADR 015): a video with a white flash and an audio clip with a beep at the same
 * timeline times, played through the app's own transport (PlaybackController, MasterClock and its
 * frame loop, the app's audio engine reading the clip from this device). The beep is found in the
 * engine's master and placed in wall-clock time with `getOutputTimestamp()`; the flash's frame
 * time comes from `requestVideoFrameCallback`.
 * Positive: the sound comes after the picture. Measured at the start, after a seek and after a
 * minute; then at the start and after a seek again with Master's limiter on, which delays what
 * plays by its latency (ADR 028): the picture follows the sound, so the offset stays. Numbers in
 * .visual/measures/av-sync.json. EBU R37: audio up to 40 ms early, 60 ms late.
 *
 * Headless Chromium has no real audio output nor display: these numbers check the method and the
 * scheduling; the real ones need a machine with speakers and a screen.
 */
import { describe, it, expect } from 'vitest';
import { commands, userEvent } from 'vitest/browser';
import { BufferTarget, CanvasSource, Output, Quality, WebMOutputFormat } from 'mediabunny';
import { createClip } from '../../src/project';
import { PROJECT_VERSION } from '../../src/project/model';
import { createMaster } from '../../src/project/buses';
import { mix } from '../../src/project/mix';
import { PROJECT_RATE } from '../../src/lib/audio/engine';
import { storeLibrary } from './conformedLibrary';
import { MasterClock } from '../../src/lib';
import audioEngine from '../../src/services/audioEngine';
import PlaybackController from '../../src/services/PlaybackController';

const RATE = PROJECT_RATE;
const FPS = 25;
const SECONDS = 66;
/** A flash and a beep every ten seconds, from 1 s */
const MARKS = [1, 11, 21, 31, 41, 51, 61];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The video: black, one white frame at each mark */
const makeVideo = async () => {
  const canvas = new OffscreenCanvas(32, 32);
  const context = canvas.getContext('2d');
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  const source = new CanvasSource(canvas, { codec: 'vp9', quality: new Quality('low') });
  output.addVideoTrack(source, { frameRate: FPS });
  await output.start();
  for (let frame = 0; frame < SECONDS * FPS; frame++) {
    const flash = MARKS.some(mark => Math.round(mark * FPS) === frame);
    context.fillStyle = flash ? '#fff' : '#000';
    context.fillRect(0, 0, 32, 32);
    await source.add(frame / FPS, 1 / FPS);
  }
  await output.finalize();
  return new Blob([output.target.buffer], { type: 'video/webm' });
};

/** The audio: silence, a 20 ms beep at 1 kHz at each mark */
const beeps = new AudioBuffer({ length: SECONDS * RATE, numberOfChannels: 1, sampleRate: RATE });
MARKS.forEach(mark => {
  const data = beeps.getChannelData(0);
  for (let i = 0; i < RATE / 50; i++) {
    data[Math.round(mark * RATE) + i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / RATE);
  }
});
const engine = audioEngine;

describe('audio/video sync', () => {
  it('measures the beep against the flash at the start, after a seek and after a minute', async () => {
    await userEvent.click(document.body);
    const video = document.createElement('video');
    video.muted = true;
    video.src = URL.createObjectURL(await makeVideo());
    document.body.append(video);
    await new Promise(resolve => (video.oncanplay = resolve));

    // The beeps as a library file of this device, the video registered as VideoPresenter does
    // Only this test's project is replaced, its files with it: other test files use the same origin
    await storeLibrary('av-sync', { 'beeps.wav': beeps });
    MasterClock.registerVideo(video);
    PlaybackController.registerVideo({
      hasVideo: () => true,
      isPlaying: () => !video.paused,
      play: () => video.play(),
      stop: time => {
        video.pause();
        video.currentTime = time;
      },
      setCurrentTime: time => (video.currentTime = time)
    });
    PlaybackController.init(SECONDS);
    PlaybackController.startLoop();

    /** The beeps, Master's limiter on or off */
    const project = limited => ({
      version: PROJECT_VERSION,
      video: null,
      bpm: 120,
      rows: [{ id: 'r' }],
      buses: [
        {
          ...createMaster(),
          inserts: createMaster().inserts.map(insert =>
            insert.type === 'limiter' ? { ...insert, on: limited } : insert
          )
        }
      ],
      clips: {
        beeps: createClip({
          id: 'beeps',
          rowId: 'r',
          audioId: 'beeps.wav',
          source: { start: 0, end: SECONDS }
        })
      },
      markers: []
    });
    engine.setMix(mix(project(false)));
    await wait(300);

    /** Wall-clock times the flash frames were to be shown, by mark */
    const shown = new Map();
    const onFrame = (_, metadata) => {
      const mark = MARKS.find(at => Math.abs(metadata.mediaTime - at) < 0.5 / FPS);
      if (mark !== undefined && !shown.has(mark)) shown.set(mark, metadata.expectedDisplayTime);
      video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);

    const capture = engine.tap('master', 'capture');

    /** Wall-clock times the beeps were heard, by mark, from a recording and its timestamps */
    const heard = new Map();
    const listen = async seconds => {
      await capture.start();
      await wait(seconds * 1000);
      const recording = await capture.stop();
      const stamp = recording.outputTimestamp;
      let inBeep = false;
      recording.blocks.forEach(block => {
        const left = block.channels[0];
        const loud = left?.some(value => Math.abs(value) > 0.05) ?? false;
        if (loud && !inBeep) {
          const onset = left.findIndex(value => Math.abs(value) > 0.05);
          const contextTime = (block.frame + onset) / RATE;
          const timeline =
            (recording.timelineFrame + (block.frame - recording.blocks[0].frame) + onset) / RATE;
          const mark = MARKS.find(at => Math.abs(timeline - at) < 0.1);
          if (mark !== undefined && !heard.has(mark)) {
            heard.set(mark, stamp.performanceTime + (contextTime - stamp.contextTime) * 1000);
          }
        }
        inBeep = loud;
      });
    };

    /** Through the app's transport */
    const play = from => {
      PlaybackController.moveFromPlayer(from);
      PlaybackController.play();
    };
    const pause = () => PlaybackController.pause();

    // At the start
    play(0);
    await listen(2);
    pause();

    // After a seek
    play(10.5);
    await listen(1.5);
    pause();

    // After a minute of playback
    play(0);
    await wait(58000);
    await listen(5);
    pause();

    const offsetsNow = () =>
      MARKS.filter(mark => heard.has(mark) && shown.has(mark)).map(mark => ({
        mark,
        audioAfterVideoMs: heard.get(mark) - shown.get(mark)
      }));
    const offsets = offsetsNow();

    // Master's limiter on: what plays comes its latency later, and the picture with it
    shown.clear();
    heard.clear();
    engine.setMix(mix(project(true)));
    await wait(300);
    play(0);
    await listen(2);
    pause();
    play(10.5);
    await listen(1.5);
    pause();
    const limited = offsetsNow();
    const latency = engine.status.get().latency;
    const mean = list =>
      list.reduce((sum, { audioAfterVideoMs }) => sum + audioAfterVideoMs, 0) / list.length;
    const early = offsets.filter(({ mark }) => mark <= 11);

    await commands.writeFile(
      '.visual/measures/av-sync.json',
      JSON.stringify(
        {
          offsets,
          limited,
          latencyFrames: latency,
          heard: [...heard.keys()],
          shown: [...shown.keys()]
        },
        null,
        2
      )
    );
    expect(offsets.length).toBeGreaterThan(0);
    expect(latency).toBe(256);
    expect(limited.length).toBeGreaterThan(0);
    // The same offset to a video frame (the flash's own precision): headless, the two differ by
    // ±11 ms from run to run, either way, with no shift of their own
    expect(Math.abs(mean(limited) - mean(early))).toBeLessThan(1000 / FPS);
  }, 120000);
});
