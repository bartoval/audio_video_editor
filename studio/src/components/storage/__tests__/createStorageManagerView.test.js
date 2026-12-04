import { describe, it, expect, vi, afterEach } from 'vitest';
import { createStorageManagerView } from '../view/createStorageManagerView';
import { createCleanupView } from '../view/createCleanupView';
import { signal } from '../../../lib/signal';
import { LABEL } from '../../../config/constants';

const file = (id, kind, size, clips = 0) => ({ id, kind, name: id, size, clips });
const projectUsage = (uuid, isOpen, files, caches = 0) => ({
  uuid,
  title: uuid,
  isOpen,
  files,
  caches,
  total: caches + files.reduce((sum, item) => sum + item.size, 0)
});
const open = projectUsage(
  'open',
  true,
  [file('used.wav', 'audio', 30, 2), file('spare.wav', 'audio', 20), file('v.mp4', 'video', 50)],
  5
);
const closed = projectUsage('closed', false, [
  file('c.wav', 'audio', 10),
  file('w.mp4', 'video', 40)
]);

const fileRow = (el, id) =>
  [...el.querySelectorAll('.storage-file')].find(row => row.textContent.includes(id));

describe('createStorageManagerView', () => {
  let view;
  const callbacks = () => ({
    onClearCaches: vi.fn(),
    onDeleteFile: vi.fn(),
    onDeleteProject: vi.fn()
  });

  afterEach(() => view?.destroy());

  it('says it is measuring, then lists the projects with the open one unfolded', () => {
    const projects = signal(null);
    view = createStorageManagerView({ projects, busy: signal(false) }, callbacks());

    expect(view.el.querySelector('[data-ref="status"]').textContent).toBe(LABEL.STORAGE_MEASURING);

    projects.set([open, closed]);
    const details = [...view.el.querySelectorAll('details')];
    expect(details.map(item => [item.dataset.uuid, item.open])).toEqual([
      ['open', true],
      ['closed', false]
    ]);
    expect(view.el.querySelector('[data-ref="status"]').hidden).toBe(true);
  });

  it('deletes only files no clip plays, and says where the others go', () => {
    const handlers = callbacks();
    view = createStorageManagerView(
      { projects: signal([open, closed]), busy: signal(false) },
      handlers
    );

    // Audio that clips play, and the open project's video: deleted elsewhere
    expect(fileRow(view.el, 'used.wav').querySelector('button')).toBeNull();
    expect(fileRow(view.el, 'used.wav').textContent).toContain(LABEL.STORAGE_IN_USE_HINT);
    expect(fileRow(view.el, 'v.mp4').querySelector('button')).toBeNull();
    expect(fileRow(view.el, 'w.mp4').querySelector('button')).not.toBeNull();

    fileRow(view.el, 'spare.wav').querySelector('button').click();
    expect(handlers.onDeleteFile).toHaveBeenCalledWith('open', open.files[1]);
  });

  it('clears caches and deletes projects other than the open one', () => {
    const handlers = callbacks();
    view = createStorageManagerView(
      { projects: signal([open, closed]), busy: signal(false) },
      handlers
    );
    const [$open, $closed] = view.el.querySelectorAll('details');

    expect($open.querySelector('[data-action="delete-project"]')).toBeNull();
    $closed.querySelector('[data-action="delete-project"]').click();
    expect(handlers.onDeleteProject).toHaveBeenCalledWith('closed');

    $open.querySelector('[data-action="clear-caches"]').click();
    expect(handlers.onClearCaches).toHaveBeenCalledWith('open');
    expect($closed.querySelector('[data-action="clear-caches"]').disabled).toBe(true);
  });

  it('keeps the projects the user unfolded when the list is measured again', () => {
    const projects = signal([open, closed]);
    view = createStorageManagerView({ projects, busy: signal(false) }, callbacks());
    const $closed = view.el.querySelector('details[data-uuid="closed"]');
    $closed.open = true;
    $closed.dispatchEvent(new Event('toggle'));

    projects.set([open, { ...closed, files: [] }]);

    expect(view.el.querySelector('details[data-uuid="closed"]').open).toBe(true);
  });

  it('holds every action while a deletion runs', () => {
    const busy = signal(false);
    view = createStorageManagerView({ projects: signal([open]), busy }, callbacks());
    const $list = view.el.querySelector('[data-ref="list"]');

    busy.set(true);
    expect([$list.inert, view.el.getAttribute('aria-busy')]).toEqual([true, 'true']);
    busy.set(false);
    expect($list.inert).toBe(false);
  });
});

describe('createCleanupView', () => {
  it('offers the unused audio only when there is some, off by default', () => {
    expect(createCleanupView({ caches: 10, unused: [] }).el.querySelector('input')).toBeNull();

    const cleanup = createCleanupView({ caches: 10, unused: [file('spare.wav', 'audio', 20)] });
    expect(cleanup.el.textContent).toContain('spare.wav');
    expect(cleanup.includesAudio()).toBe(false);

    cleanup.el.querySelector('input').click();
    expect(cleanup.includesAudio()).toBe(true);
  });
});
