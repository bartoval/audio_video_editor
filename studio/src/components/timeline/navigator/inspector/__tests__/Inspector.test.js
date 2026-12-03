import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent } from '@testing-library/dom';
import { Inspector } from '../index.js';
import * as EventService from '../../../../../services/EventService';
import { EVENT, LABEL } from '../../../../../config/constants';
import { project } from '../../../../../project';
import { createEq } from '../../../../../project/eq';

// Edits are commands to the project store: the tests read what was sent
vi.mock('../../../../../services/local/LocalMedia', () => ({
  audioRecord: vi.fn(async () => ({ metadata: { name: 'take 3', filename: 'take 3.wav' } }))
}));
vi.mock('../../../../../project', () => ({
  project: {
    execute: vi.fn(() => ({ ok: true })),
    transaction: vi.fn((_label, change) => {
      change();
      return { ok: true };
    })
  }
}));
const sent = () => project.execute.mock.calls.map(([command]) => command);

// Web Audio is not in happy-dom: a context whose clock the tests move
class MockBufferSource {
  buffer = null;
  onended = null;
  start = vi.fn();
  stop = vi.fn();
  connect() {
    return this;
  }
  disconnect() {}
}

class MockAudioContext {
  static last = null;
  state = 'running';
  currentTime = 0;
  destination = {};
  sources = [];

  constructor() {
    MockAudioContext.last = this;
  }

  createBufferSource() {
    const source = new MockBufferSource();
    this.sources.push(source);
    return source;
  }

  // The clip's EQ, volume and pan: gains, filters, a panner and the analyser of its spectrum
  createGain() {
    return { gain: { value: 1, setTargetAtTime() {} }, connect() {}, disconnect() {} };
  }

  createStereoPanner() {
    this.panner = { pan: { value: 0, setTargetAtTime() {} }, connect() {}, disconnect() {} };
    return this.panner;
  }

  createAnalyser() {
    return {
      frequencyBinCount: 1024,
      getFloatFrequencyData() {},
      connect() {},
      disconnect() {}
    };
  }

  createBiquadFilter() {
    const param = () => ({ value: 0, setTargetAtTime() {} });
    return { frequency: param(), gain: param(), Q: param(), connect() {}, disconnect() {} };
  }

  resume() {
    return Promise.resolve();
  }

  close() {
    return Promise.resolve();
  }
}

globalThis.AudioContext = MockAudioContext;

describe('Inspector', () => {
  let $container;
  let inspector;

  // Mock zone whose blob is the clip's audio: a decoded buffer and its waveform
  const createMockZone = (overrides = {}) => {
    const clipBuffer = { duration: overrides.bufferDuration ?? 20 };
    const decoded = overrides.decoded ?? Promise.resolve(clipBuffer);

    return {
      getId: () => 'clip-1',
      preview: vi.fn(),
      revert: vi.fn(),
      blob: {
        idTrack: 'track-123',
        clipBuffer,
        buffer: { get: () => decoded },
        waveformSource: vi.fn(() => ({
          duration: clipBuffer.duration,
          read: ({ columns }) => new Float32Array(columns * 2)
        })),
        getDerivedId: vi.fn().mockReturnValue(overrides.derivedId ?? null),
        getStartTime: vi.fn().mockReturnValue(overrides.startTime ?? 10),
        getEndTime: vi.fn().mockReturnValue(overrides.endTime ?? 30)
      },
      getStart: vi.fn().mockReturnValue(overrides.timelineStart ?? 0),
      getEnd: vi.fn().mockReturnValue(overrides.timelineEnd ?? 60),
      getDuration: vi.fn().mockReturnValue(overrides.duration ?? 20),
      getLabel: vi.fn().mockReturnValue(overrides.label ?? 'Test Track'),
      getSpeed: vi.fn().mockReturnValue(overrides.speed ?? 1),
      getGain: vi.fn().mockReturnValue(overrides.gain ?? 1),
      getPitch: vi.fn().mockReturnValue(overrides.pitch ?? 0),
      setSpeed: vi.fn(),
      setGain: vi.fn(),
      setPitch: vi.fn(),
      ...overrides
    };
  };

  beforeEach(() => {
    MockAudioContext.last = null;
    $container = document.createElement('div');
    document.body.appendChild($container);
  });

  afterEach(() => {
    if (inspector) {
      inspector.destroy();
      inspector = null;
    }
    document.querySelectorAll('.inspector-panel').forEach(el => el.remove());
    if ($container?.parentNode) {
      document.body.removeChild($container);
    }
    vi.restoreAllMocks();
    project.execute.mockClear();
    project.transaction.mockClear();
  });

  describe('initialization', () => {
    it('renders inspector panel to body', () => {
      inspector = new Inspector($container);

      const $panel = document.querySelector('.inspector-panel');
      expect($panel).toBeTruthy();
    });

    it('panel is hidden by default', () => {
      inspector = new Inspector($container);

      const $panel = document.querySelector('.inspector-panel');
      expect($panel.classList.contains('open')).toBe(false);
    });

    it('renders header with close button', () => {
      inspector = new Inspector($container);

      const $header = document.querySelector('.inspector-header');
      const $closeBtn = $header.querySelector('.inspector-close');

      expect($header).toBeTruthy();
      expect($closeBtn).toBeTruthy();
    });

    it('renders pitch, speed and volume controls', () => {
      inspector = new Inspector($container);

      const $pitch = document.querySelector('[data-ref="pitch"]');
      const $speed = document.querySelector('[data-ref="speed"]');
      const $gain = document.querySelector('[data-ref="gain"]');

      expect($pitch).toBeTruthy();
      expect($speed).toBeTruthy();
      expect($gain).toBeTruthy();
    });

    it('controls are disabled by default', () => {
      inspector = new Inspector($container);

      const $pitch = document.querySelector('[data-ref="pitch"]');
      const $speed = document.querySelector('[data-ref="speed"]');
      const $gain = document.querySelector('[data-ref="gain"]');
      const $playBtn = document.querySelector('[data-ref="playBtn"]');

      expect($pitch.disabled).toBe(true);
      expect($speed.disabled).toBe(true);
      expect($gain.disabled).toBe(true);
      expect($playBtn.disabled).toBe(true);
    });
  });

  describe('open/close', () => {
    beforeEach(() => {
      inspector = new Inspector($container);
    });

    it('open() adds open class', () => {
      inspector.open();

      const $panel = document.querySelector('.inspector-panel');
      expect($panel.classList.contains('open')).toBe(true);
    });

    it('close() removes open class', () => {
      inspector.open();
      inspector.close();

      const $panel = document.querySelector('.inspector-panel');
      expect($panel.classList.contains('open')).toBe(false);
    });

    it('toggle() opens when closed', () => {
      inspector.toggle();

      expect(inspector.isOpen()).toBe(true);
    });

    it('toggle() closes when open', () => {
      inspector.open();
      inspector.toggle();

      expect(inspector.isOpen()).toBe(false);
    });

    it('close button closes panel', () => {
      inspector.open();

      const $closeBtn = document.querySelector('.inspector-close');
      fireEvent.click($closeBtn);

      expect(inspector.isOpen()).toBe(false);
    });

    it('isOpen() returns correct state', () => {
      expect(inspector.isOpen()).toBe(false);

      inspector.open();
      expect(inspector.isOpen()).toBe(true);

      inspector.close();
      expect(inspector.isOpen()).toBe(false);
    });
  });

  describe('zone selection', () => {
    beforeEach(() => {
      inspector = new Inspector($container);
    });

    it('enables controls when zone is selected', () => {
      const mockZone = createMockZone();
      const mockContainer = { getSelected: () => mockZone };

      inspector.set(mockContainer);

      const $pitch = document.querySelector('[data-ref="pitch"]');
      const $speed = document.querySelector('[data-ref="speed"]');
      const $gain = document.querySelector('[data-ref="gain"]');
      const $playBtn = document.querySelector('[data-ref="playBtn"]');

      expect($pitch.disabled).toBe(false);
      expect($speed.disabled).toBe(false);
      expect($gain.disabled).toBe(false);
      expect($playBtn.disabled).toBe(false);
    });

    it('re-renders the audio once, when the speed slider is released', () => {
      const mockZone = createMockZone();
      inspector.set({ getSelected: () => mockZone });
      const $speed = document.querySelector('[data-ref="speed"]');
      const $label = document.querySelector('[data-ref="speedValue"]');

      // Dragging: many input events only move the label
      for (const value of ['110', '120', '130', '140', '150']) {
        $speed.value = value;
        $speed.dispatchEvent(new Event('input', { bubbles: true }));
      }

      expect($label.textContent).toBe('150%');
      expect(mockZone.preview).not.toHaveBeenCalled();

      // Release: one stretch heard, at the final value (150% speed = 1/1.5 stretch)
      $speed.dispatchEvent(new Event('change', { bubbles: true }));

      expect(mockZone.preview.mock.calls).toEqual([[{ stretch: 1 / 1.5 }]]);
      expect(project.execute).not.toHaveBeenCalled();
    });

    it('disables controls when no zone selected', () => {
      const mockContainer = { getSelected: () => null };

      inspector.set(mockContainer);

      const $pitch = document.querySelector('[data-ref="pitch"]');
      expect($pitch.disabled).toBe(true);
    });

    it('displays zone properties', () => {
      // Note: getSpeed returns stretch factor, UI shows playback speed (inverted)
      // stretch=0.8 means playback at 125%, stretch=1.5 means playback at 67%
      const mockZone = createMockZone({
        pitch: 3,
        speed: 0.8, // stretch factor: 1/0.8 = 125% playback speed
        gain: 0.8
      });
      const mockContainer = { getSelected: () => mockZone };

      inspector.set(mockContainer);

      const $pitch = document.querySelector('[data-ref="pitch"]');
      const $speed = document.querySelector('[data-ref="speed"]');
      const $gain = document.querySelector('[data-ref="gain"]');
      const $pitchValue = document.querySelector('[data-ref="pitchValue"]');
      const $speedValue = document.querySelector('[data-ref="speedValue"]');
      const $gainValue = document.querySelector('[data-ref="gainValue"]');

      expect($pitch.value).toBe('3');
      expect($pitchValue.textContent).toBe('3');
      expect($speed.value).toBe('125'); // 1/0.8 * 100 = 125
      expect($speedValue.textContent).toBe('125%');
      expect($gain.value).toBe('80');
      expect($gainValue.textContent).toBe('80%');
    });

    it('says which clip it edits, and the part of which library file it plays', async () => {
      const $name = () => document.querySelector('[data-ref="clipName"]').textContent;
      const $source = () => document.querySelector('[data-ref="clipSource"]').textContent;
      expect($name()).toBe(LABEL.INSPECTOR_NO_CLIP);

      const mockZone = createMockZone({
        label: 'Voice',
        getClip: () => ({ audioId: 'take-3', source: { start: 10, end: 30 } })
      });
      inspector.set({ getSelected: () => mockZone });

      expect($name()).toBe('Voice');
      // The file's name arrives once read from the library
      await vi.waitFor(() => expect($source()).toBe('take 3.wav · 00:10.000–00:30.000'));
    });

    it('keeps the details in place without a selection, empty', () => {
      const mockContainer = { getSelected: () => null };

      inspector.set(mockContainer);

      const $trackInfo = document.querySelector('[data-ref="trackInfo"]');
      expect($trackInfo.querySelectorAll('.inspector-info-row')).toHaveLength(3);
      expect($trackInfo.textContent).toContain('—');
    });
  });

  describe('controls interaction', () => {
    let mockZone;

    beforeEach(() => {
      inspector = new Inspector($container);
      mockZone = createMockZone();
      const mockContainer = { getSelected: () => mockZone };
      inspector.set(mockContainer);
    });

    // Cancel and Apply changes are always there, enabled only with changes to keep
    const canApply = () => {
      const $apply = document.querySelector('[data-ref="applyBtn"]');
      const $cancel = document.querySelector('[data-ref="cancelBtn"]');
      expect(document.querySelector('[data-ref="actions"]').hidden).toBe(false);
      expect($cancel.disabled).toBe($apply.disabled);
      return !$apply.disabled;
    };
    const apply = () => document.querySelector('[data-ref="applyBtn"]').click();

    it('hears a change on the clip, and keeps nothing until Apply changes', () => {
      const $pitch = document.querySelector('[data-ref="pitch"]');
      expect(canApply()).toBe(false);

      fireEvent.input($pitch, { target: { value: '5' } });
      fireEvent.change($pitch, { target: { value: '5' } });

      expect(mockZone.preview).toHaveBeenCalledWith({ pitch: 5 });
      expect(project.execute).not.toHaveBeenCalled();
      expect(canApply()).toBe(true);

      apply();
      expect(sent()).toEqual([{ type: 'clip.setPitch', clipId: 'clip-1', pitch: 5 }]);
      expect(mockZone.revert).toHaveBeenCalled();
      expect(canApply()).toBe(false);
    });

    it('keeps every change of the draft in one undo step', () => {
      fireEvent.change(document.querySelector('[data-ref="speed"]'), { target: { value: '120' } });
      fireEvent.input(document.querySelector('[data-ref="gain"]'), { target: { value: '80' } });
      fireEvent.change(document.querySelector('[data-ref="pan"]'), { target: { value: '-50' } });
      apply();

      expect(project.transaction).toHaveBeenCalledTimes(1);
      // Slider value 120 = 120% playback speed: stretch factor 1/1.2
      expect(sent()).toEqual([
        { type: 'clip.setStretch', clipId: 'clip-1', stretch: 1 / 1.2 },
        { type: 'clip.setGain', clipId: 'clip-1', gain: 0.8 },
        { type: 'clip.setPan', clipId: 'clip-1', pan: -0.5 }
      ]);
    });

    it("keeps the clip's EQ in the draft, until Apply changes", () => {
      // A clip without an EQ shows a flat one: bypassing it gives the clip one
      const bypassed = { ...createEq(), on: false };
      document.querySelector('.eq [data-ref="bypass"]').click();

      expect(mockZone.preview).toHaveBeenLastCalledWith({ eq: bypassed });
      expect(project.execute).not.toHaveBeenCalled();

      apply();
      expect(sent()).toEqual([{ type: 'clip.setEq', clipId: 'clip-1', eq: bypassed }]);
    });

    it('drops the draft on Cancel, and when another clip is chosen', () => {
      fireEvent.input(document.querySelector('[data-ref="gain"]'), { target: { value: '80' } });
      document.querySelector('[data-ref="cancelBtn"]').click();

      expect(mockZone.revert).toHaveBeenCalledTimes(1);
      expect(canApply()).toBe(false);
      expect(document.querySelector('[data-ref="gainValue"]').textContent).toBe('100%');

      fireEvent.input(document.querySelector('[data-ref="gain"]'), { target: { value: '60' } });
      inspector.set({ getSelected: () => createMockZone() });

      expect(mockZone.revert).toHaveBeenCalledTimes(2);
      expect(project.execute).not.toHaveBeenCalled();
    });

    it('keeps a draft the project refuses, to change or cancel', () => {
      project.transaction.mockReturnValueOnce({
        ok: false,
        error: 'clip.setPan: pan must be -1 to 1'
      });
      fireEvent.change(document.querySelector('[data-ref="pan"]'), { target: { value: '50' } });
      apply();

      expect(mockZone.revert).not.toHaveBeenCalled();
      expect(canApply()).toBe(true);
    });

    it('displays pitch value', () => {
      const $pitch = document.querySelector('[data-ref="pitch"]');
      const $pitchValue = document.querySelector('[data-ref="pitchValue"]');

      fireEvent.input($pitch, { target: { value: '-3' } });

      expect($pitchValue.textContent).toBe('-3');
    });

    it('displays speed as percentage', () => {
      const $speed = document.querySelector('[data-ref="speed"]');
      const $speedValue = document.querySelector('[data-ref="speedValue"]');

      fireEvent.input($speed, { target: { value: '75' } });

      expect($speedValue.textContent).toBe('75%');
    });

    it('displays gain as percentage', () => {
      const $gain = document.querySelector('[data-ref="gain"]');
      const $gainValue = document.querySelector('[data-ref="gainValue"]');

      // Gain slider range is 0-100
      fireEvent.input($gain, { target: { value: '75' } });

      expect($gainValue.textContent).toBe('75%');
    });
  });

  describe('preview', () => {
    let zone;
    const $playBtn = () => document.querySelector('[data-ref="playBtn"]');
    const $waveform = () => document.querySelector('.inspector-waveform-container .waveform');
    const sources = () => MockAudioContext.last?.sources ?? [];
    const iconOf = () => $playBtn().querySelector('i').className;
    const play = async () => {
      const count = sources().length;
      fireEvent.click($playBtn());
      await vi.waitFor(() => expect(sources().length).toBe(count + 1));
      return sources().at(-1);
    };

    beforeEach(() => {
      inspector = new Inspector($container);
      inspector.open();
      zone = createMockZone();
      inspector.set({ getSelected: () => zone });
    });

    it("plays the clip's own audio from its start", async () => {
      const source = await play();

      expect(source.buffer).toBe(zone.blob.clipBuffer);
      expect(source.start).toHaveBeenCalledWith(0, 0);
      expect(iconOf()).toContain('pause');
    });

    it("plays at the clip's pan, the draft's over the project's", async () => {
      zone.getPan = () => -0.3;
      inspector.set({ getSelected: () => zone });
      await play();
      expect(MockAudioContext.last.panner.pan.value).toBe(-0.3);

      const setTarget = vi.spyOn(MockAudioContext.last.panner.pan, 'setTargetAtTime');
      fireEvent.input(document.querySelector('[data-ref="pan"]'), { target: { value: '50' } });
      expect(setTarget.mock.lastCall[0]).toBe(0.5);
    });

    it("draws the clip's audio as a seekable waveform", () => {
      expect(zone.blob.waveformSource).toHaveBeenCalled();
      expect($waveform().getAttribute('role')).toBe('slider');
    });

    it('updates when the selected clip finishes rendering, with no other change', () => {
      const $info = () => document.querySelector('[data-ref="trackInfo"]').textContent;
      zone.getDuration.mockReturnValue(13);

      EventService.emitLocal(EVENT.CLIP_AUDIO_CHANGED, { clip: createMockZone() });
      expect($info()).not.toContain('00:13');

      EventService.emitLocal(EVENT.CLIP_AUDIO_CHANGED, { clip: zone });
      expect($info()).toContain('00:13');
    });

    it('pausing keeps the position and playing resumes from it', async () => {
      const first = await play();
      MockAudioContext.last.currentTime = 4;

      fireEvent.click($playBtn());
      expect(first.stop).toHaveBeenCalled();
      expect(iconOf()).toContain('play');

      const second = await play();
      expect(second.start).toHaveBeenCalledWith(0, 4);
    });

    it('seeking on the waveform moves the preview position', async () => {
      // One arrow step is 1/20 of the clip: 1s of 20s
      fireEvent.keyDown($waveform(), { key: 'ArrowRight' });
      expect($waveform().getAttribute('aria-valuenow')).toBe('1');

      const source = await play();
      expect(source.start).toHaveBeenCalledWith(0, 1);
    });

    it('returns to the start when the clip ends', async () => {
      const first = await play();
      MockAudioContext.last.currentTime = 20;
      first.onended();

      expect(iconOf()).toContain('play');

      const second = await play();
      expect(second.start).toHaveBeenCalledWith(0, 0);
    });

    it('stops when another clip is selected', async () => {
      const source = await play();

      inspector.set({ getSelected: () => createMockZone({ label: 'Other' }) });

      expect(source.stop).toHaveBeenCalled();
      expect(iconOf()).toContain('play');
    });

    it('stops on close', async () => {
      const source = await play();

      inspector.close();

      expect(source.stop).toHaveBeenCalled();
    });

    it('stops when a speed change re-renders the audio', async () => {
      const source = await play();
      const $speed = document.querySelector('[data-ref="speed"]');

      fireEvent.change($speed, { target: { value: '120' } });

      expect(source.stop).toHaveBeenCalled();
      expect(iconOf()).toContain('play');
    });

    it('never starts a clip deselected while its audio was decoding', async () => {
      let resolve;
      const slow = createMockZone({ decoded: new Promise(done => (resolve = done)) });
      inspector.set({ getSelected: () => slow });

      fireEvent.click($playBtn());
      inspector.set({ getSelected: () => zone });
      resolve(slow.blob.clipBuffer);
      await new Promise(done => setTimeout(done, 0));

      expect(sources()).toHaveLength(0);
    });
  });

  describe('edge cases', () => {
    it('handles zone without blob', () => {
      inspector = new Inspector($container);

      const mockZone = createMockZone();
      mockZone.blob = null;
      inspector.set({ getSelected: () => mockZone });

      const $playBtn = document.querySelector('[data-ref="playBtn"]');
      expect(() => fireEvent.click($playBtn)).not.toThrow();
    });

    it('handles null container', () => {
      inspector = new Inspector($container);

      expect(() => inspector.set(null)).not.toThrow();

      const $pitch = document.querySelector('[data-ref="pitch"]');
      expect($pitch.disabled).toBe(true);
    });
  });
});
