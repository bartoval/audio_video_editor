import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../lib', () => ({ downloadFromUrl: vi.fn(async () => {}) }));
vi.mock('../../../../services/workspace', () => ({ getUuid: () => 'project' }));
vi.mock('../../../../services/local/LocalMedia', () => ({
  audioRecord: vi.fn(),
  audioUrl: vi.fn(async id => `blob:${id}`),
  audioWav: vi.fn(async () => new Blob(['wav']))
}));

const { downloadAudio } = await import('../downloadAudio');
const { downloadFromUrl } = await import('../../../../lib');
const LocalMedia = await import('../../../../services/local/LocalMedia');

const song = { id: 'song.mp3', name: 'Song', format: 'mp3' };
const record = { media: { original: true }, metadata: { format: 'mp3', filename: 'Song.mp3' } };

describe('downloadAudio', () => {
  beforeEach(() => vi.clearAllMocks());

  it('downloads the file as it was imported', async () => {
    LocalMedia.audioRecord.mockResolvedValue(record);

    await downloadAudio(song, 'original');

    expect(downloadFromUrl).toHaveBeenCalledWith('blob:song.mp3', 'Song.mp3');
    expect(LocalMedia.audioWav).not.toHaveBeenCalled();
  });

  it('writes a WAV at the project rate on this device', async () => {
    LocalMedia.audioRecord.mockResolvedValue(record);

    await downloadAudio(song, 'wav');

    expect(LocalMedia.audioWav).toHaveBeenCalledWith('project', 'song.mp3');
    expect(downloadFromUrl).toHaveBeenCalledWith(expect.stringMatching(/^blob:/), 'Song.wav');
  });

  it('gives an audio made here, kept only conformed, as a WAV even when asked for the file', async () => {
    LocalMedia.audioRecord.mockResolvedValue({
      media: { original: false },
      metadata: { format: 'wav', filename: 'Song – Vocals.wav' }
    });

    await downloadAudio({ id: 'vocals.wav', name: 'Song – Vocals' }, 'original');

    expect(LocalMedia.audioWav).toHaveBeenCalledWith('project', 'vocals.wav');
    expect(downloadFromUrl).toHaveBeenCalledWith(
      expect.stringMatching(/^blob:/),
      'Song – Vocals.wav'
    );
  });

  it('gives a WAV file as it is', async () => {
    LocalMedia.audioRecord.mockResolvedValue({
      media: { original: true },
      metadata: { format: 'wav', filename: 'Take.wav' }
    });

    await downloadAudio({ id: 'take.wav', name: 'Take' }, 'wav');

    expect(downloadFromUrl).toHaveBeenCalledWith('blob:take.wav', 'Take.wav');
    expect(LocalMedia.audioWav).not.toHaveBeenCalled();
  });

  it('says so when the audio is not on this device, without asking the server', async () => {
    LocalMedia.audioRecord.mockResolvedValue(null);
    const fetch = vi.spyOn(globalThis, 'fetch');

    await expect(downloadAudio(song, 'wav')).rejects.toThrow('no longer on this device');
    expect(fetch).not.toHaveBeenCalled();
    expect(downloadFromUrl).not.toHaveBeenCalled();
  });
});
