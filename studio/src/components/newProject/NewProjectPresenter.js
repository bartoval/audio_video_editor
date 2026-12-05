// @ts-check
/** New project presenter - asks for a name and a kind, makes the project and opens it */
import * as api from '../../services/api';
import { NAV } from '../../config/routes';
import { LABEL, NOTIFY_TYPE } from '../../config/constants';
import { buttonClass, createDialog } from '../../ui';
import { uiStore } from '../../store';
import { createNewProjectView } from './view/createNewProjectView';

/**
 * Open the dialog. With no project yet it cannot be closed: one has to be made.
 * @param {{ first?: boolean }} [options] - first: there is no project to go back to
 */
export function openNewProject({ first = false } = {}) {
  const dialog = createDialog({
    title: first ? LABEL.NEW_PROJECT_FIRST : LABEL.NEW_PROJECT,
    // Wide: the three kinds side by side, each with room for its hint
    size: 'lg',
    className: 'new-project-dialog',
    closeLabel: LABEL.CLOSE,
    dismissible: !first,
    onClose: () => dialog.destroy()
  });

  const $create = document.createElement('button');
  $create.type = 'button';
  $create.className = buttonClass({ variant: 'primary' });
  $create.textContent = LABEL.CREATE;
  $create.disabled = true;

  const create = async () => {
    const { title, kind } = view.getValue();
    if (!kind) return;

    $create.disabled = true;
    try {
      const { uuid } = await api.createProject(title || LABEL.UNTITLED, kind);
      window.location.href = NAV.workspace(uuid);
    } catch (error) {
      $create.disabled = false;
      uiStore.actions.pushToast({ type: NOTIFY_TYPE.ERROR, msg: String(error?.message ?? error) });
    }
  };

  const view = createNewProjectView({
    onChange: () => {
      $create.disabled = !view.getValue().kind;
    },
    onSubmit: create
  });
  $create.addEventListener('click', create);

  if (!first) {
    const $cancel = document.createElement('button');
    $cancel.type = 'button';
    $cancel.className = buttonClass();
    $cancel.textContent = LABEL.CANCEL;
    $cancel.addEventListener('click', () => dialog.close());
    dialog.footer.append($cancel);
  }

  dialog.footer.append($create);
  dialog.body.append(view.el);
  dialog.open();
  view.focus();

  return dialog;
}
