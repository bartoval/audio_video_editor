import { getUuid } from '../../services/workspace';
import { deleteAudioLibraryItem, getAudioList } from '../../services/api';
import { STEMS } from '../../lib/stems/separate';

/** A stem of a song still in the library: listed under it, not among the songs */
const parentOf = (items, item) =>
  item.stemOf ? items.find(other => other.id === item.stemOf) : undefined;

/**
 * LibraryModel - manages audio library data and selection state
 */
export default class LibraryModel {
  #items = [];
  #filteredItems = [];
  #selectedIds = new Set();
  #currentPlayingId = null;
  #searchQuery = '';
  #sortField = 'name';
  #sortDesc = false;
  /** Songs whose stems are shown under them */
  #openStems = new Set();
  #listeners = new Map();

  on(event, callback) {
    if (!this.#listeners.has(event)) {
      this.#listeners.set(event, new Set());
    }
    this.#listeners.get(event).add(callback);

    return () => this.off(event, callback);
  }

  off(event, callback) {
    this.#listeners.get(event)?.delete(callback);
  }

  #emit(event, payload) {
    const listeners = this.#listeners.get(event);
    if (listeners) {
      listeners.forEach(cb => {
        try {
          cb(payload);
        } catch (err) {
          console.error('[LibraryModel] Listener error', err);
        }
      });
    }
  }

  getItems() {
    return this.#filteredItems;
  }

  getAllItems() {
    return this.#items;
  }

  getItemById(id) {
    return this.#items.find(item => item.id === id);
  }

  getItemCount() {
    return this.#filteredItems.length;
  }

  getTotalCount() {
    return this.#items.length;
  }

  isEmpty() {
    return this.#items.length === 0;
  }

  setItems(items) {
    this.#items = items;
    this.#selectedIds.clear();
    this.#applyFilterAndSort();
  }

  removeItem(id) {
    this.#items = this.#items.filter(item => item.id !== id);
    this.#selectedIds.delete(id);

    if (this.#currentPlayingId === id) {
      this.#currentPlayingId = null;
    }

    this.#applyFilterAndSort();
  }

  setSearchQuery(query) {
    this.#searchQuery = query.toLowerCase().trim();
    this.#applyFilterAndSort();

    return this.#filteredItems;
  }

  setSortField(field) {
    this.#sortField = field;
    this.#applyFilterAndSort();

    return this.#filteredItems;
  }

  toggleSortDirection() {
    this.#sortDesc = !this.#sortDesc;
    this.#applyFilterAndSort();

    return { items: this.#filteredItems, isDesc: this.#sortDesc };
  }

  isSortDesc() {
    return this.#sortDesc;
  }

  /** @param {string} id - a song */
  stemsOf(id) {
    return this.#items
      .filter(item => item.stemOf === id)
      .sort((a, b) => STEMS.indexOf(a.stem) - STEMS.indexOf(b.stem));
  }

  /** @param {string} id - a song */
  areStemsOpen(id) {
    return this.#openStems.has(id);
  }

  /**
   * Show or hide a song's stems under it
   * @param {string} id
   */
  toggleStems(id) {
    if (this.#openStems.has(id)) this.#openStems.delete(id);
    else this.#openStems.add(id);
    this.#applyFilterAndSort();

    return this.#filteredItems;
  }

  #applyFilterAndSort() {
    // Songs sorted and searched; a song's stems follow it while they are open
    let items = this.#items.filter(item => !parentOf(this.#items, item));

    if (this.#searchQuery) {
      items = items.filter(item => item.name?.toLowerCase().startsWith(this.#searchQuery));
    }

    const dir = this.#sortDesc ? -1 : 1;

    items.sort((a, b) => {
      let result = 0;

      switch (this.#sortField) {
        case 'name':
          result = (a.name || '').localeCompare(b.name || '');
          break;
        case 'duration':
          result = (a.duration || 0) - (b.duration || 0);
          break;
        case 'date':
          result = new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
          break;
      }

      return result * dir;
    });

    this.#filteredItems = items.flatMap(item =>
      this.#openStems.has(item.id) ? [item, ...this.stemsOf(item.id)] : [item]
    );
  }

  getSelectedIds() {
    return [...this.#selectedIds];
  }

  getSelectedCount() {
    return this.#selectedIds.size;
  }

  isSelected(id) {
    return this.#selectedIds.has(id);
  }

  isAllSelected() {
    return this.#selectedIds.size === this.#items.length && this.#items.length > 0;
  }

  toggleSelection(id) {
    if (this.#selectedIds.has(id)) {
      this.#selectedIds.delete(id);
    } else {
      this.#selectedIds.add(id);
    }
  }

  selectAll() {
    this.#items.forEach(({ id }) => this.#selectedIds.add(id));
  }

  deselectAll() {
    this.#selectedIds.clear();
  }

  getCurrentPlayingId() {
    return this.#currentPlayingId;
  }

  setCurrentPlayingId(id) {
    this.#currentPlayingId = id;
  }

  isPlaying(id) {
    return this.#currentPlayingId === id;
  }

  async load() {
    const metaInfoList = await getAudioList();

    this.#items = Object.entries(metaInfoList).map(([id, data]) => ({ ...data, id }));
    this.#selectedIds.clear();
    this.#applyFilterAndSort();

    return this.#filteredItems;
  }

  async deleteItem(id) {
    const uuid = getUuid();

    if (!uuid) {
      throw new Error('No project selected');
    }

    const { status } = await deleteAudioLibraryItem(id);

    if (status !== 'deleted') {
      throw new Error('Failed to delete');
    }

    this.removeItem(id);
    this.#emit('removed', { id });

    return true;
  }

  async deleteSelected() {
    const idsToDelete = [...this.#selectedIds];
    const results = [];

    for (const id of idsToDelete) {
      try {
        await this.deleteItem(id);
        results.push({ id, success: true });
      } catch (err) {
        results.push({ id, success: false, error: err });
      }
    }

    return results;
  }
}
