import { describe, it, expect, vi, afterEach } from 'vitest';
import * as JobTrackerService from '../JobTrackerService';

const stems = { type: 'stems', target: 'song.wav' };

describe('JobTrackerService', () => {
  afterEach(() => {
    JobTrackerService.getJobs().forEach(job => JobTrackerService.finish(job.jobId));
  });

  it('reports a job with its progress, and cancels it', () => {
    const onCancel = vi.fn();
    const changes = [];
    const unsubscribe = JobTrackerService.subscribe(jobs => changes.push(jobs));

    JobTrackerService.track('job', stems, { onCancel });
    expect(changes.at(-1)).toEqual([{ jobId: 'job', ...stems, progress: 0 }]);

    JobTrackerService.setProgress('job', 0.4);
    expect(JobTrackerService.find('stems', 'song.wav').progress).toBe(0.4);

    JobTrackerService.cancel('job');
    expect(onCancel).toHaveBeenCalledOnce();
    expect(changes.at(-1)).toEqual([]);

    unsubscribe();
    JobTrackerService.track('other', stems, { onCancel });
    expect(changes).toHaveLength(3);
  });

  it('finds a job by its type and target only', () => {
    JobTrackerService.track('job', stems, { onCancel: vi.fn() });

    expect(JobTrackerService.find('scenes', 'song.wav')).toBeUndefined();
    expect(JobTrackerService.find('stems', 'other.wav')).toBeUndefined();
  });

  it('ends a finished job without cancelling it', () => {
    const onCancel = vi.fn();
    JobTrackerService.track('job', stems, { onCancel });
    JobTrackerService.finish('job');
    expect(onCancel).not.toHaveBeenCalled();
    expect(JobTrackerService.getJobs()).toEqual([]);
  });

  it('reports progress in whole percents only', () => {
    const changes = [];
    JobTrackerService.track('job', stems, { onCancel: vi.fn() });
    const unsubscribe = JobTrackerService.subscribe(jobs => changes.push(jobs[0].progress));

    [0.401, 0.404, 0.41, 0.4149].forEach(done => JobTrackerService.setProgress('job', done));
    unsubscribe();

    expect(changes).toEqual([0.4, 0.41]);
  });

  it('ignores progress for a job it does not know', () => {
    JobTrackerService.setProgress('unknown', 0.5);
    expect(JobTrackerService.getJobs()).toEqual([]);
  });

  it('reports a download in whole megabytes, until the work starts', () => {
    const megabyte = 2 ** 20;
    const changes = [];
    JobTrackerService.track('job', stems, { onCancel: vi.fn() });
    const unsubscribe = JobTrackerService.subscribe(jobs => changes.push(jobs[0].download));

    [0.2, 0.9, 1.1, 2].forEach(megabytes =>
      JobTrackerService.setDownload('job', megabytes * megabyte, 3 * megabyte)
    );
    // The work starts at 0: the download is over
    JobTrackerService.setProgress('job', 0);
    unsubscribe();

    // Whole megabytes as shown (rounded): 0.9 already reads 1, so 1.1 brings nothing new
    expect(changes).toEqual([
      { received: 0.2 * megabyte, total: 3 * megabyte },
      { received: 0.9 * megabyte, total: 3 * megabyte },
      { received: 2 * megabyte, total: 3 * megabyte },
      undefined
    ]);
  });
});
