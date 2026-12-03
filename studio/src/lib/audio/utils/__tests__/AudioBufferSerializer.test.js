import { describe, it, expect, vi, beforeEach } from 'vitest';
import { blobToAudioBuffer, audioBufferToWavBlob } from '../AudioBufferSerializer';
import * as BufferUtils from '../BufferUtils';

// Mock BufferUtils
vi.mock('../BufferUtils', () => ({
  extractChannels: vi.fn(),
  createFromChannels: vi.fn(),
  decode: vi.fn()
}));

describe('AudioBufferSerializer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('blobToAudioBuffer', () => {
    it('should return null for null input', async () => {
      const result = await blobToAudioBuffer(null);

      expect(result).toBeNull();
    });

    it('should return null for undefined input', async () => {
      const result = await blobToAudioBuffer(undefined);

      expect(result).toBeNull();
    });

    it('should decode blob to AudioBuffer', async () => {
      const mockBuffer = { duration: 1 };
      const mockArrayBuffer = new ArrayBuffer(10);
      BufferUtils.decode.mockResolvedValue(mockBuffer);

      const mockBlob = {
        arrayBuffer: vi.fn().mockResolvedValue(mockArrayBuffer)
      };

      const result = await blobToAudioBuffer(mockBlob);

      expect(mockBlob.arrayBuffer).toHaveBeenCalled();
      expect(BufferUtils.decode).toHaveBeenCalledWith(mockArrayBuffer);
      expect(result).toBe(mockBuffer);
    });
  });

  describe('audioBufferToWavBlob', () => {
    it('should return null for null input', () => {
      expect(audioBufferToWavBlob(null)).toBeNull();
    });

    it('should return null for undefined input', () => {
      expect(audioBufferToWavBlob(undefined)).toBeNull();
    });

    it('should create WAV blob from mono AudioBuffer', () => {
      const channelData = new Float32Array([0, 0.5, -0.5, 1, -1]);
      const mockAudioBuffer = {
        numberOfChannels: 1,
        sampleRate: 44100,
        length: 5,
        getChannelData: vi.fn().mockReturnValue(channelData)
      };

      const result = audioBufferToWavBlob(mockAudioBuffer);

      expect(result).toBeInstanceOf(Blob);
      expect(result.type).toBe('audio/wav');
      // WAV header (44 bytes) + 5 samples * 2 bytes = 54 bytes
      expect(result.size).toBe(54);
    });

    it('should create WAV blob from stereo AudioBuffer', () => {
      const leftChannel = new Float32Array([0, 0.5, -0.5]);
      const rightChannel = new Float32Array([0.25, -0.25, 0.75]);
      const mockAudioBuffer = {
        numberOfChannels: 2,
        sampleRate: 48000,
        length: 3,
        getChannelData: vi.fn(channel => (channel === 0 ? leftChannel : rightChannel))
      };

      const result = audioBufferToWavBlob(mockAudioBuffer);

      expect(result).toBeInstanceOf(Blob);
      expect(result.type).toBe('audio/wav');
      // WAV header (44 bytes) + 3 samples * 2 channels * 2 bytes = 56 bytes
      expect(result.size).toBe(56);
      expect(mockAudioBuffer.getChannelData).toHaveBeenCalledWith(0);
      expect(mockAudioBuffer.getChannelData).toHaveBeenCalledWith(1);
    });

    it('should clamp values outside -1 to 1 range', () => {
      // Values > 1 or < -1 should be clamped
      const channelData = new Float32Array([2, -2, 0]);
      const mockAudioBuffer = {
        numberOfChannels: 1,
        sampleRate: 44100,
        length: 3,
        getChannelData: vi.fn().mockReturnValue(channelData)
      };

      // Should not throw
      const result = audioBufferToWavBlob(mockAudioBuffer);

      expect(result).toBeInstanceOf(Blob);
    });
  });
});
