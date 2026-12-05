import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../../services/EventService', () => {
  const listeners = new Map();
  return {
    on: vi.fn((event, callback) => {
      if (!listeners.has(event)) {
        listeners.set(event, new Set());
      }
      listeners.get(event).add(callback);
      return () => listeners.get(event)?.delete(callback);
    }),
    emitLocal: vi.fn((event, data) => {
      listeners.get(event)?.forEach(callback => callback(data));
    }),
    _clear: () => listeners.clear()
  };
});

import * as EventService from '../../../services/EventService';
import * as JobTrackerService from '../../../services/JobTrackerService';
import { EVENT, LABEL } from '../../../config/constants';
import SidePanel from '../SidePanel';

describe('SidePanel', () => {
  let $aside;
  let panel;

  const toggle = id => $aside.querySelector(`[aria-controls="side-panel-${id}"]`);
  const pane = id => $aside.querySelector(`.side-panel__pane--${id}`);
  const stems = () => $aside.querySelector('.side-panel__progress');
  const isOpen = id => pane(id).classList.contains('is-open') && !pane(id).inert;
  const isClosed = id => !pane(id).classList.contains('is-open') && pane(id).inert;
  const open = () => ['library', 'inspector'].filter(id => isOpen(id));

  beforeEach(() => {
    EventService._clear();
    vi.clearAllMocks();
    document.body.innerHTML = '<aside class="studio-library"><div class="library"></div></aside>';
    $aside = document.querySelector('aside');
    panel = new SidePanel($aside);
  });

  afterEach(() => {
    panel.destroy();
    document.body.innerHTML = '';
  });

  it('heads the Library and the Inspector, the Library open at first', () => {
    const heads = [...$aside.querySelectorAll('.side-panel__head')];
    expect(heads.map(head => head.textContent.trim())).toEqual(['Library', 'Inspector']);
    expect(toggle('library').classList.contains('disclosure')).toBe(true);
    expect(toggle('library').querySelector('.disclosure__chevron')).not.toBeNull();
    expect(heads[0].nextElementSibling).toBe(pane('library'));
    expect(heads[1].nextElementSibling).toBe(pane('inspector'));
    expect(pane('library').classList.contains('library')).toBe(true);
    expect(panel.getPane('inspector')).toBe(pane('inspector'));

    expect(toggle('library').getAttribute('aria-expanded')).toBe('true');
    expect(isOpen('library')).toBe(true);
    expect(toggle('inspector').getAttribute('aria-expanded')).toBe('false');
    expect(isClosed('inspector')).toBe(true);
  });

  it('has no Assistant: it will be a sidebar of its own', () => {
    expect($aside.textContent).not.toContain('Assistant');
  });

  it('opens one section at a time, and says which', () => {
    toggle('inspector').click();
    expect(open()).toEqual(['inspector']);
    expect(isOpen('inspector')).toBe(true);
    expect(isClosed('library')).toBe(true);
    expect(toggle('library').getAttribute('aria-expanded')).toBe('false');
    expect(EventService.emitLocal).toHaveBeenCalledWith(EVENT.SIDE_PANEL_SECTION, {
      section: 'inspector'
    });

    toggle('library').click();
    expect(open()).toEqual(['library']);
    expect(isClosed('inspector')).toBe(true);
    expect(EventService.emitLocal).toHaveBeenLastCalledWith(EVENT.SIDE_PANEL_SECTION, {
      section: 'library'
    });
  });

  it("opens the other section from the open one's head, so one is always open", () => {
    toggle('library').click();
    expect(open()).toEqual(['inspector']);

    toggle('inspector').click();
    expect(open()).toEqual(['library']);
  });

  it('follows the Inspector when it opens or closes elsewhere (shortcut, a clip selected)', () => {
    EventService.emitLocal(EVENT.INSPECTOR_VISIBILITY, { isOpen: true });
    expect(open()).toEqual(['inspector']);
    expect(isClosed('library')).toBe(true);

    EventService.emitLocal(EVENT.INSPECTOR_VISIBILITY, { isOpen: false });
    expect(open()).toEqual(['library']);
  });

  it('select() does not emit, so state decided elsewhere cannot loop back', () => {
    panel.select('inspector');

    expect(EventService.emitLocal).not.toHaveBeenCalled();
    expect(isOpen('inspector')).toBe(true);
  });

  it("fills a bar in the Library's head with the stems being separated", () => {
    expect(stems().hidden).toBe(true);
    JobTrackerService.track('a', { type: 'stems', target: 'song-a' }, { onCancel: vi.fn() });
    JobTrackerService.track('b', { type: 'stems', target: 'song-b' }, { onCancel: vi.fn() });
    JobTrackerService.track('s', { type: 'scenes', target: 'project' }, { onCancel: vi.fn() });
    JobTrackerService.setProgress('a', 0.2);
    JobTrackerService.setProgress('b', 0.6);
    JobTrackerService.setProgress('s', 1);

    expect(stems().hidden).toBe(false);
    expect(stems().value).toBeCloseTo(0.4);
    expect(stems().closest('.side-panel__head').textContent.trim()).toBe('Library');

    JobTrackerService.finish('a');
    JobTrackerService.finish('b');
    JobTrackerService.finish('s');

    expect(stems().hidden).toBe(true);
  });

  it('shows a busy bar while a model downloads before the separation', () => {
    JobTrackerService.track('a', { type: 'stems', target: 'song-a' }, { onCancel: vi.fn() });
    JobTrackerService.setDownload('a', 2 ** 20, 10 * 2 ** 20);

    expect(stems().hasAttribute('value')).toBe(false);
    expect(stems().getAttribute('aria-label')).toBe(LABEL.STEMS_DOWNLOADING);

    JobTrackerService.setProgress('a', 0.3);
    expect(stems().value).toBeCloseTo(0.3);
    expect(stems().getAttribute('aria-label')).toBe(LABEL.STEMS_RUNNING);
    JobTrackerService.finish('a');
  });

  it('stops listening and removes its heads on destroy', () => {
    panel.destroy();
    EventService.emitLocal(EVENT.INSPECTOR_VISIBILITY, { isOpen: true });

    expect(open()).toEqual(['library']);
    expect($aside.querySelector('.side-panel__head')).toBeNull();
  });
});
