/** StatusBar presenter - orchestrates view and manages state from services/stores */
import { Storage } from '../../services/local';
import { gpuStatus } from '../../services/GpuStatus';
import audioEngine, { outputInfo } from '../../services/audioEngine';
import { uiStore } from '../../store';
import { createStatusBarView } from './view';
import { StoragePresenter } from '../storage';

const STORAGE_REFRESH_MS = 30_000;

export default class StatusBarPresenter {
  #view = null;
  #unsubscribeAdvanced = null;
  #unsubscribeEngine = null;
  #storageTimer = null;
  // After space was freed, the footer and its open details show the new sizes
  #storage = new StoragePresenter({ onChange: () => this.#showStorageDetails() });
  #refreshStorage = async () => {
    if (document.hidden) return;
    this.#view?.setState({ storage: await Storage.estimate() });
  };

  /**
   * @param {HTMLElement} $parent
   * @param {{ advanced?: boolean }} [options] - advanced: the project has the Advanced switch
   */
  constructor($parent, { advanced = false } = {}) {
    this.#initView($parent);
    this.#subscribeEvents();
    if (advanced) this.#followAdvanced();
  }

  #initView($parent) {
    this.#view = createStatusBarView($parent);
    this.#view.bind({
      onStorageDetails: () => this.#showStorageDetails(),
      onStorageCleanup: () => this.#storage.cleanup(),
      onStorageManage: () => this.#storage.openManager()
    });
  }

  #subscribeEvents() {
    // What the GPU does here does not change while the page is open: asked once
    gpuStatus().then(gpu => this.#view?.setState({ gpu }));

    // Space used on this device: imports, stems and renders change it
    this.#refreshStorage();
    this.#storageTimer = setInterval(this.#refreshStorage, STORAGE_REFRESH_MS);
    window.addEventListener('focus', this.#refreshStorage);
  }

  /**
   * With Advanced on: the output's rate and latency (the latency is known once it plays), and
   * whether playback keeps up
   */
  #followAdvanced() {
    const show = () => {
      const on = uiStore.getState().advanced;
      const { playback } = audioEngine.status.get();
      this.#view?.setState({ output: on ? outputInfo() : null, behind: on && playback.overloaded });
    };

    this.#unsubscribeAdvanced = uiStore.subscribe(show);
    this.#unsubscribeEngine = audioEngine.status.subscribe(show);
    show();
  }

  /** What takes the space, measured when the details open */
  async #showStorageDetails() {
    const [estimate, sizes] = await Promise.all([Storage.estimate(), Storage.breakdown()]);
    if (estimate)
      this.#view?.setState({ storage: estimate, storageDetails: { ...estimate, sizes } });
  }

  destroy() {
    this.#unsubscribeAdvanced?.();
    this.#unsubscribeEngine?.();
    clearInterval(this.#storageTimer);
    window.removeEventListener('focus', this.#refreshStorage);
    this.#view?.destroy();
    this.#view = null;
  }
}
