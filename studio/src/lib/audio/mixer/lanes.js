// @ts-check

/**
 * A clip's automation as the mixer reads it (ADR 027; abi.h, VOICE_LANES): for each lane its
 * parameter's place in AUTOMATION_PARAMS, its points, the range of the value it gives, then
 * [frame, offset] for each point, frames counted from the clip's start (whole frames: the grid
 * the mixer reads lanes on counts from there).
 */
import { AUTOMATABLE, AUTOMATION_PARAMS } from '../../../project/automation';

/**
 * @param {Record<string, Array<[number, number]>>} automation - the mix's lanes, in clip seconds
 * @param {number} rate
 * @returns {{ data: Float64Array, count: number }}
 */
export function laneData(automation, rate) {
  const lanes = Object.entries(automation).filter(
    ([param, points]) => AUTOMATABLE[param] && points.length
  );
  const data = new Float64Array(
    lanes.reduce((size, [, points]) => size + 4 + 2 * points.length, 0)
  );
  let at = 0;
  for (const [param, points] of lanes) {
    const { min, max } = AUTOMATABLE[param];
    data.set([AUTOMATION_PARAMS.indexOf(param), points.length, min, max], at);
    at += 4;
    for (const [time, offset] of points) {
      data[at++] = Math.round(time * rate);
      data[at++] = offset;
    }
  }
  return { data, count: lanes.length };
}

/**
 * The same lanes: nothing to send again
 * @param {Record<string, Array<[number, number]>>} a
 * @param {Record<string, Array<[number, number]>>} b
 */
export function sameLanes(a, b) {
  if (a === b) return true;
  const params = Object.keys(a);
  if (params.length !== Object.keys(b).length) return false;
  return params.every(param => {
    const [one, other] = [a[param], b[param]];
    return (
      other?.length === one.length &&
      one.every(([time, offset], i) => time === other[i][0] && offset === other[i][1])
    );
  });
}
