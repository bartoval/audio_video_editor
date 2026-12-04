import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent } from '@testing-library/dom';
import { Inspector } from '../index.js';
import * as EventService from '../../../../../services/EventService';
import { EVENT, LABEL } from '../../../../../config/constants';
import { project } from '../../../../../project';
import audioEngine from '../../../../../services/audioEngine';
import { createEq } from '../../../../../project/eq';
import { COMPRESSOR_FIELDS, createCompressor, createGate } from '../../../../../project/dynamics';
import { POSITIONS, fieldRow } from '../../dynamics/dynamicsRows';

// Edits are commands to the project store: the tests read what was sent
vi.mock('../../../../../services/local/LocalMedia', () => ({
  audioRecord: vi.fn(async () => ({ metadata: { name: 'take 3', filename: 'take 3.wav' } }))
}));
vi.mock('../../../../../project', async () => ({
  project: {
    execute: vi.fn(() => ({ ok: true })),
    transaction: vi.fn((_label, change) => {
      change();
      return { ok: true };
    }),
    getProject: vi.fn(() => ({ rows: [{ id: 'row-a' }, { id: 'row-b' }], clips: {} }))
  },
  selectors: await vi.importActual('../../../../../project/selectors')
}));
const sent = () => project.execute.mock.calls.map(([command]) => command);

// The engine's audition: each one records where it started, and its clock is moved by the test
const engine = vi.hoisted(() => ({ auditions: [], gate: null, master: null, listeners: [] }));
vi.mock('../../../../../services/audioEngine', () => ({
  default: {
    audition: vi.fn(async (clipId, { from = 0, onEnded } = {}) => {
      await engine.gate;
      const audition = { clipId, from, time: from, onEnded, stop: vi.fn() };
      audition.currentTime = () => audition.time;
      engine.auditions.push(audition);
      return audition;
    }),
    tap: vi.fn(() => ({ read: () => engine.master })),
    compare: vi.fn(),
    hear: vi.fn(),
    status: {
      get: () => ({ clips: {} }),
      subscribe: vi.fn(listener => {
        engine.listeners.push(listener);
        return () => {};
      })
    }
  }
}));

describe('Inspector', () => {
  let $container;
  let inspector;

  // Mock zone with the clip's audio in the engine: its waveform and its state
  const createMockZone = (overrides = {}) => {
    const audio = {
      waveform: {
        duration: overrides.bufferDuration ?? 20,
        read: ({ columns }) => new Float32Array(columns * 2)
      },
      status: () => ({ state: 'ready', version: 1 })
    };

    return {
      getId: () => 'clip-1',
      preview: vi.fn(),
      revert: vi.fn(),
      getAudio: vi.fn(() => audio),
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
    engine.auditions.length = 0;
    engine.gate = null;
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

  describe('clip hue', () => {
    it("shows the clip's waveform in the hue of its row", () => {
      inspector = new Inspector($container);
      inspector.open();
      inspector.set({
        getSelected: () =>
          createMockZone({
            getClip: () => ({ rowId: 'row-b', audioId: 'take-3', source: { start: 0, end: 20 } })
          })
      });

      const $panel = /** @type {HTMLElement} */ (document.querySelector('.inspector-panel'));
      expect($panel.style.getPropertyValue('--clip-hue')).toBe('var(--track-hue-2)');
      expect(
        document
          .querySelector('.inspector-waveform-container')
          .classList.contains('surface--tinted')
      ).toBe(true);
    });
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
      expect($pitchValue.textContent).toBe('+3 st');
      expect($speed.value).toBe('125'); // 1/0.8 * 100 = 125
      expect($speedValue.textContent).toBe('125%');
      // The project's 0.8 in half decibels
      expect($gain.value).toBe('-2');
      expect($gainValue.textContent).toBe('−2.0 dB');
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

    it('shows the fades in one line, a row that opens their fields', () => {
      const $toggle = document.querySelector('[data-ref="fadesToggle"]');
      const $summary = document.querySelector('[data-ref="fadesSummary"]');
      inspector.set({ getSelected: () => null });
      expect($toggle.disabled).toBe(true);

      const zone = createMockZone({
        getFades: () => ({ fadeIn: 0.5, fadeOut: 1.2, fadeInCurve: 'log', fadeOutCurve: 'linear' })
      });
      inspector.set({ getSelected: () => zone });

      expect($summary.textContent).toBe('in 0.5 s smooth · out 1.2 s linear');
      expect(document.querySelector('[data-ref="fades"]').hidden).toBe(true);

      $toggle.click();
      expect($toggle.getAttribute('aria-expanded')).toBe('true');
      expect(document.querySelector('[data-ref="fades"]').hidden).toBe(false);
      expect(document.querySelector('[data-ref="fadeIn"]').value).toBe('0.5');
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
      fireEvent.input(document.querySelector('[data-ref="gain"]'), { target: { value: '-6' } });
      fireEvent.change(document.querySelector('[data-ref="pan"]'), { target: { value: '-50' } });
      apply();

      expect(project.transaction).toHaveBeenCalledTimes(1);
      // Slider value 120 = 120% playback speed: stretch factor 1/1.2
      expect(sent()).toEqual([
        { type: 'clip.setStretch', clipId: 'clip-1', stretch: 1 / 1.2 },
        { type: 'clip.setGain', clipId: 'clip-1', gain: 0.5012 },
        { type: 'clip.setPan', clipId: 'clip-1', pan: -0.5 }
      ]);
    });

    it("keeps the clip's EQ in the draft, until Apply changes", () => {
      // A clip without an EQ shows a flat one: bypassing it gives the clip one
      const bypassed = { ...createEq(), on: false };
      document.querySelector('.eq [data-ref="on"]').click();

      expect(mockZone.preview).toHaveBeenLastCalledWith({ eq: bypassed });
      expect(project.execute).not.toHaveBeenCalled();
      // Its slot says it changed, and the footer counts it
      expect(document.querySelector('.eq [data-ref="changed"]').hidden).toBe(false);
      expect(document.querySelector('[data-ref="changes"]').textContent).toBe(
        LABEL.INSPECTOR_CHANGES(1)
      );

      apply();
      expect(sent()).toEqual([{ type: 'clip.setEq', clipId: 'clip-1', eq: bypassed }]);
    });

    it('marks each changed setting and counts the changes; one brought back is none', () => {
      const dot = field => document.querySelector(`[data-changed="${field}"]`);
      const $changes = document.querySelector('[data-ref="changes"]');
      expect($changes.textContent).toBe(LABEL.INSPECTOR_CHANGES(0));
      expect(dot('pitch').hidden).toBe(true);

      fireEvent.change(document.querySelector('[data-ref="pitch"]'), { target: { value: '5' } });
      fireEvent.change(document.querySelector('[data-ref="pan"]'), { target: { value: '20' } });
      fireEvent.change(document.querySelector('[data-ref="fadeIn"]'), { target: { value: '1' } });

      expect(dot('pitch').hidden).toBe(false);
      expect(dot('pan').hidden).toBe(false);
      expect(dot('fadeIn').hidden).toBe(false);
      expect(dot('fades').hidden).toBe(false);
      expect(dot('gain').hidden).toBe(true);
      expect($changes.textContent).toBe(LABEL.INSPECTOR_CHANGES(3));

      // Back where the project has them: nothing to apply
      fireEvent.change(document.querySelector('[data-ref="pitch"]'), { target: { value: '0' } });
      fireEvent.change(document.querySelector('[data-ref="pan"]'), { target: { value: '0' } });
      fireEvent.change(document.querySelector('[data-ref="fadeIn"]'), { target: { value: '0' } });

      expect(dot('pitch').hidden).toBe(true);
      expect($changes.textContent).toBe(LABEL.INSPECTOR_CHANGES(0));
      expect(canApply()).toBe(false);
    });

    it('compares Before and After: the clip as applied, then with the changes', () => {
      const tab = id => document.querySelector(`.inspector-hear [data-tab="${id}"]`);
      const $hearing = () => document.querySelector('[data-ref="hearing"]').textContent;
      // Nothing changed: the two sound the same
      expect(tab('before').disabled).toBe(true);
      expect($hearing()).toBe(LABEL.INSPECTOR_HEARING_CLIP);

      fireEvent.input(document.querySelector('[data-ref="gain"]'), { target: { value: '-6' } });
      expect(tab('before').disabled).toBe(false);
      expect($hearing()).toBe(LABEL.INSPECTOR_HEARING_AFTER);

      // From the first change the engine plays both versions of the clip
      expect(audioEngine.compare).toHaveBeenLastCalledWith(mockZone.getId());

      tab('before').click();
      expect(audioEngine.hear).toHaveBeenLastCalledWith('before');
      expect(mockZone.revert).not.toHaveBeenCalled();
      expect($hearing()).toBe(LABEL.INSPECTOR_HEARING_BEFORE);
      // The draft stays, to hear again or apply
      expect(document.querySelector('[data-ref="gainValue"]').textContent).toBe('−6.0 dB');
      expect(canApply()).toBe(true);

      tab('after').click();
      expect(audioEngine.hear).toHaveBeenLastCalledWith('after');
      expect(tab('after').getAttribute('aria-selected')).toBe('true');

      // A change while hearing Before: back to After
      tab('before').click();
      fireEvent.change(document.querySelector('[data-ref="pan"]'), { target: { value: '-50' } });
      expect(mockZone.preview).toHaveBeenLastCalledWith({ pan: -0.5 });
      expect(audioEngine.hear).toHaveBeenLastCalledWith('after');
      expect(tab('after').getAttribute('aria-selected')).toBe('true');
      expect($hearing()).toBe(LABEL.INSPECTOR_HEARING_AFTER);
    });

    it("shows Match loudness's offset after what is heard, for the compared clip only", () => {
      const $hearing = () => document.querySelector('[data-ref="hearing"]').textContent;
      fireEvent.input(document.querySelector('[data-ref="gain"]'), { target: { value: '6' } });
      const report = loudness =>
        engine.listeners.forEach(listener =>
          listener({
            clips: {},
            compare: { clipId: mockZone.getId(), hearing: 'after', match: true, loudness }
          })
        );

      report({ state: 'pending', down: null, db: 0, before: null, after: null });
      expect($hearing()).toBe(
        `${LABEL.INSPECTOR_HEARING_AFTER} · ${LABEL.INSPECTOR_MATCH_PENDING}`
      );
      report({ state: 'ready', down: 'after', db: -6.02, before: -20, after: -13.98 });
      expect($hearing()).toBe(`${LABEL.INSPECTOR_HEARING_AFTER} · After −6.0 dB to match`);
      // Another clip compared, or none: no line
      engine.listeners.forEach(listener => listener({ clips: {}, compare: null }));
      expect($hearing()).toBe(LABEL.INSPECTOR_HEARING_AFTER);
    });

    it('drops the draft on Cancel, and when another clip is chosen', () => {
      fireEvent.input(document.querySelector('[data-ref="gain"]'), { target: { value: '-6' } });
      document.querySelector('[data-ref="cancelBtn"]').click();

      expect(mockZone.revert).toHaveBeenCalledTimes(1);
      // The compare ends: one voice again
      expect(audioEngine.compare).toHaveBeenLastCalledWith(null);
      expect(canApply()).toBe(false);
      expect(document.querySelector('[data-ref="gainValue"]').textContent).toBe('0.0 dB');

      fireEvent.input(document.querySelector('[data-ref="gain"]'), { target: { value: '-12' } });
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

    it('takes a typed value, the pan as it is shown', () => {
      fireEvent.click(document.querySelector('[data-ref="panValue"]'));
      const $entry = document.querySelector('.fader__entry');
      $entry.value = 'L20';
      fireEvent.keyDown($entry, { key: 'Enter' });

      expect(mockZone.preview).toHaveBeenLastCalledWith({ pan: -0.2 });
      expect(document.querySelector('[data-ref="panValue"]').textContent).toBe('L20');
      expect(canApply()).toBe(true);
    });

    it('displays pitch value', () => {
      const $pitch = document.querySelector('[data-ref="pitch"]');
      const $pitchValue = document.querySelector('[data-ref="pitchValue"]');

      fireEvent.input($pitch, { target: { value: '-3' } });

      expect($pitchValue.textContent).toBe('-3 st');
    });

    it('displays speed as percentage', () => {
      const $speed = document.querySelector('[data-ref="speed"]');
      const $speedValue = document.querySelector('[data-ref="speedValue"]');

      fireEvent.input($speed, { target: { value: '75' } });

      expect($speedValue.textContent).toBe('75%');
    });

    it('shows the volume in decibels, silence at the bottom', () => {
      const $gain = document.querySelector('[data-ref="gain"]');
      const $gainValue = document.querySelector('[data-ref="gainValue"]');

      fireEvent.input($gain, { target: { value: '-6.5' } });
      expect($gainValue.textContent).toBe('−6.5 dB');

      fireEvent.input($gain, { target: { value: '-60' } });
      expect($gainValue.textContent).toBe('−∞ dB');
      expect(mockZone.preview).toHaveBeenLastCalledWith({ gain: 0 });
    });
  });

  describe('dynamics', () => {
    let zone;
    const slot = type => document.querySelector(`.dynamics-slot--${type}`);
    const field = (type, name) => slot(type).querySelector(`[data-field="${name}"]`);
    const apply = () => document.querySelector('[data-ref="applyBtn"]').click();
    const DEESSER = { on: true, frequency: 6500, amount: 6 };

    beforeEach(() => {
      inspector = new Inspector($container);
      zone = createMockZone({
        getClip: () => ({
          audioId: 'take-3',
          source: { start: 0, end: 20 },
          gate: null,
          compressor: { ...createCompressor(), ratio: 4 },
          deesser: DEESSER
        })
      });
      inspector.set({ getSelected: () => zone });
    });

    it('shows a slot the clip lacks as off; switching it on keeps a new one in the draft', () => {
      expect(slot('gate').querySelector('[data-ref="on"]').checked).toBe(false);
      expect(slot('gate').querySelector('[data-ref="summary"]').textContent).toBe('Off');

      slot('gate').querySelector('[data-ref="on"]').click();
      expect(zone.preview).toHaveBeenLastCalledWith({ gate: createGate() });
      expect(slot('gate').querySelector('[data-ref="changed"]').hidden).toBe(false);
      expect(project.execute).not.toHaveBeenCalled();

      apply();
      expect(project.transaction).toHaveBeenCalledTimes(1);
      expect(sent()).toEqual([{ type: 'clip.setGate', clipId: 'clip-1', gate: createGate() }]);
    });

    it('sets a field from its table, heard at once, and marks it changed', () => {
      const threshold = fieldRow('threshold', COMPRESSOR_FIELDS.threshold);
      const $threshold = field('compressor', 'threshold');
      expect($threshold.max).toBe(String(POSITIONS));
      expect(slot('compressor').querySelector('[data-value="threshold"]').textContent).toBe(
        '−18 dB'
      );

      fireEvent.input($threshold, { target: { value: String(threshold.position(-30)) } });
      expect(zone.preview).toHaveBeenLastCalledWith({
        compressor: { ...createCompressor(), ratio: 4, threshold: -30 }
      });
      expect(slot('compressor').querySelector('[data-changed="threshold"]').hidden).toBe(false);
      expect(slot('compressor').querySelector('[data-changed="ratio"]').hidden).toBe(true);

      // Makeup is in sight, knee under Advanced
      expect(field('compressor', 'makeup').closest('details')).toBe(null);
      expect(field('compressor', 'knee').closest('details')).not.toBe(null);
      expect(field('gate', 'hold').closest('details')).not.toBe(null);
    });

    it('moves a field to its next value with each arrow key', () => {
      const $makeup = field('compressor', 'makeup');
      fireEvent.keyDown($makeup, { key: 'ArrowRight' });
      expect(zone.preview).toHaveBeenLastCalledWith({
        compressor: { ...createCompressor(), ratio: 4, makeup: 0.5 }
      });
      fireEvent.keyDown($makeup, { key: 'ArrowRight' });
      expect(slot('compressor').querySelector('[data-value="makeup"]').textContent).toBe('+1 dB');
      fireEvent.keyDown($makeup, { key: 'ArrowLeft' });
      expect(slot('compressor').querySelector('[data-value="makeup"]').textContent).toBe('+0.5 dB');
    });

    it('moves the compressor before the EQ, in the draft and in signal order', () => {
      const order = () =>
        Array.from(document.querySelector('.inspector-effects').children).map(
          $host => $host.dataset.ref
        );
      expect(order()).toEqual(['gate', 'eq', 'compressor', 'deesser']);

      slot('compressor').querySelector('[data-tab="beforeEq"]').click();
      expect(zone.preview).toHaveBeenLastCalledWith({
        compressor: { ...createCompressor(), ratio: 4, place: 'beforeEq' }
      });
      expect(order()).toEqual(['gate', 'compressor', 'eq', 'deesser']);

      document.querySelector('[data-ref="cancelBtn"]').click();
      expect(order()).toEqual(['gate', 'eq', 'compressor', 'deesser']);
    });

    it('takes a slot off the clip with Remove, and Cancel brings it back', () => {
      slot('deesser').querySelector('[data-ref="remove"]').click();
      expect(zone.preview).toHaveBeenLastCalledWith({ deesser: null });
      expect(slot('deesser').querySelector('[data-ref="on"]').checked).toBe(false);

      document.querySelector('[data-ref="cancelBtn"]').click();
      expect(zone.revert).toHaveBeenCalled();
      expect(slot('deesser').querySelector('[data-ref="on"]').checked).toBe(true);
      expect(slot('deesser').querySelector('[data-ref="summary"]').textContent).toBe('6.5 kHz');
    });

    it('opens and closes each effect on its own', () => {
      const isOpen = $slot =>
        $slot.querySelector('[data-ref="toggle"]').getAttribute('aria-expanded') === 'true';
      const $eq = document.querySelector('.eq');

      $eq.querySelector('[data-ref="toggle"]').click();
      expect(isOpen($eq)).toBe(true);

      slot('compressor').querySelector('[data-ref="toggle"]').click();
      expect(isOpen(slot('compressor'))).toBe(true);
      expect(isOpen($eq)).toBe(true);
      expect(slot('compressor').querySelector('[data-ref="body"]').hidden).toBe(false);

      slot('compressor').querySelector('[data-ref="toggle"]').click();
      expect(isOpen(slot('compressor'))).toBe(false);
    });

    it('turns a slot off without losing its settings', () => {
      slot('deesser').querySelector('[data-ref="on"]').click();
      apply();
      expect(sent()).toEqual([
        { type: 'clip.setDeesser', clipId: 'clip-1', deesser: { ...DEESSER, on: false } }
      ]);
    });

    it('reads what the dynamics take away and the level while the clip plays', async () => {
      zone.reduction = vi.fn(() => ({ gate: 0, compressor: -3.62, deesser: -1 }));
      zone.loudness = vi.fn(() => ({ momentary: -14.24 }));
      engine.master = { momentary: -12 };
      const $summary = slot('compressor').querySelector('[data-ref="summary"]');
      expect($summary.textContent).toBe('4:1');

      fireEvent.click(document.querySelector('[data-ref="playBtn"]'));
      await vi.waitFor(() => expect($summary.textContent).toBe('4:1 · −3.6 dB'));
      expect(document.querySelector('[data-ref="levelValue"]').textContent).toBe('−14.2');
      const reduction = slot('compressor').querySelector('.meter');
      expect(reduction.classList.contains('meter--from-end')).toBe(true);
      expect(Number(reduction.style.getPropertyValue('--meter-value'))).toBeGreaterThan(0);

      fireEvent.click(document.querySelector('[data-ref="playBtn"]'));
      await vi.waitFor(() => expect($summary.textContent).toBe('4:1'));
      expect(document.querySelector('[data-ref="levelValue"]').textContent).toBe('–');
      engine.master = null;
    });
  });

  describe('preview', () => {
    let zone;
    const $playBtn = () => document.querySelector('[data-ref="playBtn"]');
    const $waveform = () => document.querySelector('.inspector-waveform-container .waveform');
    const iconOf = () => $playBtn().querySelector('i').className;
    const play = async () => {
      const count = engine.auditions.length;
      fireEvent.click($playBtn());
      await vi.waitFor(() => expect(engine.auditions.length).toBe(count + 1));
      await vi.waitFor(() => expect(iconOf()).toContain('pause'));
      return engine.auditions.at(-1);
    };

    beforeEach(() => {
      inspector = new Inspector($container);
      inspector.open();
      zone = createMockZone();
      inspector.set({ getSelected: () => zone });
    });

    it('is the design system play, lit while the preview plays', async () => {
      expect($playBtn().classList.contains('button--play')).toBe(true);

      await play();
      expect($playBtn().classList.contains('is-active')).toBe(true);

      fireEvent.click($playBtn());
      expect($playBtn().classList.contains('is-active')).toBe(false);
    });

    it('plays the selected clip alone, from its start', async () => {
      const audition = await play();

      expect(audition).toMatchObject({ clipId: 'clip-1', from: 0 });
      expect(iconOf()).toContain('pause');
    });

    it('hears a change of the draft while it plays: the clip is heard with it', async () => {
      await play();

      fireEvent.input(document.querySelector('[data-ref="pan"]'), { target: { value: '50' } });

      expect(zone.preview).toHaveBeenLastCalledWith({ pan: 0.5 });
    });

    it("draws the clip's audio as a seekable waveform", () => {
      expect(zone.getAudio).toHaveBeenCalled();
      expect($waveform().getAttribute('role')).toBe('slider');
    });

    it('updates when the selected clip finishes rendering, with no other change', () => {
      // A fade can be as long as the clip
      const $fadeIn = () => document.querySelector('[data-ref="fadeIn"]');
      zone.getDuration.mockReturnValue(13);

      EventService.emitLocal(EVENT.CLIP_AUDIO_CHANGED, { clip: createMockZone() });
      expect($fadeIn().max).toBe('20');

      EventService.emitLocal(EVENT.CLIP_AUDIO_CHANGED, { clip: zone });
      expect($fadeIn().max).toBe('13');
    });

    it('pausing keeps the position and playing resumes from it', async () => {
      const first = await play();
      first.time = 4;

      fireEvent.click($playBtn());
      expect(first.stop).toHaveBeenCalled();
      expect(iconOf()).toContain('play');

      const second = await play();
      expect(second.from).toBe(4);
    });

    it('seeking on the waveform moves the preview position', async () => {
      // One arrow step is 1/20 of the clip: 1s of 20s
      fireEvent.keyDown($waveform(), { key: 'ArrowRight' });
      expect($waveform().getAttribute('aria-valuenow')).toBe('1');

      const audition = await play();
      expect(audition.from).toBe(1);
    });

    it('returns to the start when the clip ends', async () => {
      const first = await play();
      first.time = 20;
      first.onEnded();

      expect(iconOf()).toContain('play');

      const second = await play();
      expect(second.from).toBe(0);
    });

    it('stops when another clip is selected', async () => {
      const audition = await play();

      inspector.set({ getSelected: () => createMockZone({ label: 'Other' }) });

      expect(audition.stop).toHaveBeenCalled();
      expect(iconOf()).toContain('play');
    });

    it('stops on close', async () => {
      const audition = await play();

      inspector.close();

      expect(audition.stop).toHaveBeenCalled();
    });

    it('stops when a speed change re-renders the audio', async () => {
      const audition = await play();
      const $speed = document.querySelector('[data-ref="speed"]');

      fireEvent.change($speed, { target: { value: '120' } });

      expect(audition.stop).toHaveBeenCalled();
      expect(iconOf()).toContain('play');
    });

    it('never plays a clip deselected while its audio was loading', async () => {
      let resolve;
      engine.gate = new Promise(done => (resolve = done));
      const slow = createMockZone({ getId: () => 'slow' });
      inspector.set({ getSelected: () => slow });

      fireEvent.click($playBtn());
      inspector.set({ getSelected: () => zone });
      resolve();
      await vi.waitFor(() => expect(engine.auditions).toHaveLength(1));

      expect(engine.auditions[0].stop).toHaveBeenCalled();
      expect(iconOf()).toContain('play');
    });
  });

  describe('edge cases', () => {
    it('handles a zone without audio', () => {
      inspector = new Inspector($container);

      const mockZone = createMockZone();
      mockZone.getAudio = undefined;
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
