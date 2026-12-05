/**
 * LibraryPresenter - facade that coordinates library modules
 *
 * Delegates to:
 * - LibraryPlayback: audio playback and visualization
 * - LibraryUpload: file handling and upload
 * - LibraryActions: selection, delete, search, sort
 */
import LibraryModel from './LibraryModel';
import LibraryView from './LibraryView';
import { LibraryPlayback, LibraryUpload, LibraryActions } from './presenter';
import { downloadAudio } from './presenter/downloadAudio';
import { createItemRenderer } from './view';
import { ERROR_CONTEXT, EVENT, LABEL } from '../../config/constants';
import { escapeHtml, formatBitrate, formatBytes, formatTime, formatSampleRate } from '../../lib';
import ErrorHandler from '../../services/ErrorHandler';
import * as EventService from '../../services/EventService';
import * as JobTrackerService from '../../services/JobTrackerService';
import * as StemsService from '../../services/StemsService';
import { uiStore } from '../../store';
import { Modal } from '../core';
import { openStemsDialog } from './stems/openStemsDialog';
import { project } from '../../project';

export default class LibraryPresenter {
  #model = null;
  #view = null;
  #infoModal = null;
  #playback = null;
  #upload = null;
  #actions = null;
  #onEmpty = null;
  #onLoad = null;
  #unsubscribeChanged = null;
  #unsubscribeJobs = null;
  #unsubscribeRemoved = null;
  /** @type {Set<string>} library audio whose stems were being separated at the last change */
  #separating = new Set();
  /** A separation is starting or running: the engines run one at a time */
  #stemsBusy = false;

  constructor($parent, config = {}) {
    const { onEmpty, onLoad, onAddToTimeline } = config;

    this.#onEmpty = onEmpty;
    this.#onLoad = onLoad;

    this.#model = new LibraryModel();
    this.#view = new LibraryView($parent);

    this.#playback = new LibraryPlayback();
    this.#upload = new LibraryUpload();
    this.#actions = new LibraryActions();
    this.#infoModal = new Modal({ showFooter: false });

    this.#playback.setView(this.#view);

    this.#upload.setView(this.#view);
    this.#upload.setOnComplete(() => this.reload());

    this.#actions.setModel(this.#model);
    this.#actions.setView(this.#view);
    this.#actions.setPlayback(this.#playback);
    this.#actions.setCallbacks({ onEmpty, onAddToTimeline });

    this.#unsubscribeRemoved = this.#model.on('removed', ({ id }) =>
      EventService.emitLocal(EVENT.LIBRARY_REMOVED, { id })
    );

    this.#view.render();
    this.#bindViewCallbacks();
    this.#initVirtualScroll();
    // Files deleted from the storage manager
    this.#unsubscribeChanged = EventService.on(EVENT.LIBRARY_CHANGED, () => this.reload());
    // Stem separation shows its progress on its item
    this.#unsubscribeJobs = JobTrackerService.subscribe(jobs => this.#showStemsProgress(jobs));
  }

  destroy() {
    this.#unsubscribeChanged?.();
    this.#unsubscribeJobs?.();
    this.#unsubscribeRemoved?.();
    this.#playback.destroy();
    this.#infoModal.destroy();
    this.#view.destroy();
  }

  /** @param {import('../../services/JobTrackerService').TrackedJob[]} jobs */
  #showStemsProgress(jobs) {
    const running = new Set();
    for (const job of jobs.filter(item => item.type === 'stems')) {
      running.add(job.target);
      this.#view.setStemsProgress(job.target, job);
    }
    for (const id of this.#separating) {
      if (!running.has(id)) this.#view.setStemsProgress(id, null);
    }
    this.#separating = running;
  }

  load() {
    this.#model
      .load()
      .then(items => {
        this.#view.setItems(items);
        this.#actions.updateSelection();

        if (items.length === 0) {
          this.#view.showEmptyState();
          this.#onEmpty?.();
        } else {
          this.#view.hideEmptyState();
          this.#onLoad?.(items.length);
        }
      })
      .catch(() => {
        this.#view.showEmptyState();
        this.#onEmpty?.();
      });
  }

  reload() {
    this.#model.setItems([]);
    this.#view.setItems([]);
    this.load();
  }

  #bindViewCallbacks() {
    this.#view.handlers = {
      onFileSelect: files => this.#upload.handleFileSelect(files),
      onFolderSelect: files => this.#upload.handleFileSelect(files),
      onFileDrop: dataTransfer => this.#upload.handleDrop(dataTransfer),
      onItemClick: data => this.#handleItemClick(data),
      onPlay: data => this.#handlePlay(data),
      onSelectAll: () => this.#actions.handleSelectAll(),
      onDeleteItem: (id, name) => this.#actions.confirmDeleteItem(id, name),
      onDeleteSelected: () => this.#actions.handleDeleteSelected(),
      onAddToTimeline: () => this.#actions.handleAddToTimeline(),
      onDragStart: () => this.#actions.handleDragStart(),
      onDragEnd: () => this.#actions.handleDragEnd(),
      onGetSelectedTracks: () => this.#actions.getSelectedTracks(),
      onGetStemTracks: id => this.#actions.getStemTracks(id),
      onSearch: query => this.#actions.handleSearch(query),
      onSort: field => this.#actions.handleSort(field),
      onToggleSortDir: () => this.#actions.handleToggleSortDir(),
      onInfo: item => this.#showInfo(item),
      onDownload: (item, format) => this.#handleDownload(item, format),
      onGetStemsProgress: id => JobTrackerService.find('stems', id) ?? null,
      onGetStemCount: id => this.#model.stemsOf(id).length,
      onAreStemsOpen: id => this.#model.areStemsOpen(id),
      onIsStemsBusy: () => this.#stemsBusy,
      onToggleStems: id => this.#view.setItems(this.#model.toggleStems(id)),
      onSeparateStems: item => this.#handleStems(item),
      onCancelStems: id => {
        const job = JobTrackerService.find('stems', id);
        if (job) JobTrackerService.cancel(job.jobId);
      },
      onMiniPlayerPause: () => this.#playback.togglePlayPause(),
      onMiniPlayerGoTo: () => this.#playback.goToCurrentTrack(),
      onMiniPlayerSeek: time => this.#playback.seek(time)
    };
  }

  #initVirtualScroll() {
    const rows = createItemRenderer(this.#view.handlers);

    this.#view.initVirtualScroll(
      (data, index) => rows.render(data, index, this.#model.isSelected(data.id)),
      rows
    );
  }

  #handleItemClick(data) {
    if (!data?.id) {
      return;
    }

    this.#actions.toggleSelection(data.id);
  }

  #handlePlay(data) {
    if (!data?.id) {
      return;
    }

    this.#playback.play(data.id, data);
  }

  #showInfo(item) {
    if (!item) return;

    const metaRows = [
      [LABEL.TRACK_NAME, escapeHtml(item.name)],
      [LABEL.TRACK_FORMAT, escapeHtml(item.format?.toUpperCase()) || '—'],
      [LABEL.TRACK_CODEC, escapeHtml(item.codec?.toUpperCase()) || '—'],
      [LABEL.TRACK_BIT_DEPTH, item.bitDepth ? `${item.bitDepth}-bit` : '—'],
      [
        LABEL.TRACK_CHANNELS,
        escapeHtml(item.channelLayout) || (item.channels ? `${item.channels}ch` : '—')
      ],
      [LABEL.TRACK_SAMPLE_RATE, item.sampleRate ? formatSampleRate(item.sampleRate) : '—'],
      [LABEL.TRACK_BITRATE, item.bitrate ? formatBitrate(item.bitrate) : '—'],
      [
        LABEL.TRACK_DURATION,
        item.duration ? formatTime(item.duration / 1000, { decimals: 3 }) : '—'
      ],
      [LABEL.TRACK_SIZE, item.fileSize ? formatBytes(item.fileSize) : '—']
    ];

    const body = `
      <dl class="track-info">
        ${metaRows.map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join('')}
      </dl>
    `;

    this.#infoModal.show({
      title: LABEL.TRACK_INFO,
      body,
      showFooter: false
    });
  }

  /** @param {'original' | 'wav'} format */
  async #handleDownload(item, format = 'original') {
    if (!item?.id) {
      return;
    }

    try {
      await downloadAudio(item, format);
    } catch (error) {
      ErrorHandler.handle(error);
    }
  }

  /**
   * One separation at a time, as the engines run them: while one starts or runs, the Stems buttons
   * are off and a click is skipped
   */
  async #handleStems(item) {
    if (this.#stemsBusy) return;
    this.#setStemsBusy(true);
    try {
      await this.#separateStems(item);
    } finally {
      this.#setStemsBusy(false);
    }
  }

  /** @param {boolean} busy */
  #setStemsBusy(busy) {
    this.#stemsBusy = busy;
    this.#view.setStemsBusy(busy);
  }

  /**
   * A song's stems: added to the library, then on the timeline in place of the song's clips
   * (TIMELINE_PLACE_STEMS). The GPU separates them when this browser has WebGPU, else the CPU.
   * Only a first time, with a model to download, asks first
   */
  async #separateStems(item) {
    const engine = await StemsService.pickEngine();
    const download = await StemsService.modelDownload(engine);
    if (download > 0) {
      const clipCount = Object.values(project.getProject().clips).filter(
        clip => clip.audioId === item.id
      ).length;
      const confirmed = await openStemsDialog({
        name: item.name || 'audio',
        clipCount,
        engine,
        download
      });
      if (!confirmed) return;
    }

    const jobId = crypto.randomUUID();
    const controller = new AbortController();
    const filename = item.name || 'audio';
    JobTrackerService.track(
      jobId,
      { type: 'stems', target: item.id },
      { onCancel: () => controller.abort() }
    );
    try {
      const stems = await StemsService.separateAudio(item, {
        engine,
        signal: controller.signal,
        // The model's download first, the first time, then the separation (two phases)
        onDownload: (received, total) => JobTrackerService.setDownload(jobId, received, total),
        onProgress: progress => JobTrackerService.setProgress(jobId, progress)
      });
      // On the timeline at once: in place of the song's clips, or on rows of their own
      EventService.emitLocal(EVENT.TIMELINE_PLACE_STEMS, { of: item.id, stems });
      uiStore.actions.pushToast({ type: 'success', msg: `${LABEL.STEMS_ADDED}: ${filename}` });
      this.reload();
    } catch (error) {
      if (!controller.signal.aborted) {
        ErrorHandler.handle(error, ERROR_CONTEXT.STEMS_SEPARATION);
      }
    } finally {
      JobTrackerService.finish(jobId);
    }
  }
}
