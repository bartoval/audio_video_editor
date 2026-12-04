import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../local/LocalMedia', () => ({
  library: vi.fn(async () => ({ 'song.wav': { name: 'Song', duration: 12000 } }))
}));
vi.mock('../local/IndexedDB', () => ({ default: { getWorkspace: vi.fn() } }));

import { agentTools, runTool } from '../agentBridge';
import { createClip, createProject, project } from '../../project';

/** 0-10 s of song.wav at 1.5x: 15 s from 5 s */
const CLIP = createClip({
  id: 'a',
  rowId: 'r',
  audioId: 'song.wav',
  start: 5,
  source: { start: 0, end: 10 },
  stretch: 1.5
});

describe('agentBridge', () => {
  beforeEach(() => {
    project.load({ ...createProject(), rows: [{ id: 'r' }], clips: { a: CLIP } });
  });

  it('offers reading tools, one tool per command with its schema, and undo', () => {
    const tools = agentTools();
    const names = tools.map(tool => tool.name);

    expect(names).toEqual(
      expect.arrayContaining(['get_project', 'list_library', 'run_commands', 'undo', 'redo'])
    );
    expect(names).toContain('clip_split');
    expect(names).not.toContain('clip_restore');
    expect(names.every(name => /^[a-zA-Z0-9_-]{1,64}$/.test(name))).toBe(true);
    expect(tools.find(tool => tool.name === 'clip_split').inputSchema.required).toEqual([
      'clipId',
      'time'
    ]);
  });

  it('reads the project with the lengths computed from it', async () => {
    const described = await runTool('get_project');

    expect(described.clips.a.duration).toBe(15);
    expect(described.duration).toBe(20);
  });

  it('lists the library with durations in seconds', async () => {
    await expect(runTool('list_library')).resolves.toEqual([
      { id: 'song.wav', name: 'Song', duration: 12 }
    ]);
  });

  it('runs a command on the project, as one step the user can undo', async () => {
    await expect(
      runTool('clip_split', { clipId: 'a', time: 8, ids: ['l', 'r2'] })
    ).resolves.toEqual({ ok: true });

    expect(Object.keys(project.getProject().clips).sort()).toEqual(['l', 'r2']);
    project.undo();
    expect(Object.keys(project.getProject().clips)).toEqual(['a']);
  });

  it('says why a command cannot run', async () => {
    const result = await runTool('clip_setGain', { clipId: 'a', gain: 5 });

    expect(result).toEqual({
      ok: false,
      error: 'clip.setGain: gain must be 0 to 3.981 (+12 dB)'
    });
  });

  it('runs several commands as one step, or none of them', async () => {
    await runTool('run_commands', {
      commands: [
        { type: 'clip.setGain', clipId: 'a', gain: 0.5 },
        { type: 'marker.add', marker: { time: 3 } }
      ]
    });
    expect(project.getProject().markers).toHaveLength(1);

    project.undo();
    expect(project.getProject()).toMatchObject({ markers: [], clips: { a: { gain: 1 } } });

    const refused = await runTool('run_commands', {
      commands: [
        { type: 'clip.setGain', clipId: 'a', gain: 0.5 },
        { type: 'clip.setGain', clipId: 'missing', gain: 0.5 }
      ]
    });
    expect(refused.ok).toBe(false);
    expect(project.getProject().clips.a.gain).toBe(1);
  });

  it('answers an unknown tool with a reason', async () => {
    await expect(runTool('clip_fly')).resolves.toEqual({
      ok: false,
      error: 'Unknown tool "clip_fly"'
    });
  });
});
