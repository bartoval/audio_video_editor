import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../../services/api', () => ({
  createProject: vi.fn(async () => ({ success: true, uuid: 'new-uuid' }))
}));

import * as api from '../../../services/api';
import { openNewProject } from '../NewProjectPresenter';
import { createNewProjectView } from '../view/createNewProjectView';
import { LABEL } from '../../../config/constants';

const kindRadio = (el, kind) => el.querySelector(`input[name="kind"][value="${kind}"]`);
const choose = (el, kind) => {
  kindRadio(el, kind).checked = true;
  kindRadio(el, kind).dispatchEvent(new Event('change', { bubbles: true }));
};

describe('createNewProjectView', () => {
  it('offers music, production and video as one choice, none made yet', () => {
    const view = createNewProjectView({ onChange: vi.fn(), onSubmit: vi.fn() });
    const radios = [...view.el.querySelectorAll('input[name="kind"]')];

    expect(radios.map(radio => radio.value)).toEqual(['music', 'production', 'video']);
    expect(view.getValue()).toEqual({ title: '', kind: null });
  });

  it('reports the choice and the name', () => {
    const onChange = vi.fn();
    const view = createNewProjectView({ onChange, onSubmit: vi.fn() });
    view.el.querySelector('[data-ref="title"]').value = '  Song sketch ';
    choose(view.el, 'video');

    expect(onChange).toHaveBeenCalled();
    expect(view.getValue()).toEqual({ title: 'Song sketch', kind: 'video' });
  });

  it('names Production and what it is for', () => {
    const view = createNewProjectView({ onChange: vi.fn(), onSubmit: vi.fn() });
    choose(view.el, 'production');
    const $card = kindRadio(view.el, 'production').closest('.project-kind');

    expect($card.textContent).toContain(LABEL.PROJECT_KIND_PRODUCTION);
    expect($card.textContent).toContain(LABEL.PROJECT_KIND_PRODUCTION_HINT);
    expect(view.getValue().kind).toBe('production');
  });

  it('submits on Enter in the name', () => {
    const onSubmit = vi.fn();
    const view = createNewProjectView({ onChange: vi.fn(), onSubmit });
    view.el.dispatchEvent(new Event('submit', { cancelable: true }));

    expect(onSubmit).toHaveBeenCalled();
  });
});

describe('openNewProject', () => {
  let dialog;

  afterEach(() => {
    dialog?.destroy();
    vi.clearAllMocks();
  });

  const createButton = () => dialog.footer.querySelector('.button--primary');

  it('opens wide, so the three kinds sit side by side with room for their hints', () => {
    dialog = openNewProject();
    expect(dialog.el.classList.contains('dialog--lg')).toBe(true);
  });

  it('creates nothing until a kind is chosen, then makes the project with it', async () => {
    dialog = openNewProject();
    expect(createButton().disabled).toBe(true);

    choose(dialog.body, 'music');
    expect(createButton().disabled).toBe(false);
    createButton().click();

    await vi.waitFor(() => expect(api.createProject).toHaveBeenCalledWith(LABEL.UNTITLED, 'music'));
  });

  it('can be cancelled, but not the first time: a project must be made', () => {
    dialog = openNewProject();
    expect(dialog.el.querySelector('[data-action="close"]')).not.toBeNull();
    expect(dialog.footer.textContent).toContain(LABEL.CANCEL);
    dialog.destroy();

    dialog = openNewProject({ first: true });
    expect(dialog.el.querySelector('[data-action="close"]')).toBeNull();
    expect(dialog.footer.textContent).not.toContain(LABEL.CANCEL);
    expect(dialog.el.querySelector('.dialog__title').textContent).toBe(LABEL.NEW_PROJECT_FIRST);
  });
});
