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
});
