import { describe, it, expect, vi, beforeEach } from 'vitest';

const records = vi.hoisted(() => []);
vi.mock('../local/IndexedDB', () => ({
  default: {
    getAllWorkspaces: async () => records,
    saveWorkspace: vi.fn(async (uuid, data) => records.push({ uuid, ...data }))
  }
}));

import { createProject, getProjects } from '../api';
import { LABEL } from '../../config/constants';

describe('api projects', () => {
  beforeEach(() => {
    records.length = 0;
  });

  it('keeps the kind a project was made for', async () => {
    const { uuid } = await createProject('Song sketch', 'music');

    expect(await getProjects()).toEqual([
      { uuid, title: 'Song sketch', kind: 'music', hasLocalState: true }
    ]);
  });

  it('gives a project made before kinds the one its video tells', async () => {
    records.push(
      { uuid: 'film', title: 'Film', videoInfo: { id: 'v.mp4' } },
      { uuid: 'song', title: '' }
    );

    expect((await getProjects()).map(({ uuid, title, kind }) => [uuid, title, kind])).toEqual([
      ['film', 'Film', 'video'],
      ['song', LABEL.UNTITLED, 'music']
    ]);
  });
});
