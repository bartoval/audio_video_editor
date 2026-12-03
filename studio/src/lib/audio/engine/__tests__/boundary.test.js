// @ts-check
/**
 * The audio engine's boundary (ADR 015, section 4): outside src/lib/audio/ nothing creates an
 * audio context or an audio node, loads a worklet or decodes audio.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import process from 'node:process';

/** Tests run from the app's folder */
const SRC = join(process.cwd(), 'src');
const ENGINE = join(SRC, 'lib', 'audio');

const NODES =
  'Gain|BiquadFilter|Analyser|AudioBufferSource|StereoPanner|Panner|Delay|Convolver|' +
  'DynamicsCompressor|WaveShaper|Oscillator|ConstantSource|IIRFilter|ChannelSplitter|' +
  'ChannelMerger|MediaElementAudioSource|MediaStreamAudioSource|MediaStreamAudioDestination|' +
  'AudioWorklet';

const FORBIDDEN = [
  { pattern: /new\s+(Offline)?AudioContext\b/, what: 'an audio context' },
  { pattern: new RegExp(`\\.create(${NODES.replaceAll('Audio', '')})\\(`), what: 'a node' },
  { pattern: new RegExp(`new\\s+(${NODES})Node\\(`), what: 'a node' },
  { pattern: /\baudioWorklet\b/, what: 'a worklet' },
  { pattern: /\bdecodeAudioData\b/, what: 'decoding (use decode() from lib/audio/engine)' }
];

/** @param {string} dir @returns {string[]} */
const sources = dir =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' || path === ENGINE ? [] : sources(path);
    }
    return entry.name.endsWith('.js') ? [path] : [];
  });

/** Lines of code, not comments */
const isComment = (/** @type {string} */ line) => /^\s*(\/\/|\*|\/\*)/.test(line);

describe('audio engine boundary', () => {
  it('keeps Web Audio inside src/lib/audio', () => {
    const found = sources(SRC).flatMap(file =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, index) =>
          isComment(line)
            ? []
            : FORBIDDEN.filter(({ pattern }) => pattern.test(line)).map(
                ({ what }) => `${relative(SRC, file).split(sep).join('/')}:${index + 1} ${what}`
              )
        )
    );

    expect(found).toEqual([]);
  });

  it('notices a node made outside it', () => {
    const line = 'const gain = context.createGain();';

    expect(FORBIDDEN.some(({ pattern }) => pattern.test(line))).toBe(true);
    expect(FORBIDDEN.some(({ pattern }) => pattern.test('new AnalyserNode(context)'))).toBe(true);
    expect(FORBIDDEN.some(({ pattern }) => pattern.test('await ctx.decodeAudioData(bytes)'))).toBe(
      true
    );
  });
});
