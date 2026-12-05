import { VirtualScroll, createElement, createFileInput, View } from '../../lib';
import { CSS_CLASS, UPLOAD } from '../../config/ui';
import { setIcon } from '../../ui';
import {
  createToolbar,
  createDropzone,
  createListHeader,
  createUploadPanel,
  createMiniPlayer,
  setStemsProgress
} from './view';

/** What the file pickers offer: the audio formats the library imports */
const ACCEPT = UPLOAD.AUDIO_EXTENSIONS.join(',');

export default class LibraryView extends View {
  #toolbar = null;
  #dropzone = null;
  #listHeader = null;
  #uploadPanel = null;
  #miniPlayer = null;
  /** @type {{ play: Function, rest: Function } | null} the rows' bars */
  #rows = null;
  /**
   * @type {{ id: string, spectrum: import('../../ui/spectrum/SpectrumBars').SpectrumSource } | null}
   *   the file playing, whose row's bars move
   */
  #playing = null;
  #$listContainer = null;
  #$fileInput = null;
  #$folderInput = null;
  #virtualScroll = null;

  handlers = {};

  constructor($parent) {
    super($parent);
  }

  render() {
    this.$parent.innerHTML = '';

    this.#$fileInput = createFileInput({
      accept: ACCEPT,
      multiple: true,
      parent: this.$parent
    });

    this.#$folderInput = createElement('input', {
      attributes: {
        type: 'file',
        accept: ACCEPT,
        webkitdirectory: '',
        directory: ''
      },
      styles: { display: 'none' },
      parent: this.$parent
    });

    this.#$fileInput.addEventListener('change', event => {
      this.handlers.onFileSelect?.(event.target.files);
      event.target.value = '';
    });

    this.#$folderInput.addEventListener('change', event => {
      this.handlers.onFolderSelect?.(event.target.files);
      event.target.value = '';
    });

    this.#toolbar = createToolbar(this.$parent);
    this.#toolbar.bind({
      onImportFiles: () => this.openFilePicker(),
      onImportFolder: () => this.openFolderPicker(),
      onSearch: query => this.handlers.onSearch?.(query),
      onSortField: field => this.handlers.onSort?.(field),
      onToggleSortDir: () => this.handlers.onToggleSortDir?.()
    });

    this.#dropzone = createDropzone(this.$parent);
    this.#dropzone.bind({
      onDrop: dataTransfer => this.handlers.onFileDrop?.(dataTransfer),
      onClick: () => this.openFilePicker()
    });

    this.#listHeader = createListHeader(this.$parent);
    this.#listHeader.bind({
      onSelectAll: () => this.handlers.onSelectAll?.(),
      onDeleteSelected: () => this.handlers.onDeleteSelected?.(),
      onAddToTimeline: () => this.handlers.onAddToTimeline?.()
    });

    this.#$listContainer = createElement('div', {
      className: 'library-list-container',
      parent: this.$parent
    });

    this.#miniPlayer = createMiniPlayer(this.$parent);
    this.#miniPlayer.bind({
      onPause: () => this.handlers.onMiniPlayerPause?.(),
      onGoTo: () => this.handlers.onMiniPlayerGoTo?.(),
      onSeek: time => this.handlers.onMiniPlayerSeek?.(time)
    });

    this.#uploadPanel = createUploadPanel();
  }

  /**
   * @param {(data: any, index: number) => HTMLElement} renderItem
   * @param {{ release: ($item: Element) => void, play: Function, rest: Function }} rows - release:
   *   a row leaves the list; play, rest: move a row's bars
   */
  initVirtualScroll(renderItem, rows) {
    this.#rows = rows;
    this.#virtualScroll = new VirtualScroll(this.#$listContainer, {
      itemHeight: 68,
      bufferSize: 5,
      // A row drawn again while its file plays: its bars follow the sound at once
      renderItem: (data, index) => {
        const $item = renderItem(data, index);
        if (data.id === this.#playing?.id) rows.play($item, this.#playing.spectrum);
        return $item;
      },
      onRemoveItem: rows.release
    });
  }

  /**
   * The bars of the playing file's row follow its sound
   * @param {string} id
   * @param {import('../../ui/spectrum/SpectrumBars').SpectrumSource} spectrum
   */
  showSpectrum(id, spectrum) {
    this.hideSpectrum();
    this.#playing = { id, spectrum };
    const $item = this.#row(id);
    if ($item) this.#rows?.play($item, spectrum);
  }

  /** The playing row's bars back to rest */
  hideSpectrum() {
    const $item = this.#playing && this.#row(this.#playing.id);
    if ($item) this.#rows?.rest($item);
    this.#playing = null;
  }

  /** @param {string} id */
  #row(id) {
    return this.getItemsContainer()?.querySelector(`.library-item[data-id="${CSS.escape(id)}"]`);
  }

  /**
   * Whether a separation is starting or running: the buttons that separate are off meanwhile
   * (a row drawn later asks the presenter itself)
   * @param {boolean} busy
   */
  setStemsBusy(busy) {
    this.getItemsContainer()
      ?.querySelectorAll('.library-stems:not(.is-made)')
      .forEach($button => {
        /** @type {HTMLButtonElement} */ ($button).disabled = busy;
      });
  }

  setItems(items) {
    this.#virtualScroll?.setItems(items);
  }

  getItemsContainer() {
    return this.#virtualScroll?.getItemsContainer();
  }

  scrollToItem(id) {
    this.#virtualScroll?.scrollToItem(id);
  }

  /** The library fills its parent: all of it goes */
  onDestroy() {
    this.#virtualScroll?.destroy();
    this.#miniPlayer?.destroy();
    this.$parent.replaceChildren();
  }

  openFilePicker() {
    this.#$fileInput?.click();
  }

  openFolderPicker() {
    this.#$folderInput?.click();
  }

  updateSelection(selectedCount, totalCount, allSelected) {
    this.#listHeader.updateState({ count: totalCount, selectedCount, allSelected });
  }

  updateSortDirection(isDesc) {
    this.#toolbar.updateSortDir(isDesc);
  }

  showEmptyState() {
    this.#dropzone.show();
    this.#listHeader.hide();
    this.#$listContainer?.classList.add(CSS_CLASS.HIDE);
  }

  hideEmptyState() {
    this.#dropzone.hide();
    this.#listHeader.show();
    this.#$listContainer?.classList.remove(CSS_CLASS.HIDE);
  }

  /**
   * How far the stems of an item are; an item drawn later asks the presenter itself
   * @param {string} id
   * @param {import('./view/createItemRenderer').StemsJob | null} job - null when none are being
   *   separated
   */
  setStemsProgress(id, job) {
    const $item = this.getItemsContainer()?.querySelector(
      `.library-item[data-id="${CSS.escape(id)}"]`
    );
    if ($item) setStemsProgress(/** @type {HTMLElement} */ ($item), job);
  }

  refreshVisibleSelections(selectedIds) {
    this.getItemsContainer()
      ?.querySelectorAll('.library-item')
      .forEach($item => {
        const { id } = $item.dataset;
        const isSelected = selectedIds.includes(id);
        $item.classList.toggle(CSS_CLASS.SELECTED, isSelected);
      });
  }

  setPlayButtonState(id, isPlaying) {
    const $btn = this.getItemsContainer()?.querySelector(`.audio-play[data-id="${id}"]`);
    if ($btn) {
      setIcon($btn.querySelector('i'), isPlaying ? 'pause-fill' : 'play-fill');
    }
  }

  showUploadList() {
    this.#uploadPanel.show();
  }

  hideUploadList() {
    this.#uploadPanel.hide();
  }

  createUploadHeader(totalFiles) {
    this.#uploadPanel.createHeader(totalFiles);
  }

  createUploadItem(file, index) {
    return this.#uploadPanel.createItem(file, index);
  }

  updateUploadItemProgress(index, percent) {
    this.#uploadPanel.updateItemProgress(index, percent);
  }

  setUploadItemState(index, state) {
    this.#uploadPanel.setItemState(index, state);
  }

  setUploadItemWarning(index, text) {
    this.#uploadPanel.setItemWarning(index, text);
  }

  updateTotalProgress(completedFiles, currentPercent, totalFiles) {
    this.#uploadPanel.updateTotalProgress(completedFiles, currentPercent, totalFiles);
  }

  setUploadComplete(successCount, totalFiles) {
    this.#uploadPanel.setComplete(successCount, totalFiles);
  }

  showMiniPlayer(trackName) {
    this.#miniPlayer.show(trackName);
  }

  hideMiniPlayer() {
    this.#miniPlayer.hide();
  }

  updateMiniPlayerState(isPlaying) {
    this.#miniPlayer.updateState(isPlaying);
  }

  setMiniPlayerWaveform(peaks, duration) {
    this.#miniPlayer.setWaveform(peaks, duration);
  }

  setMiniPlayerProgress(currentTime) {
    this.#miniPlayer.setWaveformProgress(currentTime);
  }

  clearMiniPlayerWaveform() {
    this.#miniPlayer.clearWaveform();
  }
}
