import { describe, expect, it } from 'vitest';
import {
  INSERT,
  RECORD,
  busMixRecord,
  busPlaceRecord,
  busSendRecord,
  chainData,
  tapRecord,
  voiceRouteRecord,
  voiceSendRecord
} from '../module';
import { createInsert, createMaster } from '../../../../project/buses';

/** A bus's effects as the mix gives them */
const asMix = inserts => inserts.map(({ id, type, ...params }) => ({ id, type, params }));

describe("a bus's effects as the mixer reads them", () => {
  it('writes each effect as its slot, type, switch and values, in order', () => {
    const inserts = asMix([
      { ...createInsert('gate', 'g'), threshold: -30 },
      { ...createInsert('compressor', 'c'), on: false, makeup: 4 },
      createInsert('deesser', 'd')
    ]);
    const slots = { g: 5, c: 0, d: 2 };

    expect([...chainData(inserts, id => slots[id])]).toEqual([
      3,
      ...[5, INSERT.gate, 1, 5, -30, -20, 1, 50, 150],
      ...[0, INSERT.compressor, 0, 6, -18, 3, 6, 10, 100, 4],
      ...[2, INSERT.deesser, 1, 2, 6500, 6]
    ]);
  });

  it("writes an EQ's bands that are on, and Master's limiter last", () => {
    const master = createMaster();
    const eq = {
      ...master.inserts[0],
      on: true,
      bands: [
        { type: 'highpass', frequency: 80, gain: 0, q: 0.71, on: true, slope: 24 },
        { type: 'peaking', frequency: 1000, gain: 3, q: 2, on: false },
        { type: 'highshelf', frequency: 9000, gain: -2, q: 0.71, on: true }
      ]
    };
    const inserts = asMix([eq, master.inserts[1], master.inserts[2]]);

    const data = [...chainData(inserts, id => inserts.findIndex(insert => insert.id === id))];
    expect(data.slice(0, 15)).toEqual([
      3,
      0,
      INSERT.eq,
      1,
      10,
      0,
      80,
      0,
      0.71,
      24,
      4,
      9000,
      -2,
      0.71,
      12
    ]);
    expect(data.slice(-7)).toEqual([2, INSERT.limiter, 0, 3, 0, -1, 100]);
  });
});

describe('the records of buses and routes', () => {
  it('places a bus: its output + 1 (0 the speakers), its rank, heard', () => {
    expect(busPlaceRecord(3, { output: 0, rank: 2, heard: true })).toMatchObject({
      type: RECORD.BUS_PLACE,
      index: 3,
      v: [1, 2, 1]
    });
    expect(busPlaceRecord(0, { output: null, rank: 64, heard: true }).v).toEqual([0, 64, 1]);
    expect(busMixRecord(2, { gain: 0.5, pan: -0.3, muted: true }).v).toEqual([0.5, -0.3, 1]);
  });

  it('sends by slot, to a bus + 1 (0 none), dB, before or after the fader', () => {
    expect(busSendRecord(1, 4, { to: 2, gain: -6, pre: true }).v).toEqual([4, 3, -6, 1]);
    expect(busSendRecord(1, 4, { to: null, gain: 0, pre: false }).v).toEqual([4, 0, 0, 0]);
    expect(voiceSendRecord(7, 0, { to: 0, gain: -12 })).toMatchObject({
      type: RECORD.VOICE_SEND,
      index: 7,
      v: [0, 1, -12]
    });
    expect(voiceRouteRecord(7, 3)).toMatchObject({ type: RECORD.VOICE_ROUTE, index: 7, v: [3] });
  });

  it('taps a voice or a bus', () => {
    expect(tapRecord(4).v).toEqual([0]);
    expect(tapRecord(4, true).v).toEqual([1]);
  });
});
