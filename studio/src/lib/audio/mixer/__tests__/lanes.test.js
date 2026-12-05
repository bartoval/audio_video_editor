import { describe, expect, it } from 'vitest';
import { laneData, sameLanes } from '../lanes';
import { RECORD, dynamicsRecords, voiceRecords } from '../module';
import { AUTOMATABLE, AUTOMATION_PARAMS } from '../../../../project/automation';
import { clipMix } from '../../../../project/mix';
import { createClip } from '../../../../project';
import { createGate } from '../../../../project/dynamics';

const RATE = 48000;

describe('lanes as the mixer reads them', () => {
  it('numbers the parameters as abi.h does', () => {
    // AutomationParam in dsp/src/abi.h, in order
    expect(AUTOMATION_PARAMS).toEqual([
      'gain',
      'pan',
      'eq.on',
      'gate.on',
      'compressor.on',
      'deesser.on',
      'gate.threshold',
      'gate.depth',
      'gate.attack',
      'gate.hold',
      'gate.release',
      'compressor.threshold',
      'compressor.ratio',
      'compressor.attack',
      'compressor.release',
      'compressor.knee',
      'compressor.makeup',
      'deesser.frequency',
      'deesser.amount'
    ]);
  });

  it('writes each lane as its parameter, its points, its range, then whole frames and offsets', () => {
    const { data, count } = laneData(
      {
        pan: [
          [-0.01, 0.5],
          [1 + 0.4 / RATE, -0.25]
        ],
        'gate.on': [[2, 1]]
      },
      RATE
    );

    expect(count).toBe(2);
    expect([...data]).toEqual([
      ...[AUTOMATION_PARAMS.indexOf('pan'), 2, -1, 1, -480, 0.5, RATE, -0.25],
      ...[AUTOMATION_PARAMS.indexOf('gate.on'), 1, 0, 1, 2 * RATE, 1]
    ]);
  });

  it('writes nothing for no lanes', () => {
    expect(laneData({}, RATE)).toEqual({ data: new Float64Array(0), count: 0 });
  });

  it("moves a stretched clip's points with its audio: twice as slow, twice as far", () => {
    const automation = {
      gain: [
        [11, 0],
        [12, -6]
      ]
    };
    const clip = stretch =>
      createClip({
        id: 'c',
        rowId: 'r',
        audioId: 'a',
        start: 5,
        source: { start: 10, end: 20 },
        stretch,
        automation
      });
    const frames = stretch => laneData(clipMix(clip(stretch)).clip.automation, RATE).data;

    expect([frames(1)[4], frames(1)[6]]).toEqual([RATE, 2 * RATE]);
    expect([frames(2)[4], frames(2)[6]]).toEqual([2 * RATE, 4 * RATE]);
    expect(AUTOMATABLE.gain.max).toBe(frames(2)[3]);
  });

  it('knows lanes that are the same, whatever object holds them', () => {
    const lanes = () => ({
      gain: [
        [0, 0],
        [1, -4]
      ]
    });
    expect(sameLanes(lanes(), lanes())).toBe(true);
    expect(sameLanes({}, {})).toBe(true);
    expect(sameLanes(lanes(), {})).toBe(false);
    expect(sameLanes(lanes(), { gain: [[0, 0]] })).toBe(false);
    expect(sameLanes(lanes(), { pan: lanes().gain })).toBe(false);
    expect(
      sameLanes(lanes(), {
        gain: [
          [0, 0],
          [1, -3]
        ]
      })
    ).toBe(false);
  });
});

describe("a voice's records with lanes", () => {
  const VOICE = {
    start: 0,
    offset: 0,
    length: RATE,
    duration: 1,
    muted: false,
    order: 0,
    gain: 1,
    pan: 0,
    fades: { in: 0, out: 0, inCurve: 'linear', outCurve: 'linear' },
    solo: null
  };
  const EQ = { on: false, bands: [{ type: 'peaking', frequency: 1000, gain: 6, q: 1, on: true }] };
  const types = records => records.map(({ type }) => type);

  it('sends its lanes before its slots, where the mixer reads them', () => {
    const records = voiceRecords(3, { ...VOICE, eq: null, lanes: { address: 4096, count: 2 } });
    const lanes = records.find(({ type }) => type === RECORD.VOICE_LANES);

    expect(lanes).toMatchObject({ index: 3, v: [4096, 2] });
    expect(types(records).indexOf(RECORD.VOICE_LANES)).toBeLessThan(
      types(records).indexOf(RECORD.VOICE_GATE)
    );
    expect(types(voiceRecords(3, { ...VOICE, eq: null }))).not.toContain(RECORD.VOICE_LANES);
  });

  it('sends a slot that is off as on while a lane switches it, and an EQ off with its bands', () => {
    const gate = { ...createGate(), on: false };
    const plain = dynamicsRecords(0, { gate, compressor: null, deesser: null });
    const switched = dynamicsRecords(
      0,
      { gate, compressor: null, deesser: null },
      { 'gate.on': [[0, 1]] }
    );
    const bands = automation =>
      voiceRecords(0, { ...VOICE, eq: EQ, automation }).filter(
        ({ type }) => type === RECORD.VOICE_BAND
      );

    expect(plain[0].v).toEqual([0]);
    expect(switched[0].v).toEqual([
      1,
      gate.threshold,
      gate.depth,
      gate.attack,
      gate.hold,
      gate.release
    ]);
    expect(bands({})).toHaveLength(0);
    expect(bands({ 'eq.on': [[0, 1]] })).toHaveLength(1);
  });
});
