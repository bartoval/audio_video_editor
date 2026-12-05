/**
 * A mix with buses in plain sample math (ADR 028), in double, written from the definitions:
 *
 * - Each clip that plays (its mute and the solo as the mix resolves them) after its gain, fades
 *   and pan goes to its bus, and to the buses it sends to at their level (dB): clips by id.
 * - Then each bus in the mix's processing order: what came into it, through its effects in order
 *   (those that are on), its pre-fader sends, its gain, its balance (one side turned down,
 *   equal-power), its mute, its post-fader sends, and to its output; Master to the speakers.
 * - A bus a solo leaves out (heard: false) gives nothing anywhere.
 * - Played from 0: no fades of the transport.
 */
import { addClip, referenceEq } from './referenceMixer';
import { referenceCompressor, referenceDeesser, referenceGate } from './referenceDynamics';
import { mix } from '../../src/project/mix';

const gainOf = db => 10 ** (db / 20);

/**
 * An effect over a bus's input, in place
 * @param {{ type: string, params: Record<string, any> }} insert
 * @param {[Float64Array, Float64Array]} channels
 * @param {number} rate
 */
function applyInsert({ type, params }, channels, rate) {
  if (!params.on) return;
  if (type === 'eq') {
    const sections = params.bands.filter(band => band.on);
    channels.forEach(channel => referenceEq(channel, sections, rate));
    return;
  }
  const process = {
    gate: referenceGate,
    compressor: referenceCompressor,
    deesser: referenceDeesser
  }[type];
  const { left, right } = process({ left: channels[0], right: channels[1] }, params, rate);
  channels[0].set(left);
  channels[1].set(right);
}

/**
 * @param {import('../../src/project/model').Project} project
 * @param {Record<string, AudioBuffer>} library
 * @param {{ to: number, sampleRate: number, solo?: string[] }} range - seconds from 0
 * @returns {[Float64Array, Float64Array]}
 */
export function referenceBusMix(project, library, { to, sampleRate, solo = [] }) {
  const length = Math.round(to * sampleRate);
  const played = mix(project, { solo });
  const sums = new Map(
    Object.keys(played.buses).map(id => [id, [new Float64Array(length), new Float64Array(length)]])
  );
  const add = (id, [left, right], gain = 1) => {
    const [l, r] = /** @type {[Float64Array, Float64Array]} */ (sums.get(id));
    for (let i = 0; i < length; i++) {
      l[i] += left[i] * gain;
      r[i] += right[i] * gain;
    }
  };

  for (const id of Object.keys(project.clips).sort()) {
    if (played.clips[id].muted) continue;
    const clip = project.clips[id];
    /** @type {[Float64Array, Float64Array]} */
    const frames = [new Float64Array(length), new Float64Array(length)];
    addClip(project, clip, library, { fromFrame: 0, length, sampleRate }, frames);
    add(clip.output, frames);
    for (const send of clip.sends) add(send.to, frames, gainOf(send.gain));
  }

  /** @type {[Float64Array, Float64Array]} */
  let out = [new Float64Array(length), new Float64Array(length)];
  for (const id of played.busOrder) {
    const bus = played.buses[id];
    const channels = /** @type {[Float64Array, Float64Array]} */ (sums.get(id));
    if (!bus.heard && bus.output !== null) continue;
    for (const insert of bus.inserts) applyInsert(insert, channels, sampleRate);
    for (const send of bus.sends) if (send.pre) add(send.to, channels, gainOf(send.gain));
    const left = bus.pan > 0 ? Math.cos(bus.pan * (Math.PI / 2)) : 1;
    const right = bus.pan < 0 ? Math.sin((bus.pan + 1) * (Math.PI / 2)) : 1;
    const gain = bus.muted ? 0 : bus.gain;
    for (let i = 0; i < length; i++) {
      channels[0][i] *= gain * left;
      channels[1][i] *= gain * right;
    }
    for (const send of bus.sends) if (!send.pre) add(send.to, channels, gainOf(send.gain));
    if (bus.output === null) out = channels;
    else add(bus.output, channels);
  }
  return out;
}
