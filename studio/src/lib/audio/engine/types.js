// @ts-check

/**
 * The audio engine's types: ADR 015's interface, played by the WASM mixer (ADR 016).
 *
 * @typedef {Object} AudioLoader - where the engine reads a clip's audio on this device
 *   (services/local/BufferLoader)
 * @property {(idTrack: string) => Promise<{ uuid: string, id: string, channels: number, frames: number } | null>} describe
 *   where a file's conformed copy is, for the mixer's readers; null: not on this device
 * @property {(idTrack: string, start: number, end: number | undefined) => Promise<AudioBuffer|null>} [loadRegion]
 *   a region of a file, in seconds, read alone; null when it cannot be
 * @property {(idTrack: string) => Promise<import('../peaks').Peaks|null>} [loadPeaks]
 * @property {(id: string, buffer: AudioBuffer) => Promise<unknown>} [saveRender]
 *   stores a render (a region at a stretch and pitch) as a conformed file under its id
 *
 * A clip's audio: loading while it is found or rendered; `version` counts the times it became
 * ready, so a new one (another stretch or pitch) can be told from the first
 * @typedef {{ state: 'loading' | 'ready' | 'error', version: number, error?: string }} ClipStatus
 *
 * How playback keeps up. `overloaded`: in the last second the audio clock fell behind the wall
 * clock (render quanta late or missed), or the browser reported glitches; `behindMs`: how far the
 * audio clock fell behind since play; `glitches`: underruns the browser reports
 * (`playoutStats`), null where it reports none; `silenced`: voices of the play under way left
 * silent because their audio was not there; `starved`: frames played faded or silent because
 * their audio came late
 * @typedef {{ overloaded: boolean, behindMs: number, glitches: number | null, silenced?: number, starved?: number }} PlaybackLoad
 *
 * Match loudness of a compared clip (ADR 017 §3): `pending` until both versions are measured
 * (no version turned down meanwhile), `ready` with which one is turned down and by how much (dB,
 * 0 or less), `silent` when either is under the meter's gate, `failed`, or `off`; `before` and
 * `after`: their integrated loudness, LUFS, once measured
 * @typedef {{ state: 'off' | 'pending' | 'ready' | 'silent' | 'failed',
 *   down: 'before' | 'after' | null, db: number, before: number | null,
 *   after: number | null }} CompareLoudness
 *
 * A clip compared: Before (as committed) and After (its draft), one heard
 * @typedef {{ clipId: string, hearing: 'before' | 'after', match: boolean,
 *   loudness: CompareLoudness }} CompareStatus
 *
 * `latency`: frames Master's limiter delays what plays while it is on, 0 while off (ADR 028);
 * the time heard and the export already count it
 * @typedef {{ clips: Record<string, ClipStatus>, playback: PlaybackLoad,
 *   compare?: CompareStatus | null, latency?: number }} EngineStatus
 *
 * Loudness and peaks as people read them: LUFS, LU and dB (ADR 024)
 * @typedef {import('../mixer/loudness').Loudness} Loudness
 *
 * A loudness meter, of the master or of a clip (ADR 024): `read()` at display rate, null while
 * there is no mixer or, for a clip, until its meter runs; `reset()` starts it again
 * @typedef {{ read: () => Loudness | null, reset: () => void }} LoudnessTap
 *
 * What a clip's or a bus's dynamics took away since the last read (ADR 024, ADR 028): the most
 * gain each kind removed, dB, 0 or below; 0 for one that is off; Master's limiter's for Master
 * @typedef {{ gate: number, compressor: number, deesser: number, limiter?: number }} Reductions
 *
 * `read()` at display rate; null while the clip is unknown, the mixer is not there, or on the read
 * that taps the clip
 * @typedef {{ read: () => Reductions | null }} ReductionTap
 *
 * What the master played between `start()` and `stop()`
 * @typedef {Object} Recording
 * @property {Array<{ frame: number, channels: Float32Array[], timeline: number | null, split: number, after: number }>} blocks
 *   128 frames each, with the context frame of their first, the timeline frame of their first
 *   (null while stopped), and where a loop's wrap falls in them: from `split` on they play
 *   from `after`
 * @property {number} timelineFrame - the timeline frame the first block played, for the play
 *   under way when it stopped
 * @property {AudioTimestamp} outputTimestamp - when it stopped: the context time at the output
 *   and its wall-clock time, to place the recording's frames in wall-clock time
 */

export {};
