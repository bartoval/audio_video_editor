import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../../lib', () => ({
  createElement: vi.fn((tag, options) => {
    const el = document.createElement(tag);
    if (options.className) el.className = options.className;
    if (options.html) el.innerHTML = options.html;
    if (options.parent) options.parent.appendChild(el);
    return el;
  }),
  formatShortcut: (...keys) => keys.join('+')
}));

vi.mock('../../../config/constants', () => ({
  LABEL: {
    UNDO: 'Undo',
    REDO: 'Redo',
    SAVE: 'Save',
    UNSAVED_CHANGES: 'Unsaved changes',
    PREVIEW: 'Preview',
    PREVIEW_HINT: keys => `Render the project for an export preview · ${keys}`,
    ADVANCED: 'Advanced',
    ADVANCED_HINT: 'More controls'
  }
}));

import { createHeaderActions } from '../view/createHeaderActions';

describe('createHeaderActions', () => {
  let container;
  let headerActions;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    headerActions?.destroy?.();
    container?.remove();
  });

  describe('initialization', () => {
    it('creates save and preview buttons, and no load: undo and redo go back instead', () => {
      headerActions = createHeaderActions(container);

      expect(container.querySelector('[data-action="load"]')).toBeNull();
      expect(container.querySelector('[data-action="save"]')).toBeTruthy();
      expect(container.querySelector('[data-action="preview"]')).toBeTruthy();
    });

    it('all buttons are disabled after initial setState with no tracks/backup', () => {
      headerActions = createHeaderActions(container);
      headerActions.setState({ hasTracks: false, hasBackup: false });

      const saveBtn = container.querySelector('[data-action="save"]');
      const previewBtn = container.querySelector('[data-action="preview"]');

      expect(saveBtn.disabled).toBe(true);
      expect(previewBtn.disabled).toBe(true);
    });
  });

  it('has no server sync: projects stay on this device', () => {
    headerActions = createHeaderActions(container);
    expect(container.querySelector('[data-action="sync"]')).toBeNull();
  });

  it('marks Save while there are changes not saved, without changing its width', () => {
    headerActions = createHeaderActions(container);
    const $save = container.querySelector('[data-action="save"]');
    const $unsaved = $save.querySelector('[data-ref="unsaved"]');
    headerActions.setState({ hasTracks: true });
    expect($unsaved.hidden).toBe(true);

    headerActions.setState({ isDirty: true });
    expect($unsaved.hidden).toBe(false);
    expect($unsaved.getAttribute('aria-label')).toBe('Unsaved changes');
    expect($save.dataset.tooltip).toBe('Save · Mod+S · Unsaved changes');

    headerActions.setState({ isDirty: false });
    expect($unsaved.hidden).toBe(true);
    expect($save.dataset.tooltip).toBe('Save · Mod+S');
  });

  it('blocks repeated save clicks while saving', () => {
    headerActions = createHeaderActions(container);
    const onSave = vi.fn();
    headerActions.bind({ onSave });
    headerActions.setState({ hasTracks: true });
    const button = container.querySelector('[data-action="save"]');
    button.click();
    expect(onSave).toHaveBeenCalledTimes(1);
    headerActions.setState({ isSaving: true });
    button.click();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-action="preview"]').disabled).toBe(true);
  });

  describe('hasTracks state', () => {
    it('enables save and preview when hasTracks is true', () => {
      headerActions = createHeaderActions(container);
      headerActions.setState({ hasTracks: true });

      const saveBtn = container.querySelector('[data-action="save"]');
      const previewBtn = container.querySelector('[data-action="preview"]');

      expect(saveBtn.disabled).toBe(false);
      expect(previewBtn.disabled).toBe(false);
    });

    it('disables save and preview when hasTracks is false', () => {
      headerActions = createHeaderActions(container);
      headerActions.setState({ hasTracks: true });
      headerActions.setState({ hasTracks: false });

      const saveBtn = container.querySelector('[data-action="save"]');
      const previewBtn = container.querySelector('[data-action="preview"]');

      expect(saveBtn.disabled).toBe(true);
      expect(previewBtn.disabled).toBe(true);
    });
  });

  describe('hasBackup state', () => {
    it('allows saving an emptied project while preview remains disabled', () => {
      headerActions = createHeaderActions(container);
      headerActions.setState({ hasBackup: true, hasTracks: false });

      const saveBtn = container.querySelector('[data-action="save"]');
      const previewBtn = container.querySelector('[data-action="preview"]');

      expect(saveBtn.disabled).toBe(false);
      expect(previewBtn.disabled).toBe(true);
    });
  });

  describe('combined states', () => {
    it('all buttons enabled when hasTracks and hasBackup are true', () => {
      headerActions = createHeaderActions(container);
      headerActions.setState({ hasTracks: true, hasBackup: true });

      const saveBtn = container.querySelector('[data-action="save"]');
      const previewBtn = container.querySelector('[data-action="preview"]');

      expect(saveBtn.disabled).toBe(false);
      expect(previewBtn.disabled).toBe(false);
    });
  });

  describe('busy states', () => {
    it('disables all buttons when isSaving is true', () => {
      headerActions = createHeaderActions(container);
      headerActions.setState({ hasTracks: true, hasBackup: true, isSaving: true });

      const saveBtn = container.querySelector('[data-action="save"]');
      const previewBtn = container.querySelector('[data-action="preview"]');

      expect(saveBtn.disabled).toBe(true);
      expect(previewBtn.disabled).toBe(true);
    });

    it('disables all buttons when isExporting is true', () => {
      headerActions = createHeaderActions(container);
      headerActions.setState({ hasTracks: true, hasBackup: true, isExporting: true });

      const saveBtn = container.querySelector('[data-action="save"]');
      const previewBtn = container.querySelector('[data-action="preview"]');

      expect(saveBtn.disabled).toBe(true);
      expect(previewBtn.disabled).toBe(true);
    });
  });

  describe('click handlers', () => {
    it('calls onSave when save button is clicked', () => {
      const onSave = vi.fn();
      headerActions = createHeaderActions(container);
      headerActions.bind({ onSave });
      headerActions.setState({ hasTracks: true });

      const saveBtn = container.querySelector('[data-action="save"]');
      saveBtn.click();

      expect(onSave).toHaveBeenCalledTimes(1);
    });

    it('calls onPreview when preview button is clicked', () => {
      const onPreview = vi.fn();
      headerActions = createHeaderActions(container);
      headerActions.bind({ onPreview });
      headerActions.setState({ hasTracks: true });

      const previewBtn = container.querySelector('[data-action="preview"]');
      previewBtn.click();

      expect(onPreview).toHaveBeenCalledTimes(1);
    });

    it('does not call handler when button is disabled', () => {
      const onSave = vi.fn();
      headerActions = createHeaderActions(container);
      headerActions.bind({ onSave });
      headerActions.setState({ hasTracks: false, hasBackup: false });

      container.querySelector('[data-action="save"]').click();

      expect(onSave).not.toHaveBeenCalled();
    });
  });

  describe('undo and redo', () => {
    it('are disabled until there is something to undo or redo', () => {
      headerActions = createHeaderActions(container);
      const undoBtn = container.querySelector('[data-action="undo"]');
      const redoBtn = container.querySelector('[data-action="redo"]');

      expect(undoBtn.disabled).toBe(true);
      expect(redoBtn.disabled).toBe(true);

      headerActions.setState({ canUndo: true });

      expect(undoBtn.disabled).toBe(false);
      expect(redoBtn.disabled).toBe(true);
    });

    it('call their handlers', () => {
      headerActions = createHeaderActions(container);
      const onUndo = vi.fn();
      const onRedo = vi.fn();
      headerActions.bind({ onUndo, onRedo });
      headerActions.setState({ canUndo: true, canRedo: true });

      container.querySelector('[data-action="undo"]').click();
      container.querySelector('[data-action="redo"]').click();

      expect(onUndo).toHaveBeenCalledTimes(1);
      expect(onRedo).toHaveBeenCalledTimes(1);
    });

    it('stay disabled while the project is busy', () => {
      headerActions = createHeaderActions(container);
      headerActions.setState({ canUndo: true, canRedo: true, isSaving: true });

      expect(container.querySelector('[data-action="undo"]').disabled).toBe(true);
      expect(container.querySelector('[data-action="redo"]').disabled).toBe(true);
    });
  });

  describe('destroy', () => {
    it('removes element from DOM', () => {
      headerActions = createHeaderActions(container);

      expect(container.children.length).toBe(1);

      headerActions.destroy();

      expect(container.children.length).toBe(0);
    });
  });

  describe('Advanced', () => {
    const $switch = () => container.querySelector('[data-ref="advanced"]');

    it('has no switch unless the project has one', () => {
      headerActions = createHeaderActions(container);

      expect($switch()).toBeNull();
      expect(() => headerActions.setState({ advanced: true })).not.toThrow();
    });

    it('shows the state and reports a toggle', () => {
      const onAdvancedToggle = vi.fn();
      headerActions = createHeaderActions(container, { showAdvanced: true });
      headerActions.bind({ onAdvancedToggle });
      headerActions.setState({ advanced: true });

      expect($switch().checked).toBe(true);
      expect($switch().closest('label').textContent).toContain('Advanced');

      $switch().checked = false;
      $switch().dispatchEvent(new Event('change'));

      expect(onAdvancedToggle).toHaveBeenCalledWith(false);
    });
  });
});
