import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../../services/api', () => ({
  getProjects: vi.fn(async () => [{ uuid: 'open', title: 'Song', hasLocalState: true }]),
  load: vi.fn(async () => ({}))
}));
vi.mock('../../../services/workspace', () => ({ getUuid: () => 'open' }));
vi.mock('../../../services/HeaderActionsService', () => ({
  default: { save: vi.fn(async () => ({ ok: true })), preview: vi.fn(async () => ({ ok: true })) }
}));

const api = await import('../../../services/api');
const { default: HeaderActionsService } = await import('../../../services/HeaderActionsService');
const ShortcutService = await import('../../../services/ShortcutService');
const { default: HeaderPresenter } = await import('../HeaderPresenter');

describe('HeaderPresenter', () => {
  let header;

  afterEach(() => {
    header?.destroy();
    ShortcutService.destroy();
    document.body.innerHTML = '';
  });

  it('knows the open project has a Save from the list of projects, without opening it again', async () => {
    const $parent = document.createElement('header');
    document.body.append($parent);
    header = new HeaderPresenter($parent);

    await vi.waitFor(() => expect(api.getProjects).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 0));

    // Opening it (api.load) would drop renders that unsaved edits still use
    expect(api.load).not.toHaveBeenCalled();
    // A saved project can be emptied and saved: Save stays usable without clips
    expect($parent.querySelector('[data-action="save"]').disabled).toBe(false);
  });

  it('saves with Ctrl+S when Save could be pressed; Ctrl+E renders nothing without clips', async () => {
    const $parent = document.createElement('header');
    document.body.append($parent);
    header = new HeaderPresenter($parent);
    ShortcutService.init();
    await vi.waitFor(() => expect(api.getProjects).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 0));

    const press = key => {
      const event = new KeyboardEvent('keydown', { key, ctrlKey: true, cancelable: true });
      document.dispatchEvent(event);
      return event;
    };

    expect(press('s').defaultPrevented).toBe(true);
    expect(HeaderActionsService.save).toHaveBeenCalledTimes(1);
    // The browser's search field does not open either
    expect(press('e').defaultPrevented).toBe(true);
    expect(HeaderActionsService.preview).not.toHaveBeenCalled();
  });
});
