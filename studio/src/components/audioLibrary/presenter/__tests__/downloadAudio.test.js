import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../lib', () => ({ downloadFromUrl: vi.fn(async () => {}) }));
vi.mock('../../../../services/workspace', () => ({ getUuid: () => 'project' }));
vi.mock('../../../../services/local/LocalMedia', () => ({
  audioRecord: vi.fn(),
  audioUrl: vi.fn(async id => `blob:${id}`)
}));
vi.mock('../../../../lib/audio/utils/AudioBufferSerializer', () => ({
  blobToAudioBuffer: vi.fn(async () => 'decoded'),
  audioBufferToWavBlob: vi.fn(() => new Blob(['wav']))
}));

const { downloadAudio } = await import('../downloadAudio');
const { downloadFromUrl } = await import('../../../../lib');
const LocalMedia = await import('../../../../services/local/LocalMedia');
const Serializer = await import('../../../../lib/audio/utils/AudioBufferSerializer');

const song = { id: 'song.mp3', name: 'Song', format: 'mp3' };
const record = { blob: new Blob(['mp3']), metadata: { format: 'mp3', filename: 'Song.mp3' } };

describe('downloadAudio', () => {
  beforeEach(() => vi.clearAllMocks());

  it('downloads the file as it was imported', async () => {
    LocalMedia.audioRecord.mockResolvedValue(record);

    await downloadAudio(song, 'original');

    expect(downloadFromUrl).toHaveBeenCalledWith('blob:song.mp3', 'Song.mp3');
    expect(Serializer.blobToAudioBuffer).not.toHaveBeenCalled();
  });

  it('writes a WAV on this device from the decoded audio', async () => {
    LocalMedia.audioRecord.mockResolvedValue(record);

    await downloadAudio(song, 'wav');

    expect(Serializer.blobToAudioBuffer).toHaveBeenCalledWith(record.blob);
    expect(Serializer.audioBufferToWavBlob).toHaveBeenCalledWith('decoded');
    expect(downloadFromUrl).toHaveBeenCalledWith(expect.stringMatching(/^blob:/), 'Song.wav');
  });

  it('gives a WAV file as it is', async () => {
    LocalMedia.audioRecord.mockResolvedValue({
      blob: new Blob(['wav']),
      metadata: { format: 'wav', filename: 'Take.wav' }
    });

    await downloadAudio({ id: 'take.wav', name: 'Take' }, 'wav');

    expect(downloadFromUrl).toHaveBeenCalledWith('blob:take.wav', 'Take.wav');
    expect(Serializer.blobToAudioBuffer).not.toHaveBeenCalled();
  });

  it('says so when the audio is not on this device, without asking the server', async () => {
    LocalMedia.audioRecord.mockResolvedValue(null);
    const fetch = vi.spyOn(globalThis, 'fetch');

    await expect(downloadAudio(song, 'wav')).rejects.toThrow('no longer on this device');
    expect(fetch).not.toHaveBeenCalled();
    expect(downloadFromUrl).not.toHaveBeenCalled();
  });
});
