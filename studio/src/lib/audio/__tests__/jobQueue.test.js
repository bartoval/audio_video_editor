import { describe, it, expect } from 'vitest';
import { createJobQueue } from '../AudioWorker';

/** A promise resolved by hand */
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });

  return { promise, resolve, reject };
};

describe('createJobQueue', () => {
  it('starts a job only when the previous one is done, each with its own result', async () => {
    const queue = createJobQueue();
    const first = deferred();
    const started = [];

    const a = queue(() => {
      started.push('a');
      return first.promise;
    });
    const b = queue(async () => {
      started.push('b');
      return 'audio of b';
    });

    await Promise.resolve();
    expect(started).toEqual(['a']);

    first.resolve('audio of a');

    await expect(a).resolves.toBe('audio of a');
    await expect(b).resolves.toBe('audio of b');
    expect(started).toEqual(['a', 'b']);
  });

  it('runs the next job after one that failed', async () => {
    const queue = createJobQueue();

    const failed = queue(() => Promise.reject(new Error('worker error')));
    const next = queue(async () => 'ok');

    await expect(failed).rejects.toThrow('worker error');
    await expect(next).resolves.toBe('ok');
  });
});
