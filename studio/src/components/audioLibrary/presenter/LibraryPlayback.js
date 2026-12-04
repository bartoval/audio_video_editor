/**
 * LibraryPlayback - plays library files, shown on their row and in the mini player
 */
import LibraryPlaybackEngine from '../LibraryPlaybackEngine';
import { audioRecord } from '../../../services/local/LocalMedia';
import * as WaveformPeaks from '../../../services/local/WaveformPeaks';
import { getUuid } from '../../../services/workspace';

export default class LibraryPlayback {
  #player = null;
  #currentPlayingId = null;
  #view = null;

  constructor() {
    this.#player = new LibraryPlaybackEngine();
  }

  setView(view) {
    this.#view = view;
  }

  getCurrentPlayingId() {
    return this.#currentPlayingId;
  }

  setCurrentPlayingId(id) {
    this.#currentPlayingId = id;
  }

  async play(id, item) {
    const currentId = this.#currentPlayingId;

    if (currentId === id) {
      const isPlaying = await this.#player.togglePlayPause();

      this.#view?.setPlayButtonState(id, isPlaying);
      this.#view?.updateMiniPlayerState(isPlaying);

      return;
    }

    if (currentId) {
      this.#player.stop();
      this.#view?.setPlayButtonState(currentId, false);
      this.#view?.hideSpectrum();
    }

    this.#currentPlayingId = id;

    this.#player.play(id, {
      onReady: async duration => {
        this.#view?.setPlayButtonState(id, true);
        this.#view?.showSpectrum(id, this.#player.spectrum());
        this.#view?.showMiniPlayer(item?.name || 'Unknown');
        this.#view?.updateMiniPlayerState(true);

        // Stored peaks draw at once; without them the file is decoded once and its
        // peaks kept, so the next play is immediate. No peaks: the file cannot be decoded.
        const uuid = getUuid();
        const peaks = await WaveformPeaks.ensure(
          uuid,
          id,
          async () => (await audioRecord(uuid, id))?.blob
        ).catch(() => null);

        if (this.#currentPlayingId !== id) {
          return;
        }

        this.#view?.setMiniPlayerWaveform(peaks, duration);
      },
      onTimeUpdate: currentTime => {
        this.#view?.setMiniPlayerProgress(currentTime);
      },
      onEnded: () => {
        this.#view?.setPlayButtonState(id, false);
        this.#view?.hideSpectrum();
        this.#view?.hideMiniPlayer();
        this.#view?.clearMiniPlayerWaveform();
        this.#currentPlayingId = null;
      }
    });
  }

  async togglePlayPause() {
    const currentId = this.#currentPlayingId;

    if (!currentId) {
      return;
    }

    const isPlaying = await this.#player.togglePlayPause();

    this.#view?.setPlayButtonState(currentId, isPlaying);
    this.#view?.updateMiniPlayerState(isPlaying);
  }

  stop() {
    this.#player.stop();
    this.#view?.hideSpectrum();
    this.#view?.hideMiniPlayer();
    this.#currentPlayingId = null;
  }

  seek(time) {
    this.#player.seek(time);
  }

  destroy() {
    this.#player.destroy();
    this.#currentPlayingId = null;
  }

  goToCurrentTrack() {
    if (this.#currentPlayingId) {
      this.#view?.scrollToItem(this.#currentPlayingId);
    }
  }
}
