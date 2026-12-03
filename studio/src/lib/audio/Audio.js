// @ts-check

import ContextAudio from './Ctx';
import Buffer from './nodes/Buffer';
import Volume from './nodes/Volume';
import Pan from './nodes/Pan';
import { createEqChain } from './eq';
import { bufferToColumns, canDrawAt, peaksToColumns } from './peaks';

/**
 * @typedef {import('@/types').AudioConfig} AudioConfig
 * @typedef {import('@/types').VolumeEnvelope} VolumeEnvelope
 */

/**
 * Audio - Web Audio API wrapper for a single audio track.
 * Manages buffer loading, playback, gain/pan nodes, and its waveform source.
 * Each instance is registered in ContextAudio for global playback coordination.
 */
export default class Audio {
  /** @param {AudioConfig} config */
  constructor(config) {
    if (config.idTrack === undefined || config.idTrack === null) {
      throw new Error('wrong audio link ' + config.idTrack);
    }
    this.id = config.id;
    this.idTrack = config.idTrack;
    /** The clip's EQ (null: none); its filters exist while it plays */
    this.eq = config.eq ?? null;
    /** @type {import('./eq').EqChain | null} */
    this.eqChain = null;
    /** @type {import('../../project/eq').EqBand | null} the band heard alone, if any */
    this.soloBand = null;
    this.startedAt = config.startTime;
    this.pausedAt = 0;
    this.loaded = false;
    this.playing = false;
    this.buffer = new Buffer({
      idTrack: config.idTrack,
      sourceStart: config.sourceStart,
      sourceEnd: config.sourceEnd,
      stretchFactor: config.stretchFactor,
      pitchValue: config.pitch,
      loader: config.loader
    });
    this.gainNode = new Volume(config);
    this.pan = new Pan(config);
    ContextAudio.addBuffer(this.id, this);
  }

  /** Check if playing */
  isPlaying() {
    return this.playing;
  }

  /** Check if loaded */
  isLoaded() {
    return this.buffer.isLoaded();
  }

  /** @param {number} duration - in seconds */
  setDuration(duration) {
    this.buffer.setDuration(duration);
  }

  /** Get duration */
  getDuration() {
    return this.buffer.getDuration();
  }

  /** Get track id */
  getIdTrack() {
    return this.idTrack;
  }

  /** @param {number} value - -1 (left) to 1 (right) */
  setPanValue(value) {
    this.pan.setValue(value);
  }

  /** Get pan value */
  getPanValue() {
    return this.pan.getValue();
  }

  /** @returns {Promise<boolean>} true if cleanup succeeded */
  releaseResources() {
    this.playing && this.stop();
    ContextAudio.removeBuffer(this.id);
    this.buffer.release();
    return ContextAudio.close()
      .then(() => {
        this._volumeData = [];
        this.originalBuffer = null;
        this.buffer = null;
        this.pan.removeNode();
        this.pan = null;
        this.gainNode.removeNode();
        this.gainNode = null;
        this.source = null;
        return true;
      })
      .catch(error => {
        console.warn('[Audio] Could not release the clip audio:', error);
        return false;
      });
  }

  /** Get audio buffer */
  getBuffer() {
    return this.buffer.get();
  }

  /**
   * Render the clip's region of the library audio at a stretch and pitch
   * @param {number} stretchFactor - output length / region length; 1 = original speed
   * @param {number} pitchValue - semitones shift
   * @returns {Promise<boolean>}
   */
  stretchBuffer(stretchFactor = 1, pitchValue) {
    return this.buffer.stretch(stretchFactor, pitchValue);
  }

  /**
   * @param {number} startTime - new start position on timeline (seconds)
   * @param {number} duration - new duration (seconds)
   * @param {number} [time] - current playback time for pausedAt recalc
   */
  resize(startTime, duration, time = 0) {
    let endAt = this.startedAt + this.buffer.getDuration();
    time = time <= 0 ? 0 : time;
    this.pausedAt = this.pausedAt >= startTime && this.pausedAt <= endAt ? time : 0;
    this.buffer.setDuration(duration);
    this.startedAt = startTime;
    return true;
  }

  /** @param {number} time - new start position on timeline (seconds) */
  moveTo(time) {
    let endTime = this.startedAt + this.buffer.getDuration();
    time = time <= 0 ? 0 : time;
    this.pausedAt = this.pausedAt >= time && this.pausedAt <= endTime ? this.pausedAt - time : 0;
    this.startedAt = time;
    return true;
  }

  /** @returns {false|Promise<boolean>} false if already playing */
  play() {
    return (
      this.playing === false &&
      this.buffer
        .get()
        .then(buff => {
          let pausedAt = ContextAudio.getPausedAt(),
            setNodes = () => {
              let create = () => {
                  this.source = window.audioContextInstance.createBufferSource();
                  this.gainNode.getNode() === null && this.gainNode.createNode();
                  this.pan.createNode();
                  this.eqChain = createEqChain(window.audioContextInstance);
                  this.eqChain.set(this.eq);
                  if (this.soloBand) this.eqChain.listen(this.soloBand);
                  return true;
                },
                set = () => {
                  this.source.buffer = buff;
                  this.pan.setNodeValue();
                  return true;
                },
                connect = () => {
                  this.source.connect(this.gainNode.getNode());
                  this.gainNode.connectNode(this.eqChain.input);
                  this.eqChain.output.connect(this.pan.getNode());
                  this.pan.connectNode(window.audioContextInstance.destination);
                  return true;
                },
                applyVolume = () => {
                  const currentTime = ContextAudio.getTime() + this.startedAt;
                  this.gainNode.setGain(currentTime, pausedAt);
                  return true;
                };
              return create() && set() && connect() && applyVolume();
            },
            resetPauseTime = () => {
              this.pausedAt = 0;
              return true;
            },
            play = () => {
              let delay = pausedAt > this.startedAt ? pausedAt - this.startedAt : 0,
                starTime = pausedAt >= this.startedAt ? 0 : ContextAudio.getTime() + this.startedAt;
              this.source.start(starTime, delay, this.buffer.getDuration());
              this.playing = true;
              return true;
            };
          return setNodes() && play() && resetPauseTime();
        })
        .catch(error => {
          console.warn('[Audio] Could not play:', error);
          return false;
        })
    );
  }

  /**
   * The clip's EQ changed: heard at once if it plays
   * @param {import('../../project/eq').Eq | null} eq
   */
  setEq(eq) {
    this.eq = eq;
    this.eqChain?.set(eq, { smooth: true });
  }

  /**
   * Hear only the frequencies around a band of the EQ, or everything again (null)
   * @param {import('../../project/eq').EqBand | null} band
   */
  listen(band) {
    this.soloBand = band;
    this.eqChain?.listen(band);
  }

  /**
   * The level of what plays at each frequency, after the EQ; null when it does not play
   * @param {number[]} frequencies - Hz
   * @returns {number[] | null} dB
   */
  spectrum(frequencies) {
    return this.playing && this.eqChain ? this.eqChain.spectrum(frequencies) : null;
  }

  /** Stop audio */
  stop() {
    let resetNodes = () => {
        let disconnect = () => {
            this.pan.disconnectNode();
            return true;
          },
          remove = () => {
            this.eqChain?.disconnect();
            this.eqChain = null;
            this.gainNode.removeNode();
            this.pan.removeNode();
            this.source = null;
            return true;
          };
        this.source !== null && disconnect() && remove();
        return true;
      },
      stop = () => {
        this.playing && this.source.stop(0);
        this.playing = false;
        return true;
      },
      resetTime = () => {
        this.pausedAt = 0;
        return true;
      };
    return stop() && resetTime() && resetNodes();
  }

  /** @param {number} time - current playback time (seconds) */
  pause(time) {
    let setTime = () => {
      this.pausedAt = time - this.startedAt;
      return true;
    };
    return this.stop() && setTime();
  }

  /** @param {VolumeEnvelope} sampleArrayInput */
  setVolumeData(sampleArrayInput) {
    const currentTime = this.playing ? ContextAudio.getTime() + this.startedAt : 0;
    const pausedAt = ContextAudio.getPausedAt();

    return this.gainNode.setVolumeData(sampleArrayInput, currentTime, pausedAt);
  }

  /** Get volume envelope */
  getVolumeData() {
    return this.gainNode.getVolumeData();
  }

  /** @param {number} value - 0-2, where 1 is unity gain */
  setGain(value) {
    this.gainNode.setMasterGain(value);
  }

  /** Get master gain */
  getGain() {
    return this.gainNode.getMasterGain();
  }

  /**
   * This audio as a waveform source (ui/waveform), in seconds from its start. Reads
   * the stored peaks when they are fine enough, the decoded buffer otherwise, so it
   * follows crops and stretches.
   * @returns {import('../../ui/waveform/Waveform').WaveformSource}
   */
  waveformSource() {
    const audio = this;

    return {
      get duration() {
        return audio.buffer?.duration ?? 0;
      },

      async read({ start, end, columns }) {
        const buffer = audio.buffer;

        if (!buffer) {
          return new Float32Array(Math.max(1, Math.floor(columns)) * 2);
        }

        const found = await buffer.getPeaks?.();

        if (found && canDrawAt(found.peaks, (end - start) / columns)) {
          const offset = Math.max(0, found.start);

          return peaksToColumns(found.peaks, { columns, start: offset + start, end: offset + end });
        }

        return bufferToColumns(await buffer.get(), { columns, start, end });
      }
    };
  }
}
