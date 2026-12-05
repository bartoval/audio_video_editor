import { describe, it, expect, vi } from 'vitest';

vi.mock('mediabunny', () => ({
  ALL_FORMATS: [],
  BlobSource: class {},
  Input: class {
    getPrimaryAudioTrack = async () => ({ sampleRate: 44100 });
    dispose() {}
  }
}));
vi.mock('../../lib/audio/engine', () => ({
  decode: vi.fn(async () => ({
    sampleRate: 44100,
    numberOfChannels: 2,
    getChannelData: () => new Float32Array(4)
  }))
}));
vi.mock('../../lib/stems/model', () => ({
  HTDEMUCS: { bytes: 1 },
  SCNET_LARGE: { bytes: 1, manifest: {} },
  isModelStored: vi.fn(async () => true),
  loadModel: vi.fn(async () => new ArrayBuffer(0))
}));
vi.mock('../../lib/stems/stems', () => {
  const separator = () => ({
    ready: Promise.resolve(),
    separate: async (channels, _rate, { onOutput }) => {
      await onOutput({ stems: [channels, channels, channels, channels] });
    },
    destroy: vi.fn()
  });
  return { createCpuStemSeparator: separator, createGpuStemSeparator: separator };
});
vi.mock('../local/TempWav', () => ({
  clearTempFiles: vi.fn(async () => {}),
  createTempWav: vi.fn(async () => ({
    write: vi.fn(async () => {}),
    finish: vi.fn(async () => new Blob()),
    remove: vi.fn(async () => {})
  }))
}));
vi.mock('../local/LocalMedia', () => ({
  audioFile: vi.fn(async () => new Blob()),
  importAudio: vi.fn(async (file, _uuid, _folder, stem) => ({
    metadata: { id: `id-${stem.stem}`, name: file.name, duration: 4000 }
  }))
}));
vi.mock('../workspace', () => ({ getUuid: () => 'project' }));

const { separateAudio } = await import('../StemsService');
const { STEMS } = await import('../../lib/stems/separate');

describe('StemsService', () => {
  it('returns each stem made with what it carries: its bus in the Mixer shows it', async () => {
    const stems = await separateAudio({ id: 'song', name: 'Song' }, { engine: 'cpu' });

    expect(stems.map(({ stem }) => stem)).toEqual(STEMS);
    expect(stems[0]).toEqual({
      id: `id-${STEMS[0]}`,
      label: expect.stringContaining('Song'),
      duration: 4,
      stem: STEMS[0]
    });
  });
});
