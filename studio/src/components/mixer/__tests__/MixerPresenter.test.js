import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent } from '@testing-library/dom';
import MixerPresenter from '../MixerPresenter';
import { createClip, createProject, project } from '../../../project';
import { createBus, createMaster } from '../../../project/buses';
import { uiStore } from '../../../store';
import audioEngine from '../../../services/audioEngine';

describe('MixerPresenter', () => {
  let $parent;
  let mixer;

  const $drawer = () => $parent.querySelector('.mixer');
  const strips = () => [...$parent.querySelectorAll('.mixer-strip')];
  const names = () => strips().map($strip => $strip.querySelector('[data-ref="name"]').textContent);
  const strip = name => strips().find($strip => $strip.getAttribute('aria-label') === name);
  const part = (name, ref) => strip(name).querySelector(`[data-ref="${ref}"]`);
  const busOf = id => project.getProject().buses.find(bus => bus.id === id);
  const silenced = () => strips().map($strip => $strip.classList.contains('is-silenced'));

  beforeEach(() => {
    project.load({
      ...createProject(),
      rows: [{ id: 'r1' }],
      buses: [
        createBus({ id: 'vox', name: 'Vox' }),
        createBus({ id: 'drums', name: 'Drums' }),
        createMaster()
      ],
      clips: {
        sung: createClip({
          id: 'sung',
          rowId: 'r1',
          audioId: 'a.wav',
          start: 0,
          source: { start: 0, end: 4 },
          output: 'vox'
        })
      }
    });
    $parent = document.createElement('div');
    document.body.append($parent);
    mixer = new MixerPresenter($parent);
  });

  afterEach(() => {
    mixer.destroy();
    $parent.remove();
    uiStore.setState({ mixerOpen: false, soloBuses: [] });
    vi.restoreAllMocks();
  });

  it('is a drawer, closed until opened, with a strip per bus and Master last', () => {
    expect($drawer().hidden).toBe(true);

    uiStore.actions.setMixerOpen(true);
    expect($drawer().hidden).toBe(false);
    expect(names()).toEqual(['Vox', 'Drums', 'Master']);
    // Master cannot be renamed or removed: it has no menu
    expect(part('Master', 'menu')).toBeNull();

    $drawer().querySelector('[data-ref="close"]').click();
    expect(uiStore.getState().mixerOpen).toBe(false);
  });

  it('adds a bus before Master, one undo step', () => {
    $drawer().querySelector('[data-ref="add"]').click();

    expect(names()).toEqual(['Vox', 'Drums', 'Bus 1', 'Master']);
    project.undo();
    expect(names()).toEqual(['Vox', 'Drums', 'Master']);
  });

  it('names a new bus by the first number no bus has: never two of one name', () => {
    const add = () => $drawer().querySelector('[data-ref="add"]').click();
    add();
    add();
    part('Bus 1', 'menu').click();
    document.querySelector('[role="menuitem"][data-id="remove"]').click();
    add();
    add();

    expect(names()).toEqual(['Vox', 'Drums', 'Bus 2', 'Bus 1', 'Bus 3', 'Master']);
  });

  it("stops Master's fader at 0 dB: after its limiter it only turns down", () => {
    const $master = part('Master', 'fader');
    expect($master.max).toBe('0');
    expect(part('Vox', 'fader').max).toBe('12');
    const marks = [...$master.closest('.fader').querySelectorAll('.fader__mark')];
    expect(marks.map($mark => $mark.textContent)[0]).toBe('0');
  });

  it('puts the fader back where the bus is when the project refuses the level', () => {
    vi.spyOn(project, 'execute').mockReturnValueOnce({ ok: false, error: 'refused' });
    const $fader = part('Vox', 'fader');

    fireEvent.input($fader, { target: { value: '-6' } });
    fireEvent.change($fader);

    expect($fader.value).toBe('0');
    expect(part('Vox', 'value').textContent).toBe('0.0 dB');
    expect(uiStore.getState().toasts.at(-1)?.msg).toBe('refused');
  });

  it('keeps Escape in the name field: the tool in hand stays', () => {
    part('Drums', 'menu').click();
    document.querySelector('[role="menuitem"][data-id="rename"]').click();
    const $entry = strip('Drums').querySelector('.mixer-strip__entry');

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    $entry.dispatchEvent(escape);

    expect(escape.defaultPrevented).toBe(true);
    expect(names()).toEqual(['Vox', 'Drums', 'Master']);
    expect(document.activeElement).toBe(part('Drums', 'menu'));
  });

  it('lets a solo go with its bus however the bus goes, an undo too', () => {
    $drawer().querySelector('[data-ref="add"]').click();
    part('Bus 1', 'solo').click();
    expect(uiStore.getState().soloBuses).toHaveLength(1);

    project.undo();
    expect(uiStore.getState().soloBuses).toEqual([]);
    // Back with a redo, it is not soloed alone again
    project.redo();
    expect(uiStore.getState().soloBuses).toEqual([]);
  });

  it('shows a level as the fader moves, and sets the bus once it is let go', () => {
    const $fader = part('Vox', 'fader');
    expect(part('Vox', 'value').textContent).toBe('0.0 dB');

    fireEvent.input($fader, { target: { value: '-6' } });
    expect(part('Vox', 'value').textContent).toBe('−6.0 dB');
    expect(busOf('vox').gain).toBe(1);

    fireEvent.change($fader, { target: { value: '-6' } });
    expect(busOf('vox').gain).toBeCloseTo(0.501187);
    project.undo();
    expect(part('Vox', 'value').textContent).toBe('0.0 dB');
  });

  it('mutes a bus in the project, and solos it in the session only', () => {
    // Each lit in a hue of its own, not the accent of other toggles
    expect(part('Vox', 'mute').classList).toContain('button--tinted');
    expect(part('Vox', 'mute').classList).toContain('mixer-strip__key--mute');
    expect(part('Vox', 'solo').classList).toContain('mixer-strip__key--solo');

    part('Vox', 'mute').click();
    expect(busOf('vox').muted).toBe(true);
    expect(part('Vox', 'mute').getAttribute('aria-pressed')).toBe('true');
    part('Vox', 'mute').click();
    expect(busOf('vox').muted).toBe(false);

    part('Vox', 'solo').click();
    expect(uiStore.getState().soloBuses).toEqual(['vox']);
    expect(part('Vox', 'solo').getAttribute('aria-pressed')).toBe('true');
    // What the solo leaves heard: Vox and Master, which it goes to; not Drums
    expect(silenced()).toEqual([false, true, false]);
    expect(project.getProject().buses.every(bus => !bus.muted)).toBe(true);

    part('Vox', 'solo').click();
    expect(silenced()).toEqual([false, false, false]);
  });

  it('renames a bus from its menu, and removes it with its solo', () => {
    part('Drums', 'menu').click();
    document.querySelector('[role="menuitem"][data-id="rename"]').click();
    const $entry = strip('Drums').querySelector('.mixer-strip__entry');
    $entry.value = 'Kit';
    fireEvent.keyDown($entry, { key: 'Enter' });
    expect(busOf('drums').name).toBe('Kit');
    expect(names()).toEqual(['Vox', 'Kit', 'Master']);

    part('Vox', 'solo').click();
    part('Vox', 'menu').click();
    document.querySelector('[role="menuitem"][data-id="remove"]').click();
    expect(names()).toEqual(['Kit', 'Master']);
    // What went to it goes where it went
    expect(project.getProject().clips.sung.output).toBe('master');
    expect(uiStore.getState().soloBuses).toEqual([]);
  });

  it('shows what a bus carries, picked from its icon; Master has its own', () => {
    const $icon = part('Vox', 'icon');
    expect($icon.querySelector('.icon-sliders')).not.toBeNull();
    expect(part('Master', 'icon').tagName).toBe('SPAN');

    $icon.click();
    document.querySelector('[role="menuitem"][data-id="voice"]').click();
    expect(busOf('vox').icon).toBe('voice');
    expect(part('Vox', 'icon').querySelector('.icon-mic')).not.toBeNull();

    project.undo();
    expect(busOf('vox')).not.toHaveProperty('icon');
    expect(part('Vox', 'icon').querySelector('.icon-sliders')).not.toBeNull();
  });

  it('meters what each bus plays while the drawer is open, a peak falling back slowly', () => {
    /** @type {FrameRequestCallback[]} */
    let frames = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      frames.push(callback);
      return frames.length;
    });
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const levels = vi
      .spyOn(audioEngine, 'levels')
      .mockReturnValue({ vox: { peakLeft: 1, peakRight: 0, rms: 0 } });
    const frame = () => {
      const due = frames;
      frames = [];
      now += 100;
      due.forEach(callback => callback(now));
    };
    const shown = () =>
      [...part('Vox', 'fader').closest('.fader').querySelectorAll('.fader__level')].map($level => [
        $level.style.getPropertyValue('--level'),
        $level.classList.contains('is-idle')
      ]);

    // Closed, nothing is read
    expect(frames).toHaveLength(0);
    uiStore.actions.setMixerOpen(true);
    frame();
    // 0 dB on the left, silence on the right; the fader's own axis, −60 to +12 dB
    expect(shown()).toEqual([
      [String(60 / 72), false],
      ['0', true]
    ]);

    // A peak gone falls back, 20 dB a second
    levels.mockReturnValue({ vox: { peakLeft: 0, peakRight: 0, rms: 0 } });
    frame();
    expect(Number(shown()[0][0])).toBeCloseTo(58 / 72);

    uiStore.actions.setMixerOpen(false);
    expect(shown()).toEqual([
      ['0', true],
      ['0', true]
    ]);
  });

  it('says how to start while Master is alone', () => {
    project.load({ ...createProject(), buses: [createMaster()] });

    expect(names()).toEqual(['Master']);
    expect($drawer().querySelector('[data-ref="note"]').textContent).not.toBe('');
  });
});
