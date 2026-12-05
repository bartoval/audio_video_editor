import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { fireEvent } from '@testing-library/dom';
import { Inspector } from '../index.js';
import * as EventService from '../../../../../services/EventService';
import { EVENT, LABEL } from '../../../../../config/constants';
import { project } from '../../../../../project';
import audioEngine from '../../../../../services/audioEngine';
import { playbackStore } from '../../../../../store';
import { createEq } from '../../../../../project/eq';
import { createClip } from '../../../../../project/model';
import { COMPRESSOR_FIELDS, createCompressor, createGate } from '../../../../../project/dynamics';
import { POSITIONS, fieldRow } from '../../dynamics/dynamicsRows';

// Edits are commands to the project store: the tests read what was sent
vi.mock('../../../../../services/local/LocalMedia', () => ({
  audioRecord: vi.fn(async () => ({ metadata: { name: 'take 3', filename: 'take 3.wav' } }))
}));
const projectListeners = new Set();
vi.mock('../../../../../project', async () => ({
  project: {
    execute: vi.fn(() => ({ ok: true })),
    transaction: vi.fn((_label, change) => {
      change();
      return { ok: true };
    }),
    getProject: vi.fn(() => ({
      rows: [{ id: 'row-a' }, { id: 'row-b' }],
      clips: {},
      buses: [
        { id: 'vocals', name: 'Vocals', kind: 'bus' },
        { id: 'reverb', name: 'Reverb', kind: 'return' },
        { id: 'master', name: 'Master', kind: 'master' }
      ]
    })),
    // The project's listeners: a test that changes the project tells them
    subscribe: vi.fn(listener => {
      projectListeners.add(listener);
      return () => projectListeners.delete(listener);
    })
  },
  selectors: await vi.importActual('../../../../../project/selectors')
}));
const sent = () => project.execute.mock.calls.map(([command]) => command);

// The engine's audition: each one records where it started, and its clock is moved by the test
// Taps read what the test puts at `${target}:${kind}`
const engine = vi.hoisted(() => ({ auditions: [], gate: null, taps: {}, listeners: [] }));
vi.mock('../../../../../services/audioEngine', () => ({
  default: {
    audition: vi.fn(async (clipId, { from = 0, onEnded } = {}) => {
      await engine.gate;
      const audition = { clipId, from, time: from, onEnded, stop: vi.fn() };
      audition.currentTime = () => audition.time;
      engine.auditions.push(audition);
      return audition;
    }),
    tap: vi.fn((target, kind) => ({ read: () => engine.taps[`${target}:${kind}`] ?? null })),
    source: vi.fn(() => ({
      waveform: { duration: 20, read: ({ columns }) => new Float32Array(columns * 2) },
      status: () => ({ state: 'ready', version: 1 })
    })),
    listen: vi.fn(),
    compare: vi.fn(),
    hear: vi.fn(),
    setMatch: vi.fn(),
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

  /**
   * A clip on the timeline, as the Inspector uses it: the project's clip (createClip, with these
   * fields), which it shows and plays with the draft
   */
  const createMockZone = (fields = {}) => {
    const clip = createClip({
      id: 'clip-1',
      rowId: 'row-a',
      audioId: 'take-3',
      label: 'Test Track',
      source: { start: 0, end: 20 },
      ...fields
    });
    return {
      getId: () => clip.id,
      getClip: vi.fn(() => clip),
      preview: vi.fn(),
      revert: vi.fn(),
      hearEq: vi.fn()
    };
  };

  beforeEach(() => {
    engine.auditions.length = 0;
    engine.gate = null;
    $container = document.createElement('div');
    document.body.appendChild($container);
  });

  afterEach(() => {
    playbackStore.actions.sync({ time: 0, isPlaying: false, duration: 100 });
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
        getSelected: () => createMockZone({ rowId: 'row-b' })
      });

      const $panel = /** @type {HTMLElement} */ (document.querySelector('.inspector-panel'));
      const $header = $panel.querySelector('[data-ref="clipHeader"]');
      expect($header.classList.contains('surface--clip-reflection')).toBe(true);
      expect($panel.style.getPropertyValue('--clip-hue')).toBe('var(--track-hue-2)');
      expect(
        document
          .querySelector('.inspector-waveform-container')
          .classList.contains('surface--tinted')
      ).toBe(true);

      inspector.set({ getSelected: () => createMockZone({ rowId: 'row-a' }) });
      expect($panel.style.getPropertyValue('--clip-hue')).toBe('var(--track-hue-1)');
      inspector.set({ getSelected: () => null });
      expect($header.classList.contains('surface--clip-reflection')).toBe(false);
      expect($panel.style.getPropertyValue('--clip-hue')).toBe('');
    });
  });

  describe('initialization', () => {
    it('renders inspector panel to body', () => {
      inspector = new Inspector($container);

      const $panel = document.querySelector('.inspector-panel');
      expect($panel).toBeTruthy();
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

    it('reads Clip, then Output at hand, then the effects', () => {
      inspector = new Inspector($container);

      const sections = [...document.querySelectorAll('.inspector-section')].map(
        $section => $section.classList[1]
      );
      expect(sections).toEqual([
        'inspector-section--clip',
        'inspector-section--output',
        'inspector-section--effects'
      ]);
    });

    it("lights its play in the clip's hue, as the waveform it plays", () => {
      inspector = new Inspector($container);

      const $playBtn = document.querySelector('[data-ref="playBtn"]');
      expect($playBtn.classList.contains('button--play')).toBe(true);
      expect($playBtn.classList.contains('button--toned')).toBe(true);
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

    it('opens with its section in the side panel, and closes when the Library opens', () => {
      EventService.emitLocal(EVENT.SIDE_PANEL_SECTION, { section: 'inspector' });
      expect(inspector.isOpen()).toBe(true);

      EventService.emitLocal(EVENT.SIDE_PANEL_SECTION, { section: 'library' });
      expect(inspector.isOpen()).toBe(false);
    });

    it('tells the side panel when it opens and closes, so its section follows', () => {
      const reported = [];
      const off = EventService.on(EVENT.INSPECTOR_VISIBILITY, ({ isOpen }) =>
        reported.push(isOpen)
      );

      inspector.open();
      inspector.close();
      off();

      expect(reported).toEqual([true, false]);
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
      // The project keeps a stretch, the Inspector shows a speed: 0.8 plays at 125%
      const mockZone = createMockZone({ pitch: 3, stretch: 0.8, gain: 0.8 });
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
      // The project's 0.8 in tenths of a decibel
      expect($gain.value).toBe('-1.9');
      expect($gainValue.textContent).toBe('−1.9 dB');
    });

    it('says which clip it edits, and the part of which library file it plays', async () => {
      const $name = () => document.querySelector('[data-ref="clipName"]').textContent;
      const $source = () => document.querySelector('[data-ref="clipSource"]').textContent;
      expect($name()).toBe('Select a clip');
      const $panel = document.querySelector('.inspector-panel');
      expect($panel.classList.contains('is-disabled')).toBe(true);

      const mockZone = createMockZone({
        label: 'Voice',
        source: { start: 10, end: 30 }
      });
      inspector.set({ getSelected: () => mockZone });

      expect($name()).toBe('Voice');
      expect($panel.classList.contains('is-disabled')).toBe(false);
      // The file's name arrives once read from the library
      await vi.waitFor(() => expect($source()).toBe('take 3.wav · 00:10.000–00:30.000'));

      for (const label of ['take 3', 'take 3.wav']) {
        inspector.set({
          getSelected: () => createMockZone({ label, source: { start: 10, end: 30 } })
        });
        expect($name()).toBe(label);
        expect($source()).toBe('00:10.000–00:30.000');
      }
    });

    it('shows the fades in one line, a row that opens their fields', () => {
      const $toggle = document.querySelector('[data-ref="fadesToggle"]');
      const $summary = document.querySelector('[data-ref="fadesSummary"]');
      inspector.set({ getSelected: () => null });
      expect($toggle.disabled).toBe(true);

      const zone = createMockZone({
        fadeIn: 0.5,
        fadeOut: 1.2,
        fadeInCurve: 'log',
        fadeOutCurve: 'linear'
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

    it('sends the clip to a bus from its To field, kept by Apply changes', () => {
      const $to = document.querySelector('[data-ref="output"]');
      // Buses and Master: a return is fed by sends, not by a clip's output
      expect([...$to.options].map(option => option.textContent)).toEqual(['Vocals', 'Master']);
      expect($to.value).toBe('master');

      fireEvent.change($to, { target: { value: 'vocals' } });
      expect(mockZone.preview).toHaveBeenCalledWith({ output: 'vocals' });
      expect(document.querySelector('[data-changed="output"]').hidden).toBe(false);
      expect(project.execute).not.toHaveBeenCalled();

      apply();
      expect(sent()).toEqual([{ type: 'clip.setOutput', clipId: 'clip-1', output: 'vocals' }]);
    });

    it('lets a bus go from the draft when the Mixer removes it: Apply keeps the other changes', () => {
      fireEvent.change(document.querySelector('[data-ref="output"]'), {
        target: { value: 'vocals' }
      });
      fireEvent.change(document.querySelector('[data-ref="pan"]'), { target: { value: '-50' } });

      // Vocals removed: its clips went on to Master
      const before = project.getProject();
      const read = project.getProject.getMockImplementation();
      onTestFinished(() => project.getProject.mockImplementation(read));
      project.getProject.mockReturnValue({
        ...before,
        clips: { 'clip-1': { id: 'clip-1', output: 'master' } },
        buses: before.buses.filter(bus => bus.id !== 'vocals')
      });
      projectListeners.forEach(listener => listener());

      expect(mockZone.preview).toHaveBeenLastCalledWith({ output: 'master' });
      expect(document.querySelector('[data-ref="output"]').value).toBe('master');
      apply();
      expect(sent()).toEqual([{ type: 'clip.setPan', clipId: 'clip-1', pan: -0.5 }]);
    });

    it('drops the draft when closed: only Apply changes sends it to the project', () => {
      fireEvent.change(document.querySelector('[data-ref="pan"]'), { target: { value: '-50' } });
      inspector.close();
      inspector.open();

      expect(canApply()).toBe(false);
      expect(mockZone.revert).toHaveBeenCalled();
      expect(project.transaction).not.toHaveBeenCalled();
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
        { type: 'clip.setGain', clipId: 'clip-1', gain: 0.501187 },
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
        '1 change. Apply before switching clips.'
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
      expect($changes.textContent).toBe('3 changes. Apply before switching clips.');

      // Back where the project has them: nothing to apply
      fireEvent.change(document.querySelector('[data-ref="pitch"]'), { target: { value: '0' } });
      fireEvent.change(document.querySelector('[data-ref="pan"]'), { target: { value: '0' } });
      fireEvent.change(document.querySelector('[data-ref="fadeIn"]'), { target: { value: '0' } });

      expect(dot('pitch').hidden).toBe(true);
      expect($changes.textContent).toBe('No changes');
      expect(canApply()).toBe(false);
    });

    it('compares Before and After: the clip as applied, then with the changes', () => {
      const tab = id => document.querySelector(`.inspector-hear [data-tab="${id}"]`);
      const $hearing = () => document.querySelector('[data-ref="hearing"]').textContent;
      const $tabs = tab('before').closest('[role="tablist"]');
      expect(document.getElementById($tabs.getAttribute('aria-describedby'))).toBe(
        document.querySelector('[data-ref="hearing"]')
      );
      // Nothing changed: the two sound the same
      expect(tab('before').disabled).toBe(true);
      expect($hearing()).toBe(LABEL.INSPECTOR_HEARING_CLIP);

      fireEvent.input(document.querySelector('[data-ref="gain"]'), { target: { value: '-6' } });
      expect(tab('before').disabled).toBe(false);
      expect($hearing()).toBe(LABEL.INSPECTOR_HEARING_AFTER);

      // From the first change the engine plays both versions of the clip
      expect(audioEngine.compare).toHaveBeenLastCalledWith(mockZone.getId(), { match: true });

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

    it("shows Match loudness's offset under its switch, for the compared clip only", () => {
      const $hearing = () => document.querySelector('[data-ref="hearing"]').textContent;
      const $offset = () => document.querySelector('[data-ref="matchOffset"]').textContent;
      fireEvent.input(document.querySelector('[data-ref="gain"]'), { target: { value: '6' } });
      const report = loudness =>
        engine.listeners.forEach(listener =>
          listener({
            clips: {},
            compare: { clipId: mockZone.getId(), hearing: 'after', match: true, loudness }
          })
        );

      report({ state: 'pending', down: null, db: 0, before: null, after: null });
      expect($offset()).toBe(LABEL.INSPECTOR_MATCH_PENDING);
      report({ state: 'ready', down: 'after', db: -6.02, before: -20, after: -13.98 });
      expect($offset()).toBe('After −6.0 dB');
      // What is heard keeps its own line
      expect($hearing()).toBe(LABEL.INSPECTOR_HEARING_AFTER);
      // Another clip compared, or none: no offset, its line kept in place
      engine.listeners.forEach(listener => listener({ clips: {}, compare: null }));
      expect($offset()).toBe(' ');
    });

    it('turns Match loudness off and on, and keeps it so while the draft changes', () => {
      const $match = () => document.querySelector('[data-ref="match"]');
      // On, in place, usable once there is something to compare
      expect($match().checked).toBe(true);
      expect($match().disabled).toBe(true);

      fireEvent.input(document.querySelector('[data-ref="gain"]'), { target: { value: '-6' } });
      expect($match().disabled).toBe(false);

      $match().click();
      expect(audioEngine.setMatch).toHaveBeenLastCalledWith(false);
      fireEvent.change(document.querySelector('[data-ref="pan"]'), { target: { value: '-50' } });
      expect(audioEngine.compare).toHaveBeenLastCalledWith(mockZone.getId(), { match: false });
      expect($match().checked).toBe(false);

      $match().click();
      expect(audioEngine.setMatch).toHaveBeenLastCalledWith(true);
      expect($match().checked).toBe(true);
    });

    it('says how to start comparing, and what Before, After and Match loudness are', () => {
      const $hearing = () => document.querySelector('[data-ref="hearing"]').textContent;
      const tab = id => document.querySelector(`.inspector-hear [data-tab="${id}"]`);
      expect($hearing()).toBe(LABEL.INSPECTOR_HEARING_CLIP);
      expect(tab('before').dataset.tooltip).toBe(LABEL.INSPECTOR_BEFORE_HINT);
      expect(tab('after').dataset.tooltip).toBe(LABEL.INSPECTOR_AFTER_HINT);
      expect(document.querySelector('.inspector-match').dataset.tooltip).toBe(
        LABEL.INSPECTOR_MATCH_HINT
      );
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

    it('plays a band heard alone on the clip whole again when another clip is chosen', () => {
      inspector.set({ getSelected: () => createMockZone({ id: 'clip-2' }) });

      expect(audioEngine.listen).toHaveBeenCalledWith('clip-1', null);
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
      zone = createMockZone({ compressor: { ...createCompressor(), ratio: 4 }, deesser: DEESSER });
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
        '−18.0 dB'
      );

      fireEvent.input($threshold, { target: { value: String(threshold.position(-30)) } });
      expect(zone.preview).toHaveBeenLastCalledWith({
        compressor: { ...createCompressor(), ratio: 4, threshold: -30 }
      });
      expect(slot('compressor').querySelector('[data-changed="threshold"]').hidden).toBe(false);
      expect(slot('compressor').querySelector('[data-changed="ratio"]').hidden).toBe(true);

      // Makeup is in sight, knee under Advanced, closed at first
      const advanced = $field => $field.closest('[data-ref="advanced"]');
      expect(advanced(field('compressor', 'makeup'))).toBe(null);
      expect(advanced(field('compressor', 'knee')).hidden).toBe(true);
      expect(advanced(field('gate', 'hold'))).not.toBe(null);

      const $toggle = slot('compressor').querySelector('[data-ref="advancedToggle"]');
      expect($toggle.classList.contains('disclosure')).toBe(true);
      $toggle.click();
      expect(advanced(field('compressor', 'knee')).hidden).toBe(false);
    });

    it('moves a field to its next value with each arrow key', () => {
      const $makeup = field('compressor', 'makeup');
      fireEvent.keyDown($makeup, { key: 'ArrowRight' });
      expect(zone.preview).toHaveBeenLastCalledWith({
        compressor: { ...createCompressor(), ratio: 4, makeup: 0.1 }
      });
      fireEvent.keyDown($makeup, { key: 'ArrowRight' });
      expect(slot('compressor').querySelector('[data-value="makeup"]').textContent).toBe('+0.2 dB');
      fireEvent.keyDown($makeup, { key: 'ArrowLeft' });
      expect(slot('compressor').querySelector('[data-value="makeup"]').textContent).toBe('+0.1 dB');
    });

    it('moves the compressor before the EQ, in the draft and in signal order', () => {
      const order = () =>
        Array.from(document.querySelector('.inspector-effects').children).map(
          $host => $host.dataset.ref
        );
      const path = () =>
        Array.from(
          document.querySelectorAll('.inspector-path [data-ref]'),
          node => node.dataset.ref
        );
      expect(order()).toEqual(['gate', 'eq', 'compressor', 'deesser']);
      expect(path()).toEqual(['path-gate', 'path-eq', 'path-compressor', 'path-deesser']);

      slot('compressor').querySelector('[data-tab="beforeEq"]').click();
      expect(zone.preview).toHaveBeenLastCalledWith({
        compressor: { ...createCompressor(), ratio: 4, place: 'beforeEq' }
      });
      expect(order()).toEqual(['gate', 'compressor', 'eq', 'deesser']);
      expect(path()).toEqual(['path-gate', 'path-compressor', 'path-eq', 'path-deesser']);
      slot('compressor').querySelector('[data-ref="on"]').click();
      expect(
        document
          .querySelector('[data-ref="path-compressor"] .dot--lamp')
          .classList.contains('is-off')
      ).toBe(true);
      document.querySelector('[data-ref="cancelBtn"]').click();
      expect(order()).toEqual(['gate', 'eq', 'compressor', 'deesser']);
      expect(path()).toEqual(['path-gate', 'path-eq', 'path-compressor', 'path-deesser']);
      inspector.set({ getSelected: () => null });
      // Without a clip the path stays where it is, dark: nothing jumps
      const $path = document.querySelector('.inspector-path');
      expect($path.hidden).toBe(false);
      expect($path.classList.contains('is-disabled')).toBe(true);
      expect(
        Array.from($path.querySelectorAll('.dot--lamp')).every($lamp =>
          $lamp.classList.contains('is-off')
        )
      ).toBe(true);
    });

    it('leaves the effects in place while a setting moves: a moved slot plays its reveal again', () => {
      // A browser takes a node out and puts it back even where it already is (happy-dom does not):
      // the slots are moved only when the compressor's place changes
      const $eq = document.querySelector('.inspector-effects [data-ref="eq"]');
      const moves = [vi.spyOn($eq, 'before'), vi.spyOn($eq, 'after')];

      fireEvent.input(document.querySelector('[data-ref="gain"]'), { target: { value: '-3' } });
      fireEvent.input(document.querySelector('[data-ref="pan"]'), { target: { value: '20' } });

      moves.forEach(move => expect(move).not.toHaveBeenCalled());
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

    it('shows each effect open at first, and closes and opens each on its own', () => {
      const isOpen = $slot =>
        $slot.querySelector('[data-ref="toggle"]').getAttribute('aria-expanded') === 'true';
      const $eq = document.querySelector('.eq');
      expect(document.querySelectorAll('.effect-slot').length).toBe(4);
      document.querySelectorAll('.effect-slot').forEach($slot => expect(isOpen($slot)).toBe(true));

      $eq.querySelector('[data-ref="toggle"]').click();
      expect(isOpen($eq)).toBe(false);
      expect(isOpen(slot('compressor'))).toBe(true);

      slot('compressor').querySelector('[data-ref="toggle"]').click();
      expect(isOpen(slot('compressor'))).toBe(false);
      expect(slot('compressor').querySelector('[data-ref="body"]').hidden).toBe(true);

      $eq.querySelector('[data-ref="toggle"]').click();
      expect(isOpen($eq)).toBe(true);
      expect(isOpen(slot('compressor'))).toBe(false);
    });

    it('counts no change for an effect turned on and off again: Match loudness disables again', () => {
      const $match = document.querySelector('[data-ref="match"]');
      const $apply = document.querySelector('[data-ref="applyBtn"]');
      const $on = slot('gate').querySelector('[data-ref="on"]');
      expect($on.checked).toBe(false);
      expect($match.disabled).toBe(true);

      $on.click();
      expect($match.disabled).toBe(false);
      expect($apply.disabled).toBe(false);

      $on.click();
      expect($match.disabled).toBe(true);
      expect($apply.disabled).toBe(true);
    });

    it('turns a slot off without losing its settings, its faders drawn bypassed', () => {
      const bypassed = () =>
        [...slot('deesser').querySelectorAll('.fader')].map($fader =>
          $fader.classList.contains('is-bypassed')
        );
      expect(bypassed().length).toBeGreaterThan(0);
      expect(bypassed().every(isBypassed => !isBypassed)).toBe(true);

      slot('deesser').querySelector('[data-ref="on"]').click();
      expect(slot('deesser').classList.contains('is-off')).toBe(true);
      expect(bypassed().every(Boolean)).toBe(true);
      apply();
      expect(sent()).toEqual([
        { type: 'clip.setDeesser', clipId: 'clip-1', deesser: { ...DEESSER, on: false } }
      ]);
    });

    it('reads what the dynamics take away and the level while the clip plays', async () => {
      audioEngine.tap.mockClear();
      engine.taps = {
        'clip-1:reduction': { gate: 0, compressor: -3.62, deesser: -1 },
        'clip-1:loudness': { momentary: -14.24 },
        'master:loudness': { momentary: -12 }
      };
      const $summary = slot('compressor').querySelector('[data-ref="summary"]');
      expect($summary.textContent).toBe('4.0:1');

      fireEvent.click(document.querySelector('[data-ref="playBtn"]'));
      await vi.waitFor(() => expect($summary.textContent).toBe('4.0:1 · −3.6 dB'));
      expect(document.querySelector('[data-ref="levelValue"]').textContent).toBe('−14.2');
      const reduction = slot('compressor').querySelector('.meter');
      expect(reduction.classList.contains('meter--from-end')).toBe(true);
      expect(Number(reduction.style.getPropertyValue('--meter-value'))).toBeGreaterThan(0);

      fireEvent.click(document.querySelector('[data-ref="playBtn"]'));
      await vi.waitFor(() => expect($summary.textContent).toBe('4.0:1'));
      expect(document.querySelector('[data-ref="levelValue"]').textContent).toBe('–');
      // The clip's reduction tap was made when it was selected, and kept: each read says what
      // changed since the one before
      const reductionTaps = audioEngine.tap.mock.calls.filter(([, kind]) => kind === 'reduction');
      expect(reductionTaps).toEqual([]);
      engine.taps = {};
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

    it("draws the clip's seekable waveform beside Play in the clip header", () => {
      const $preview = document.querySelector('.inspector-clip .inspector-strip');
      expect(audioEngine.source).toHaveBeenCalledWith('clip-1');
      expect($preview.contains($playBtn())).toBe(true);
      expect($preview.contains($waveform())).toBe(true);
      expect($waveform().getAttribute('role')).toBe('slider');
    });

    it('updates when the selected clip finishes rendering, with no other change', () => {
      // A fade can be as long as the clip
      const $fadeIn = () => document.querySelector('[data-ref="fadeIn"]');
      zone.getClip.mockReturnValue({ ...zone.getClip(), source: { start: 0, end: 13 } });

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

    it("shows the timeline's playhead in the clip while it plays, and keeps its own place", () => {
      zone = createMockZone({ start: 5 });
      inspector.set({ getSelected: () => zone });
      fireEvent.keyDown($waveform(), { key: 'ArrowRight' });
      expect($waveform().getAttribute('aria-valuenow')).toBe('1');

      playbackStore.actions.sync({ time: 8, isPlaying: true, duration: 100 });
      expect($waveform().getAttribute('aria-valuenow')).toBe('3');

      // Stopped, the preview's own place again: the two never move each other
      playbackStore.actions.sync({ time: 8, isPlaying: false, duration: 100 });
      expect($waveform().getAttribute('aria-valuenow')).toBe('1');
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
      const slow = createMockZone({ id: 'slow' });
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
    it('plays nothing without a selected clip', () => {
      inspector = new Inspector($container);
      inspector.set({ getSelected: () => null });

      const $playBtn = document.querySelector('[data-ref="playBtn"]');
      expect($playBtn.disabled).toBe(true);
      $playBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(audioEngine.audition).not.toHaveBeenCalled();
    });

    it('handles null container', () => {
      inspector = new Inspector($container);

      expect(() => inspector.set(null)).not.toThrow();

      const $pitch = document.querySelector('[data-ref="pitch"]');
      expect($pitch.disabled).toBe(true);
    });
  });
});
