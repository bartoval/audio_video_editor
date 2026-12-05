// @ts-check
import { LABEL } from '../../../config/constants';
import { buttonClass, createDialog } from '../../../ui';
import { createStemsDialogView } from './createStemsDialogView';

/**
 * Ask before separating a song, saying what it will do. Resolves true when the user separates,
 * false when they cancel.
 * @param {import('./createStemsDialogView').StemsDialogFacts} facts
 * @returns {Promise<boolean>}
 */
export function openStemsDialog(facts) {
  return new Promise(resolve => {
    let confirmed = false;
    const dialog = createDialog({
      title: LABEL.SEPARATE_STEMS,
      className: 'stems-dialog-window',
      closeLabel: LABEL.CLOSE,
      onClose: () => {
        dialog.destroy();
        resolve(confirmed);
      }
    });

    const $separate = document.createElement('button');
    $separate.type = 'button';
    $separate.className = buttonClass({ variant: 'primary' });
    $separate.textContent = LABEL.STEMS_SEPARATE;
    $separate.addEventListener('click', () => {
      confirmed = true;
      dialog.close();
    });

    const $cancel = document.createElement('button');
    $cancel.type = 'button';
    $cancel.className = buttonClass();
    $cancel.textContent = LABEL.CANCEL;
    $cancel.addEventListener('click', () => dialog.close());

    dialog.body.append(createStemsDialogView(facts));
    dialog.footer.append($cancel, $separate);
    dialog.open();
  });
}
