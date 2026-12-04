/** StatusBar presenter - orchestrates view and manages state from services/stores */
import { MediaMigration, Storage } from '../../services/local';
import * as AgentBridge from '../../services/agentBridge';
import { gpuStatus } from '../../services/GpuStatus';
import { createStatusBarView } from './view';
import { StoragePresenter } from '../storage';

const STORAGE_REFRESH_MS = 30_000;
// The agent bridge (ADR 009) is not ready for use: its switch shows only with VITE_AGENT=true
const SHOW_AGENT = import.meta.env.VITE_AGENT === 'true';

export default class StatusBarPresenter {
  #view = null;
  #unsubscribeAgent = null;
  #unsubscribeMigration = null;
  #storageTimer = null;
  // After space was freed, the footer and its open details show the new sizes
  #storage = new StoragePresenter({ onChange: () => this.#showStorageDetails() });
  #refreshStorage = async () => {
    if (document.hidden) return;
    this.#view?.setState({ storage: await Storage.estimate() });
  };

  constructor($parent) {
    this.#initView($parent);
    this.#initState();
    this.#subscribeEvents();
  }

  #initView($parent) {
    this.#view = createStatusBarView($parent, { showAgent: SHOW_AGENT });
    this.#view.bind({
      // An agent reaches this project only while the user allows it (ADR 009)
      onAgentToggle: allowed => (allowed ? AgentBridge.allow() : AgentBridge.disallow()),
      onStorageDetails: () => this.#showStorageDetails(),
      onStorageCleanup: () => this.#storage.cleanup(),
      onStorageManage: () => this.#storage.openManager()
    });
  }

  #initState() {
    this.#view.setState({ agent: AgentBridge.getStatus() });
  }

  #subscribeEvents() {
    if (SHOW_AGENT) {
      this.#unsubscribeAgent = AgentBridge.onStatus(agent => this.#view.setState({ agent }));
    }

    // Audio moving to its new storage (ADR 016), started with the app
    this.#unsubscribeMigration = MediaMigration.subscribe(migration =>
      this.#view?.setState({ migration })
    );

    // What the GPU does here does not change while the page is open: asked once
    gpuStatus().then(gpu => this.#view?.setState({ gpu }));

    // Space used on this device: imports, stems and renders change it
    this.#refreshStorage();
    this.#storageTimer = setInterval(this.#refreshStorage, STORAGE_REFRESH_MS);
    window.addEventListener('focus', this.#refreshStorage);
  }

  /** What takes the space, measured when the details open */
  async #showStorageDetails() {
    const [estimate, sizes] = await Promise.all([Storage.estimate(), Storage.breakdown()]);
    if (estimate)
      this.#view?.setState({ storage: estimate, storageDetails: { ...estimate, sizes } });
  }

  destroy() {
    this.#unsubscribeAgent?.();
    this.#unsubscribeMigration?.();
    clearInterval(this.#storageTimer);
    window.removeEventListener('focus', this.#refreshStorage);
    this.#view?.destroy();
    this.#view = null;
  }
}
