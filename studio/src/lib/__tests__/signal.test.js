import { describe, it, expect, vi } from 'vitest';
import { signal, computed, effect, batch, untracked, fromStore } from '../signal';
import { createStore } from '../../store/createStore';

describe('signal', () => {
  it('reads, sets and updates a value', () => {
    const count = signal(1);

    count.set(2);
    count.update(value => value + 1);

    expect(count.get()).toBe(3);
    expect(count.peek()).toBe(3);
  });
});

describe('effect', () => {
  it('runs now and again when a signal it read changes', () => {
    const count = signal(0);
    const seen = [];

    effect(() => {
      seen.push(count.get());
    });
    count.set(1);
    count.set(1);

    expect(seen).toEqual([0, 1]);
  });

  it('follows only what it read on its last run', () => {
    const showName = signal(true);
    const name = signal('a');
    const run = vi.fn(() => (showName.get() ? name.get() : ''));

    effect(run);
    showName.set(false);
    name.set('b');

    expect(run).toHaveBeenCalledTimes(2);
  });

  it('runs its cleanup before rerunning and when disposed', () => {
    const count = signal(0);
    const cleanup = vi.fn();
    const dispose = effect(() => {
      count.get();

      return cleanup;
    });

    count.set(1);
    expect(cleanup).toHaveBeenCalledTimes(1);

    dispose();
    count.set(2);
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it('does not track reads inside untracked', () => {
    const count = signal(0);
    const run = vi.fn(() => untracked(() => count.get()));

    effect(run);
    count.set(1);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('keeps the other effects running when one throws', () => {
    const count = signal(0);
    const seen = [];
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    effect(() => {
      if (count.get() === 1) {
        throw new Error('boom');
      }
    });
    effect(() => {
      seen.push(count.get());
    });
    count.set(1);

    expect(seen).toEqual([0, 1]);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('stops an effect that keeps changing what it reads', () => {
    const count = signal(0);

    expect(() =>
      effect(() => {
        count.set(count.get() + 1);
      })
    ).toThrow(/keep changing/);
  });
});

describe('batch', () => {
  it('runs effects once after the outermost batch', () => {
    const first = signal('a');
    const last = signal('b');
    const seen = [];

    effect(() => {
      seen.push(first.get() + last.get());
    });
    batch(() => {
      first.set('c');
      batch(() => last.set('d'));
      expect(seen).toEqual(['ab']);
    });

    expect(seen).toEqual(['ab', 'cd']);
  });
});

describe('computed', () => {
  it('derives lazily and only when a source changed', () => {
    const count = signal(2);
    const derive = vi.fn(() => count.get() * 2);
    const double = computed(derive);

    expect(derive).not.toHaveBeenCalled();
    expect(double.get()).toBe(4);
    expect(double.get()).toBe(4);
    expect(derive).toHaveBeenCalledTimes(1);

    count.set(3);
    expect(double.peek()).toBe(6);
  });

  it('updates the effects that read it, once per change', () => {
    const count = signal(1);
    const double = computed(() => count.get() * 2);
    const seen = [];

    effect(() => {
      seen.push(`${count.get()}:${double.get()}`);
    });
    count.set(2);

    expect(seen).toEqual(['1:2', '2:4']);
  });

  it('lets go of its sources when nobody reads it', () => {
    const count = signal(1);
    const derive = vi.fn(() => count.get());
    const copy = computed(derive);
    const dispose = effect(() => {
      copy.get();
    });

    dispose();
    count.set(2);

    expect(derive).toHaveBeenCalledTimes(1);
  });
});

describe('fromStore', () => {
  it('follows a store while an effect reads it', () => {
    const store = createStore({ tool: 'select', zoom: 1 });
    const tool = fromStore(store, () => store.getState().tool);
    const seen = [];

    const dispose = effect(() => {
      seen.push(tool.get());
    });
    store.setState({ zoom: 2 });
    store.setState({ tool: 'cut' });

    expect(seen).toEqual(['select', 'cut']);

    dispose();
    store.setState({ tool: 'split' });
    expect(seen).toEqual(['select', 'cut']);
  });

  it('subscribes once while read and unsubscribes after the last reader', () => {
    const store = createStore({ tool: 'select' });
    const subscribe = vi.spyOn(store, 'subscribe');
    const tool = fromStore(store, () => store.getState().tool);

    expect(tool.get()).toBe('select');
    expect(subscribe).not.toHaveBeenCalled();

    const dispose = effect(() => {
      tool.get();
    });
    store.setState({ tool: 'cut' });
    store.setState({ tool: 'split' });
    expect(subscribe).toHaveBeenCalledTimes(1);

    dispose();
    const unsubscribe = subscribe.mock.results[0].value;
    expect(unsubscribe()).toBe(false);
  });
});
