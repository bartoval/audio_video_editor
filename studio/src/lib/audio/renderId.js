// @ts-check

/**
 * How renders are made: a new version leaves the renders made before unused (they are removed
 * with the other unused renders) and makes them again. 2: the parallel stretch joins its pieces
 * once each (version 1 played about 0.4 s twice at each join and lost as much at the end).
 */
const RENDER_VERSION = 2;

/**
 * Id of the stored render of a region of a library audio at a stretch and pitch. The
 * same audio, region, stretch and pitch always give the same id: copies, undone steps
 * and reloads find the render already made (ADR 008: renders are a cache, outside the
 * project).
 * @param {{ audioId: string | number, start: number, end: number, stretch: number, pitch: number }} render
 */
export const renderId = ({ audioId, start, end, stretch, pitch }) =>
  `${audioId}@${start.toFixed(3)}-${end.toFixed(3)}x${stretch.toFixed(2)}p${pitch}r${RENDER_VERSION}.wav`;
