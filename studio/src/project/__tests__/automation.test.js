import { describe, it, expect, beforeEach } from 'vitest';
import { createProject, createProjectStore, selectors } from '..';
import { createGate } from '../dynamics';
import { clipMix } from '../mix';
import { AUTOMATABLE, MAX_POINTS, simplify, writeRange } from '../automation';

const { automationAt, sourceToTimeline, timelineToSource } = selectors;

/** 10-20 s of song.wav from 5 s on the timeline, at its own speed */
const CLIP = {
  id: 'clip',
  rowId: 'row',
  audioId: 'song.wav',
  start: 5,
  source: { start: 10, end: 20 }
};
const RAMP = 0.02;

describe('automation', () => {
  let store;
  const clip = () => store.getProject().clips.clip;
  const run = command => store.execute(command);
  const lane = param => clip().automation[param];

  beforeEach(() => {
    store = createProjectStore({ ...createProject(), rows: [{ id: 'row' }] });
    run({ type: 'clip.add', clip: CLIP });
  });

  describe('a range writes a plateau', () => {
    it('into an empty lane: the offset inside, ramps of 20 ms outside the range', () => {
      // Timeline 7 to 9 s is 12 to 14 s of the audio
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 7, end: 9 },
        offsets: { gain: -4 }
      });

      expect(lane('gain')).toEqual([
        [12 - RAMP, 0],
        [12, -4],
        [14, -4],
        [14 + RAMP, 0]
      ]);
      expect(automationAt(clip(), 'gain', 8)).toBeCloseTo(10 ** (-4 / 20), 12);
      expect(automationAt(clip(), 'gain', 6.9)).toBe(1);
      expect(automationAt(clip(), 'gain', 9.1)).toBe(1);
    });

    it('into an existing curve: outside it plays as it did, joined at its own values', () => {
      run({
        type: 'clip.setAutomation',
        clipId: 'clip',
        param: 'pan',
        points: [
          [10, -1],
          [20, 1]
        ]
      });
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 9, end: 11 },
        fields: { pan: 0.5 }
      });

      // Pan is linear: the offset is the value wanted minus the clip's (0). The curve was -1 at
      // 10 s rising to 1 at 20 s: the ramps join it where they meet it, outside the range
      const curve = time => -1 + (time - 10) * 0.2;
      const expected = [
        [10, -1],
        [14 - RAMP, curve(14 - RAMP)],
        [14, 0.5],
        [16, 0.5],
        [16 + RAMP, curve(16 + RAMP)],
        [20, 1]
      ];
      expect(lane('pan')).toHaveLength(expected.length);
      lane('pan').forEach(([time, offset], i) => {
        expect(time).toBeCloseTo(expected[i][0], 12);
        expect(offset).toBeCloseTo(expected[i][1], 12);
      });
    });

    it('adjacent and overlapping ranges: the later wins where they meet', () => {
      const range = (start, end, gain) =>
        run({ type: 'clip.setInRange', clipId: 'clip', range: { start, end }, offsets: { gain } });
      range(6, 8, -6);
      range(8, 10, -3);

      expect(automationAt(clip(), 'gain', 7)).toBeCloseTo(10 ** (-6 / 20), 12);
      expect(automationAt(clip(), 'gain', 9)).toBeCloseTo(10 ** (-3 / 20), 12);

      range(7, 9, 0);
      expect(automationAt(clip(), 'gain', 6.5)).toBeCloseTo(10 ** (-6 / 20), 12);
      expect(automationAt(clip(), 'gain', 8)).toBe(1);
      expect(automationAt(clip(), 'gain', 9.5)).toBeCloseTo(10 ** (-3 / 20), 12);
    });

    it('gives the same points when the same range is written twice', () => {
      const command = {
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 7, end: 9 },
        offsets: { gain: -4 }
      };
      run(command);
      const once = lane('gain');
      run(command);

      expect(lane('gain')).toEqual(once);
    });

    it("clears the range with the clip's own value: the lane goes when nothing is left", () => {
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 7, end: 9 },
        offsets: { gain: -4 }
      });
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 11, end: 12 },
        offsets: { gain: 3 }
      });
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 6.5, end: 9.5 },
        fields: { gain: 1 }
      });

      expect(automationAt(clip(), 'gain', 8)).toBe(1);
      expect(automationAt(clip(), 'gain', 11.5)).toBeCloseTo(10 ** (3 / 20), 12);
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 10.5, end: 12.5 },
        offsets: { gain: 0 }
      });
      expect(clip().automation).toEqual({});
    });

    it('writes the same points from the value wanted and from the deviation', () => {
      run({ type: 'clip.setGain', clipId: 'clip', gain: 0.8 });
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 7, end: 9 },
        fields: { gain: 0.8 * 10 ** (-4 / 20) }
      });
      const fromField = lane('gain');
      run({ type: 'clip.setAutomation', clipId: 'clip', param: 'gain', points: null });
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 7, end: 9 },
        offsets: { gain: -4 }
      });

      lane('gain').forEach(([time, offset], i) => {
        expect(time).toBe(fromField[i][0]);
        expect(offset).toBeCloseTo(fromField[i][1], 12);
      });
    });

    it('moves inside and outside together when the whole clip changes: a range keeps its difference', () => {
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 7, end: 9 },
        offsets: { gain: -6 }
      });
      run({ type: 'clip.setGain', clipId: 'clip', gain: 0.5 });

      expect(automationAt(clip(), 'gain', 6)).toBe(0.5);
      expect(automationAt(clip(), 'gain', 8)).toBeCloseTo(0.5 * 10 ** (-6 / 20), 12);
    });

    it('is one undo step, several parameters at once', () => {
      run({ type: 'clip.setGate', clipId: 'clip', gate: createGate() });
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 7, end: 9 },
        offsets: { gain: -4 },
        fields: { pan: -0.5, 'gate.threshold': -30 }
      });
      expect(Object.keys(clip().automation).sort()).toEqual(['gain', 'gate.threshold', 'pan']);

      store.undo();
      expect(clip().automation).toEqual({});
    });

    it('steps a switch at the edges, without a ramp: the engine crossfades', () => {
      run({ type: 'clip.setGate', clipId: 'clip', gate: { ...createGate(), on: false } });
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 7, end: 9 },
        fields: { 'gate.on': true }
      });

      expect(lane('gate.on')).toEqual([
        [12 - RAMP, 0],
        [12, 1],
        [14, 0]
      ]);
      expect(automationAt(clip(), 'gate.on', 6)).toBe(false);
      expect(automationAt(clip(), 'gate.on', 8)).toBe(true);
      expect(automationAt(clip(), 'gate.on', 9)).toBe(false);
    });

    it("takes a slot's lanes away with the slot, and gives them back on undo", () => {
      run({ type: 'clip.setGate', clipId: 'clip', gate: createGate() });
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 7, end: 9 },
        fields: { 'gate.on': false, 'gate.depth': -40 },
        offsets: { gain: -2 }
      });
      run({ type: 'clip.setGate', clipId: 'clip', gate: null });

      expect(Object.keys(clip().automation)).toEqual(['gain']);
      store.undo();
      expect(Object.keys(clip().automation).sort()).toEqual(['gain', 'gate.depth', 'gate.on']);
    });

    it('clamps the value it plays to the field, not the points', () => {
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 7, end: 9 },
        offsets: { gain: 30 }
      });

      expect(lane('gain')[1][1]).toBe(30);
      expect(automationAt(clip(), 'gain', 8)).toBe(AUTOMATABLE.gain.max);
    });
  });

  describe('points stay on their sound', () => {
    /** The gain at a source time, wherever that time is on the timeline */
    const at = (c, source) => automationAt(c, 'gain', sourceToTimeline(c, source));

    beforeEach(() => {
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 7, end: 9 },
        offsets: { gain: -4 }
      });
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 11, end: 13 },
        offsets: { gain: 5 }
      });
    });
    const SOURCES = [11, 12.01, 13, 15, 16.5, 18, 19.5];

    it('through a trim of its start (a cut of its first part)', () => {
      const before = SOURCES.map(source => at(clip(), source));
      const lanes = clip().automation;
      run({ type: 'clip.cut', clipId: 'clip', from: 5, to: 6.5, ids: ['head', 'rest'] });
      const rest = Object.values(store.getProject().clips)[0];

      expect(Object.keys(store.getProject().clips)).toEqual(['rest']);
      expect(rest.automation).toBe(lanes);
      SOURCES.filter(source => source >= 11.5).forEach(source =>
        expect(at(rest, source)).toBe(before[SOURCES.indexOf(source)])
      );
    });

    it('through a split at any point, each piece the same lanes as they were', () => {
      const whole = clip();
      run({ type: 'clip.split', clipId: 'clip', time: 8.3, ids: ['left', 'right'] });
      const { left, right } = store.getProject().clips;

      expect(left.automation).toBe(whole.automation);
      expect(right.automation).toBe(whole.automation);
      SOURCES.forEach(source => {
        const piece = source < 13.3 ? left : right;
        expect(at(piece, source)).toBe(at(whole, source));
      });
    });

    it('through a change of speed: each change at the same source time', () => {
      const before = SOURCES.map(source => at(clip(), source));
      run({ type: 'clip.setStretch', clipId: 'clip', stretch: 1.5 });

      SOURCES.forEach((source, i) => expect(at(clip(), source)).toBe(before[i]));
      // ...which is elsewhere on the timeline
      expect(sourceToTimeline(clip(), 13)).toBe(5 + 3 * 1.5);
      expect(timelineToSource(clip(), 5 + 3 * 1.5)).toBe(13);
    });

    it('through a duplicate: the same lanes', () => {
      run({ type: 'clip.duplicate', clipId: 'clip', id: 'copy' });

      expect(store.getProject().clips.copy.automation).toEqual(clip().automation);
    });
  });

  describe('refuses what it cannot play, and says why', () => {
    it.each([
      [{ param: 'pitch', points: [[0, 1]] }, /param must be one of/],
      [
        {
          param: 'gain',
          points: [
            [1, 0],
            [1, 2]
          ]
        },
        /in order of time, one at each time/
      ],
      [{ param: 'gain', points: [[0, Number.NaN]] }, /finite numbers/],
      [{ param: 'gate.on', points: [[0, 1]] }, /The clip has no gate/],
      [
        { param: 'gain', points: Array.from({ length: MAX_POINTS + 1 }, (_, i) => [i, 0]) },
        /at most 1024 points/
      ]
    ])('clip.setAutomation %j', (fields, message) => {
      expect(run({ type: 'clip.setAutomation', clipId: 'clip', ...fields }).error).toMatch(message);
    });

    it.each([
      [{ range: { start: 0, end: 4 }, offsets: { gain: -4 } }, /does not cross the clip/],
      [{ range: { start: 7, end: 9 }, fields: { gain: 0.5 }, offsets: { gain: -4 } }, /not both/],
      [{ range: { start: 7, end: 9 }, fields: { pan: 2 } }, /fields.pan must be -1 to 1/],
      [{ range: { start: 7, end: 9 } }, /Give fields or offsets/],
      [{ range: { start: 9, end: 7 }, offsets: { gain: -4 } }, /start before end/]
    ])('clip.setInRange %j', (fields, message) => {
      expect(run({ type: 'clip.setInRange', clipId: 'clip', ...fields }).error).toMatch(message);
    });

    it('a switch takes true or false, not an offset', () => {
      run({ type: 'clip.setGate', clipId: 'clip', gate: createGate() });

      expect(
        run({
          type: 'clip.setInRange',
          clipId: 'clip',
          range: { start: 7, end: 9 },
          offsets: { 'gate.on': 1 }
        }).error
      ).toMatch(/is a switch/);
    });
  });

  describe('lanes', () => {
    it('keep only the points that shape them', () => {
      expect(
        simplify(
          [
            [0, 0],
            [1, 0],
            [2, 1],
            [3, 2],
            [3, 2],
            [4, 2]
          ],
          'number',
          0
        )
      ).toEqual([
        [1, 0],
        [3, 2]
      ]);
      expect(
        simplify(
          [
            [0, 0],
            [1, 1],
            [2, 1],
            [3, 0]
          ],
          'switch',
          0
        )
      ).toEqual([
        [0, 0],
        [1, 1],
        [3, 0]
      ]);
      expect(
        simplify(
          [
            [0, 0],
            [5, 0]
          ],
          'number',
          0
        )
      ).toBeNull();
      expect(
        writeRange(undefined, { start: 1, end: 2 }, 0, { kind: 'number', neutral: 0, ramp: 0.02 })
      ).toBeNull();
    });

    it('reach the mix in clip seconds, and keep a slot playing while its switch is automated', () => {
      run({ type: 'clip.setStretch', clipId: 'clip', stretch: 2 });
      run({ type: 'clip.setGate', clipId: 'clip', gate: { ...createGate(), on: false } });
      run({
        type: 'clip.setInRange',
        clipId: 'clip',
        range: { start: 9, end: 13 },
        fields: { 'gate.on': true },
        offsets: { gain: -4 }
      });
      const { clip: mixed } = clipMix(clip());

      // Source 12 s is 2 s into the clip, at twice the length: 4 s
      expect(mixed.automation.gain[1]).toEqual([4, -4]);
      expect(mixed.inserts.map(insert => insert.type)).toEqual(['gate']);
    });
  });
});
