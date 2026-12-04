// @ts-check

/**
 * Signals: values that know who reads them, so the DOM updates only where they changed (ADR 012).
 *
 * signal(value) holds a value, computed(fn) derives one, effect(fn) reruns when what it read
 * changes, batch(fn) groups writes into one update, fromStore(store, read) turns a store into
 * a signal. Effects run synchronously after the write (or after the outermost batch).
 */

/**
 * Something that can be read and tracked: a signal, a computed or a store.
 * @typedef {{ observers: Set<Observer>, unobserved?: () => void }} Source
 */

/**
 * Something that reads sources and reacts when they change: an effect or a computed.
 * @typedef {{ sources: Set<Source>, notify: () => void }} Observer
 */

/**
 * @template T
 * @typedef {{ get: () => T, peek: () => T }} ReadonlySignal
 */

/**
 * @template T
 * @typedef {ReadonlySignal<T> & { set: (value: T) => void, update: (change: (value: T) => T) => void }} Signal
 */

/** Effects rerun in one flush; more rounds means an effect keeps changing what it reads */
const MAX_FLUSH_ROUNDS = 100;

/** @type {Observer | null} */
let current = null;
let batchDepth = 0;
let flushing = false;
/** @type {Set<{ run: () => void }>} */
const queue = new Set();
/**
 * Sources that lost their last reader. Released after the update, since a rerunning effect
 * drops its sources and reads them again.
 * @type {Set<Source>}
 */
const orphans = new Set();

/** @param {Source} source */
function track(source) {
  if (!current) {
    return;
  }

  source.observers.add(current);
  current.sources.add(source);
}

/** @param {Observer} observer */
function untrack(observer) {
  for (const source of observer.sources) {
    source.observers.delete(observer);

    if (source.observers.size === 0 && source.unobserved) {
      orphans.add(source);
    }
  }

  observer.sources.clear();
}

function releaseOrphans() {
  for (const source of orphans) {
    orphans.delete(source);

    if (source.observers.size === 0) {
      source.unobserved?.();
    }
  }
}

/** @param {Source} source */
function notify(source) {
  batch(() => {
    for (const observer of source.observers) {
      observer.notify();
    }
  });
}

function flush() {
  if (flushing) {
    return;
  }

  flushing = true;

  try {
    for (let round = 0; queue.size > 0; round++) {
      if (round === MAX_FLUSH_ROUNDS) {
        queue.clear();
        throw new Error('signal: effects keep changing what they read');
      }

      const effects = [...queue];
      queue.clear();

      for (const effect of effects) {
        try {
          effect.run();
        } catch (error) {
          console.error('[signal] Effect error:', error);
        }
      }
    }
  } finally {
    flushing = false;
  }
}

/**
 * Runs `read` with `observer` as the one tracking what it reads.
 * @template T
 * @param {Observer} observer
 * @param {() => T} read
 * @returns {T}
 */
function trackedBy(observer, read) {
  const previous = current;
  current = observer;

  try {
    return read();
  } finally {
    current = previous;
  }
}

/**
 * Groups writes: effects run once, after the outermost batch.
 * @template T
 * @param {() => T} write
 * @returns {T}
 */
export function batch(write) {
  batchDepth++;

  try {
    return write();
  } finally {
    batchDepth--;

    if (batchDepth === 0) {
      try {
        flush();
      } finally {
        releaseOrphans();
      }
    }
  }
}

/**
 * Reads signals without tracking them.
 * @template T
 * @param {() => T} read
 * @returns {T}
 */
export function untracked(read) {
  const previous = current;
  current = null;

  try {
    return read();
  } finally {
    current = previous;
  }
}

/**
 * A value that notifies its readers when it changes (compared with Object.is).
 * @template T
 * @param {T} initial
 * @returns {Signal<T>}
 */
export function signal(initial) {
  let value = initial;
  /** @type {Source} */
  const source = { observers: new Set() };

  /** @param {T} next */
  const set = next => {
    if (Object.is(next, value)) {
      return;
    }

    value = next;
    notify(source);
  };

  return {
    get() {
      track(source);

      return value;
    },
    peek: () => value,
    set,
    update: change => set(change(value))
  };
}

/**
 * A value derived from other signals, recomputed lazily when one of them changed.
 * @template T
 * @param {() => T} derive
 * @returns {ReadonlySignal<T>}
 */
export function computed(derive) {
  /** @type {T} */
  let value;
  let dirty = true;

  /** @type {Source & Observer} */
  const node = {
    observers: new Set(),
    sources: new Set(),
    notify() {
      dirty = true;

      for (const observer of node.observers) {
        observer.notify();
      }
    },
    // Nobody reads it anymore: let go of its sources so it can be collected
    unobserved() {
      untrack(node);
      dirty = true;
    }
  };

  const read = () => {
    if (dirty) {
      untrack(node);
      value = trackedBy(node, derive);
      dirty = false;
    }

    return value;
  };

  return {
    get() {
      track(node);

      return read();
    },
    peek: () => untracked(read)
  };
}

/**
 * Runs `run` now and again whenever a signal it read changes; it may return a cleanup.
 * @param {() => void | (() => void)} run
 * @returns {() => void} dispose
 */
export function effect(run) {
  /** @type {(() => void) | undefined} */
  let cleanup;
  let disposed = false;

  const node = {
    /** @type {Set<Source>} */
    sources: new Set(),
    notify() {
      queue.add(node);
    },
    run() {
      if (disposed) {
        return;
      }

      untrack(node);
      cleanup?.();
      const result = trackedBy(node, run);
      // An arrow body like `() => ($el.textContent = text.get())` returns a value, not a cleanup
      cleanup = typeof result === 'function' ? result : undefined;
    }
  };

  batch(() => node.run());

  return () =>
    batch(() => {
      disposed = true;
      queue.delete(node);
      untrack(node);
      cleanup?.();
    });
}

/**
 * A store's value as a signal: subscribes while something reads it, unsubscribes after.
 * @template T
 * @param {{ subscribe: (listener: () => void) => () => void }} store
 * @param {() => T} read - picks the value from the store
 * @returns {ReadonlySignal<T>}
 */
export function fromStore(store, read) {
  /** @type {T} */
  let value;
  /** @type {(() => void) | null} */
  let unsubscribe = null;

  /** @type {Source} */
  const source = {
    observers: new Set(),
    unobserved() {
      unsubscribe?.();
      unsubscribe = null;
    }
  };

  const listen = () => {
    value = untracked(read);
    unsubscribe = store.subscribe(() => {
      const next = untracked(read);

      if (Object.is(next, value)) {
        return;
      }

      value = next;
      notify(source);
    });
  };

  return {
    get() {
      if (!current) {
        return untracked(read);
      }

      if (!unsubscribe) {
        listen();
      }

      track(source);

      return value;
    },
    peek: () => untracked(read)
  };
}
