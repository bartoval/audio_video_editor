import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createStatusBarView } from '../view/createStatusBarView';
import { LABEL } from '../../../config/constants';
import { formatBytes } from '../../../lib';

describe('createStatusBarView', () => {
  let container;
  let view;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    view?.destroy();
    container.remove();
  });

  it('has no agent switch unless asked for', () => {
    view = createStatusBarView(container);

    expect(container.querySelector('[data-ref="agent-toggle"]')).toBeNull();
    expect(() => view.setState({ agent: 'connected' })).not.toThrow();
  });

  it('shows the agent switch and its status when asked for', () => {
    view = createStatusBarView(container, { showAgent: true });
    view.setState({ agent: 'connected' });

    expect(container.querySelector('[data-ref="agent-toggle"]').checked).toBe(true);
  });

  const gpuDetails = () =>
    Array.from(
      document.querySelectorAll('.statusbar-popover[aria-label="GPU"] p'),
      p => p.textContent
    );

  it('says the GPU is on, with its name and the video decoding in its details', () => {
    view = createStatusBarView(container);
    const $gpu = container.querySelector('[data-ref="gpu"]');
    expect($gpu.hidden).toBe(true);

    view.setState({ gpu: { webgpu: 'on', adapter: 'nvidia ada', videoDecode: 'software' } });

    expect($gpu.hidden).toBe(false);
    expect($gpu.textContent.trim()).toBe(LABEL.GPU_ON);
    expect($gpu.getAttribute('aria-haspopup')).toBe('dialog');
    expect(gpuDetails()).toEqual([
      `${LABEL.GPU_WEBGPU_ON}: nvidia ada.`,
      LABEL.GPU_DECODE_SOFTWARE
    ]);
  });

  it('says WebGPU is off, as information, and in its details that stems need it', () => {
    view = createStatusBarView(container);
    view.setState({ gpu: { webgpu: 'disabled', adapter: '', videoDecode: 'hardware' } });
    const $gpu = container.querySelector('[data-ref="gpu"]');

    expect($gpu.textContent.trim()).toBe(LABEL.GPU_DISABLED);
    // Not a warning: stems say so when asked for
    expect($gpu.querySelector('.icon-info-circle')).not.toBeNull();
    expect(gpuDetails()).toEqual([
      `${LABEL.GPU_WEBGPU_DISABLED}.`,
      LABEL.GPU_STEMS,
      LABEL.GPU_DECODE_HARDWARE
    ]);
  });

  it('tells a browser without WebGPU from one where it is turned off', () => {
    view = createStatusBarView(container);
    view.setState({ gpu: { webgpu: 'unsupported', adapter: '', videoDecode: 'unknown' } });

    expect(container.querySelector('[data-ref="gpu"]').textContent.trim()).toBe(
      LABEL.GPU_UNSUPPORTED
    );
  });

  it('shows the space left, and opens what takes the space', () => {
    view = createStatusBarView(container);
    const mb = 1024 * 1024;
    view.setState({ storage: { usage: 36 * mb, quota: 1024 * mb, persisted: false } });
    const $storage = container.querySelector('[data-ref="storage"]');

    expect($storage.textContent.trim()).toBe(`${formatBytes(988 * mb)} ${LABEL.STORAGE_FREE}`);
    // Plenty left: no warning, even though the browser may clear the data (the details say so)
    expect(container.querySelector('[data-ref="storage-warning"]').hidden).toBe(true);
    expect($storage.getAttribute('aria-haspopup')).toBe('dialog');

    // The details arrive when they open (StatusBarPresenter measures them)
    view.setState({
      storageDetails: {
        usage: 36 * mb,
        quota: 1024 * mb,
        persisted: false,
        sizes: { audio: 36 * mb, video: 0, renders: 0, waveforms: 0, thumbnails: 0, exports: 0 }
      }
    });
    const $details = document.querySelector(`[aria-label="${LABEL.STORAGE_DETAILS}"]`);
    expect($details.querySelector('[data-ref="summary"]').textContent).toBe(
      `${formatBytes(36 * mb)} ${LABEL.STORAGE_USED_OF} ${formatBytes(1024 * mb)}`
    );
  });

  it('asks for the storage details when they open, and closes them for a cleanup or the manager', () => {
    const onStorageDetails = vi.fn();
    const onStorageCleanup = vi.fn();
    const onStorageManage = vi.fn();
    view = createStatusBarView(container);
    view.bind({ onStorageDetails, onStorageCleanup, onStorageManage });
    const $details = document.querySelector(`[aria-label="${LABEL.STORAGE_DETAILS}"]`);
    // jsdom has no Popover API: closing reports itself the way the browser would
    $details.hidePopover = vi.fn(() => {
      $details.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState: 'closed' }));
      $details.dispatchEvent(Object.assign(new Event('toggle'), { newState: 'closed' }));
    });
    const openDetails = () => {
      $details.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState: 'open' }));
      $details.dispatchEvent(Object.assign(new Event('toggle'), { newState: 'open' }));
    };

    openDetails();
    expect(onStorageDetails).toHaveBeenCalled();
    $details.querySelector('[data-action="cleanup"]').click();
    expect(onStorageCleanup).toHaveBeenCalled();

    openDetails();
    $details.querySelector('[data-action="manage"]').click();
    expect(onStorageManage).toHaveBeenCalled();
    expect($details.hidePopover).toHaveBeenCalledTimes(2);
  });

  it('takes its popovers away with it', () => {
    view = createStatusBarView(container);
    view.destroy();
    view = null;

    expect(document.querySelectorAll('.statusbar-popover')).toHaveLength(0);
  });

  it('warns once the space is running out: under a tenth of the quota left', () => {
    view = createStatusBarView(container);
    const gb = 1024 ** 3;
    view.setState({ storage: { usage: 9.5 * gb, quota: 10 * gb, persisted: true } });

    expect(container.querySelector('[data-ref="storage-warning"]').hidden).toBe(false);
    expect(container.querySelector('[data-ref="storage"]').classList.contains('is-low')).toBe(true);
  });

  it('shows the space used when the browser gives no quota', () => {
    view = createStatusBarView(container);
    view.setState({ storage: { usage: 2048, quota: 0, persisted: true } });

    expect(container.querySelector('[data-ref="storage"]').textContent.trim()).toBe(
      `${formatBytes(2048)} ${LABEL.STORAGE_USED}`
    );
  });

  it('shows no output or warning until Advanced asks for them', () => {
    view = createStatusBarView(container);

    expect(container.querySelector('[data-ref="output"]').hidden).toBe(true);
    expect(container.querySelector('[data-ref="behind"]').hidden).toBe(true);
  });

  it('shows the output rate and latency, and hides them when Advanced is off', () => {
    view = createStatusBarView(container);
    const $output = container.querySelector('[data-ref="output"]');

    view.setState({ output: { sampleRate: 48000, latency: 0.0123 } });
    expect($output.hidden).toBe(false);
    expect($output.textContent).toBe(
      LABEL.AUDIO_OUTPUT.replace('{rate}', '48').replace('{latency}', '12')
    );

    view.setState({ output: { sampleRate: 44100, latency: 0.02 } });
    expect($output.textContent).toBe(
      LABEL.AUDIO_OUTPUT.replace('{rate}', '44.1').replace('{latency}', '20')
    );

    view.setState({ output: null });
    expect($output.hidden).toBe(true);
  });

  it('warns only while playback falls behind', () => {
    view = createStatusBarView(container);
    const $behind = container.querySelector('[data-ref="behind"]');

    view.setState({ behind: true });
    expect($behind.hidden).toBe(false);
    expect($behind.textContent).toContain(LABEL.PLAYBACK_BEHIND);

    view.setState({ behind: false });
    expect($behind.hidden).toBe(true);
  });
});
