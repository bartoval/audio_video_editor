/**
 * LibraryActions - handles delete, selection, search, sort, drag
 */
import { ConfirmModal } from '../../core';
import ErrorHandler from '../../../services/ErrorHandler';
import { uiStore } from '../../../store';
import { ERROR_CONTEXT, LABEL } from '../../../config/constants';

export default class LibraryActions {
  #model = null;
  #view = null;
  #playback = null;
  #onEmpty = null;
  #onAddToTimeline = null;

  setModel(model) {
    this.#model = model;
  }

  setView(view) {
    this.#view = view;
  }

  setPlayback(playback) {
    this.#playback = playback;
  }

  setCallbacks({ onEmpty, onAddToTimeline }) {
    this.#onEmpty = onEmpty;
    this.#onAddToTimeline = onAddToTimeline;
  }

  handleSelectAll() {
    if (this.#model.isAllSelected()) {
      this.#model.deselectAll();
    } else {
      this.#model.selectAll();
    }

    this.#updateSelection();
    this.#view?.refreshVisibleSelections(this.#model.getSelectedIds());
  }

  toggleSelection(id) {
    this.#model.toggleSelection(id);
    this.#updateSelection();
    this.#view?.updateItemSelection(id, this.#model.isSelected(id));
  }

  async confirmDeleteItem(id, name) {
    const confirmed = await ConfirmModal.show({
      title: LABEL.DELETE_TRACK,
      message: LABEL.DELETE_TRACK_PROMPT(name),
      confirmText: LABEL.DELETE,
      danger: true
    });

    if (confirmed) {
      await this.#deleteItem(id);
    }
  }

  async handleDeleteSelected() {
    const count = this.#model.getSelectedCount();

    if (count === 0) {
      return;
    }

    const confirmed = await ConfirmModal.show({
      title: LABEL.DELETE_TRACKS,
      message: LABEL.DELETE_TRACKS_PROMPT(count),
      confirmText: LABEL.DELETE,
      danger: true
    });

    if (!confirmed) {
      return;
    }

    const currentPlayingId = this.#playback?.getCurrentPlayingId();
    const results = await this.#model.deleteSelected();

    results.forEach(({ id, success }) => {
      if (success) {
        if (currentPlayingId === id) {
          this.#playback?.stop();
        }

        this.#view?.removeItem(id);
      }
    });

    this.#updateSelection();
    this.#checkEmptyState();
  }

  async #deleteItem(id) {
    try {
      if (this.#playback?.getCurrentPlayingId() === id) {
        this.#playback?.stop();
      }

      await this.#model.deleteItem(id);
      this.#view?.removeItem(id);
      this.#updateSelection();
      this.#checkEmptyState();
    } catch (error) {
      ErrorHandler.handle(error, ERROR_CONTEXT.DELETE_TRACK);
    }
  }

  handleSearch(query) {
    const items = this.#model.setSearchQuery(query);

    this.#view?.setItems(items);
    this.#updateSelection();
  }

  handleSort(field) {
    const items = this.#model.setSortField(field);

    this.#view?.setItems(items);
  }

  handleToggleSortDir() {
    const { items, isDesc } = this.#model.toggleSortDirection();

    this.#view?.setItems(items);
    this.#view?.updateSortDirection(isDesc);
  }

  handleDragStart() {
    uiStore.actions.setDraggingAudio(true);
  }

  handleDragEnd() {
    uiStore.actions.setDraggingAudio(false);

    this.#model.deselectAll();
    this.#updateSelection();
    this.#view?.refreshVisibleSelections([]);
  }

  handleAddToTimeline() {
    const selectedIds = this.#model.getSelectedIds();

    if (selectedIds.length === 0) {
      return;
    }

    const tracks = selectedIds.map(id => {
      const item = this.#model.getItemById(id);

      return {
        id: item.id,
        label: item.name,
        duration: item.duration / 1000
      };
    });

    this.#onAddToTimeline?.(tracks);
    this.#model.deselectAll();
    this.#updateSelection();
    this.#view?.refreshVisibleSelections(this.#model.getSelectedIds());
  }

  addSingleToTimeline(id) {
    const item = this.#model.getItemById(id);

    if (!item) {
      return;
    }

    const track = {
      id: item.id,
      label: item.name,
      duration: item.duration / 1000
    };

    this.#onAddToTimeline?.([track]);
  }

  getSelectedTracks() {
    const selectedIds = this.#model.getSelectedIds();

    return selectedIds.map(id => {
      const item = this.#model.getItemById(id);

      return {
        id: item.id,
        label: item.name,
        duration: item.duration / 1000
      };
    });
  }

  updateSelection() {
    this.#updateSelection();
  }

  #updateSelection() {
    this.#view?.updateSelection(
      this.#model.getSelectedCount(),
      this.#model.getItemCount(),
      this.#model.isAllSelected()
    );
  }

  #checkEmptyState() {
    if (this.#model.isEmpty()) {
      if (this.#playback?.getCurrentPlayingId()) {
        this.#playback?.stop();
      }

      this.#view?.showEmptyState();
      this.#onEmpty?.();
    }
  }

  checkEmptyState() {
    this.#checkEmptyState();
  }
}
