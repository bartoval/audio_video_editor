import { describe, it, expect } from 'vitest';
import AudioUploader from '../AudioUploader';

const file = name => new File(['x'], name);

describe('AudioUploader', () => {
  it('takes every format the import reads, by its extension, and nothing else', () => {
    const uploader = new AudioUploader();
    const names = [
      'a.mp3',
      'b.WAV',
      'c.flac',
      'd.m4a',
      'e.ogg',
      'f.opus',
      'g.aif',
      'h.aiff',
      'i.aifc'
    ];

    expect(names.filter(name => uploader.isValidAudioFile(file(name)))).toEqual(names);
    expect(uploader.isValidAudioFile(file('notes.txt'))).toBe(false);
  });
});
