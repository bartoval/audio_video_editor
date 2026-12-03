import { describe, it, expect, vi } from 'vitest';
import { createStorageDetails } from '../view/createStorageDetails';
import { LABEL } from '../../../config/constants';
import { formatBytes } from '../../../lib';

const mb = 1024 * 1024;
const sizes = {
  audio: 30 * mb,
  video: 0,
  renders: 5 * mb,
  waveforms: mb,
  thumbnails: 0,
  exports: 0
};
const rows = el =>
  Array.from(el.querySelectorAll('.storage-details__row'), row => ({
    label: row.querySelector('dt').firstChild.textContent,
    size: row.querySelector('dd span').textContent
  }));
const create = () => createStorageDetails({ onCleanup: vi.fn(), onManage: vi.fn() });

describe('createStorageDetails', () => {
  it('shows how full the device is and the space of each kind of data', () => {
    const details = create();
    details.setState({ usage: 36 * mb, quota: 1024 * mb, persisted: true, sizes });

    expect(details.el.querySelector('[data-ref="summary"]').textContent).toBe(
      `${formatBytes(36 * mb)} ${LABEL.STORAGE_USED_OF} ${formatBytes(1024 * mb)}`
    );
    const $meter = details.el.querySelector('[data-ref="meter"]');
    expect([$meter.hidden, $meter.value, $meter.max]).toEqual([false, 36 * mb, 1024 * mb]);
    expect(rows(details.el)).toEqual([
      { label: LABEL.STORAGE_AUDIO, size: formatBytes(30 * mb) },
      { label: LABEL.STORAGE_VIDEO, size: '0 B' },
      { label: LABEL.STORAGE_RENDERS, size: formatBytes(5 * mb) },
      { label: LABEL.STORAGE_WAVEFORMS, size: formatBytes(mb) },
      { label: LABEL.STORAGE_THUMBNAILS, size: '0 B' },
      { label: LABEL.STORAGE_EXPORT, size: '0 B' }
    ]);
  });

  it('says it is measuring before the sizes arrive, and hides the meter without a quota', () => {
    const details = create();
    details.setState({ usage: 0, quota: 0, persisted: false });

    expect(rows(details.el).every(row => row.size === LABEL.STORAGE_MEASURING)).toBe(true);
    expect(details.el.querySelector('[data-ref="meter"]').hidden).toBe(true);
    expect(details.el.querySelector('[data-ref="note"]').textContent).toContain(
      LABEL.STORAGE_NOT_PERSISTED
    );
  });

  it('reports a cleanup and the manager', () => {
    const onCleanup = vi.fn();
    const onManage = vi.fn();
    const details = createStorageDetails({ onCleanup, onManage });

    details.el.querySelector('[data-action="cleanup"]').click();
    details.el.querySelector('[data-action="manage"]').click();

    expect(onCleanup).toHaveBeenCalledTimes(1);
    expect(onManage).toHaveBeenCalledTimes(1);
  });
});
