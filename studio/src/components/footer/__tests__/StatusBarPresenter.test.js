import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const engine = vi.hoisted(() => {
  const listeners = new Set();
  let status = { clips: {}, playback: { overloaded: false, behindMs: 0, glitches: null } };
  return {
    status: {
      get: () => status,
      subscribe: listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
    },
    /** @param {boolean} overloaded */
    play(overloaded) {
      status = { ...status, playback: { ...status.playback, overloaded } };
      listeners.forEach(listener => listener(status));
    },
    listeners
  };
});

vi.mock('../../../services/audioEngine', () => ({
  default: engine,
  outputInfo: () => ({ sampleRate: 48000, latency: 0.012 })
}));
vi.mock('../../../services/local', () => ({
  Storage: { estimate: async () => null, breakdown: async () => ({}) }
}));
vi.mock('../../../services/GpuStatus', () => ({ gpuStatus: () => new Promise(() => {}) }));
vi.mock('../../storage', () => ({ StoragePresenter: class {} }));

import StatusBarPresenter from '../StatusBarPresenter';
import { uiStore } from '../../../store';
import { LABEL } from '../../../config/constants';

describe('StatusBarPresenter Advanced', () => {
  let container;
  let presenter;
  const $output = () => container.querySelector('[data-ref="output"]');
  const $behind = () => container.querySelector('[data-ref="behind"]');

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    uiStore.actions.setAdvanced(true);
  });

  afterEach(() => {
    presenter?.destroy();
    container.remove();
    engine.play(false);
  });

  it('shows nothing of the output in a project without Advanced', () => {
    presenter = new StatusBarPresenter(container);
    engine.play(true);

    expect($output().hidden).toBe(true);
    expect($behind().hidden).toBe(true);
  });

  it('shows the output while Advanced is on, and warns while playback falls behind', () => {
    presenter = new StatusBarPresenter(container, { advanced: true });

    expect($output().textContent).toBe(
      LABEL.AUDIO_OUTPUT.replace('{rate}', '48').replace('{latency}', '12')
    );
    expect($behind().hidden).toBe(true);

    engine.play(true);
    expect($behind().hidden).toBe(false);

    uiStore.actions.setAdvanced(false);
    expect($output().hidden).toBe(true);
    expect($behind().hidden).toBe(true);
  });

  it('stops following the engine when destroyed', () => {
    presenter = new StatusBarPresenter(container, { advanced: true });
    presenter.destroy();
    presenter = null;

    expect(engine.listeners.size).toBe(0);
  });
});
