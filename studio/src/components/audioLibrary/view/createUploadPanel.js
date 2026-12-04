import { createElement, formatBytes, show, hide } from '../../../lib';
import { CSS_CLASS } from '../../../config/ui';
import { icon } from '../../../ui';
import { LABEL } from '../../../config/constants';

export function createUploadPanel() {
  const $el = createElement('div', {
    className: 'upload-list stack stack--gap-sm hide',
    parent: document.body
  });

  let $totalBar = null;
  let $totalText = null;

  return {
    el: $el,

    show() {
      show($el, CSS_CLASS.HIDE);
    },

    hide() {
      hide($el, CSS_CLASS.HIDE);
      $el.innerHTML = '';
      $totalBar = null;
      $totalText = null;
    },

    createHeader(totalFiles) {
      const $header = createElement('div', {
        className: 'upload-summary stack stack--gap-sm',
        html: `
          <div class="split split--gap-sm">
            ${icon('file-earmark-music', { className: 'upload-summary__icon' })}
            <span class="upload-summary__text" data-ref="totalText">${LABEL.IMPORTING(0, totalFiles)}</span>
          </div>
          <progress class="progress" data-ref="totalBar" max="100" value="0"></progress>
        `,
        parent: $el
      });

      $totalBar = $header.querySelector('[data-ref="totalBar"]');
      $totalText = $header.querySelector('[data-ref="totalText"]');
    },

    createItem(file, index) {
      const $item = createElement('div', {
        className: 'upload-item split split--gap-sm',
        attributes: { 'data-index': index },
        html: `
          <div class="split__fill stack stack--gap-xs">
            <span class="upload-item__name"></span>
            <span class="upload-item__size">${formatBytes(file.size)}</span>
          </div>
          <progress class="progress progress--sm upload-item__bar" data-ref="bar" max="100" value="0"></progress>
          <span class="upload-item__status" data-ref="status">${LABEL.UPLOAD_QUEUED}</span>
        `,
        parent: $el
      });
      // As text: a file name is never markup
      $item.querySelector('.upload-item__name').textContent = file.name;

      return $item;
    },

    updateItemProgress(index, percent) {
      const $item = $el.querySelector(`[data-index="${index}"]`);
      if (!$item) return;

      $item.querySelector('[data-ref="bar"]').value = percent;
      $item.querySelector('[data-ref="status"]').textContent = `${Math.round(percent)}%`;
    },

    setItemState(index, state) {
      const $item = $el.querySelector(`[data-index="${index}"]`);
      if (!$item) return;

      const $bar = $item.querySelector('[data-ref="bar"]');
      const $status = $item.querySelector('[data-ref="status"]');
      // Colours and fading come from the state (library.css)
      $item.dataset.state = state;

      if ($bar) {
        // Busy (reading, decoding, saving): no value, the bar moves on its own
        if (['reading', 'decoding', 'saving'].includes(state)) {
          $bar.removeAttribute('value');
        } else {
          $bar.value = state === 'complete' || state === 'duplicate' ? 100 : 0;
        }
      }

      if ($status) {
        const statusMap = {
          reading: LABEL.UPLOAD_READING,
          decoding: LABEL.UPLOAD_DECODING,
          saving: LABEL.UPLOAD_SAVING,
          uploading: '0%',
          complete: '✓',
          duplicate: '!',
          error: '✗'
        };

        $status.textContent = statusMap[state] || '';
      }
    },

    setItemWarning(index, text) {
      const $item = $el.querySelector(`[data-index="${index}"]`);
      if (!$item) return;

      let $warn = $item.querySelector('[data-ref="warning"]');
      if (!$warn) {
        $warn = document.createElement('div');
        $warn.dataset.ref = 'warning';
        $warn.className = 'upload-item__warning';
        $item.appendChild($warn);
      }
      $warn.textContent = text;
    },

    updateTotalProgress(completedFiles, currentPercent, totalFiles) {
      if (!$totalBar || !$totalText) return;

      const currentFileProgress = currentPercent / 100;
      const totalProgress = ((completedFiles + currentFileProgress) / totalFiles) * 100;

      $totalBar.value = totalProgress;
      $totalText.textContent = `${LABEL.IMPORTING(completedFiles + 1, totalFiles)} (${Math.round(totalProgress)}%)`;
    },

    setComplete(successCount, totalFiles) {
      if ($totalText) {
        $totalText.textContent = LABEL.IMPORT_COMPLETE(successCount, totalFiles);
      }
    }
  };
}
