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
  /** Songs whose stems are hidden: a song's stems show under it until closed */
  #closedStems = new Set();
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

  /** The audios listed, a closed song's stems included, the songs made into stems not */
  getItemCount() {
    const listed = new Set(this.#filteredItems.map(item => item.id));
    return this.#countable().filter(item => listed.has(item.id) || listed.has(item.stemOf)).length;
  }

  getTotalCount() {
    return this.#items.length;
  }

  /**
   * Whether a song was made into stems: it counts as gone, its row only heads its stems. Its file
   * stays, so that Undo on the timeline can bring the song back
   * @param {string} id
   */
  isReplaced(id) {
    return this.#items.some(item => item.stemOf === id);
  }

  /** What the library holds for the user: its audios, not the songs made into stems */
  #countable() {
    return this.#items.filter(item => !this.isReplaced(item.id));
  }

  /**
   * What selecting an item selects: a song made into stems stands for its stems
   * @param {string} id
   */
  #groupOf(id) {
    return this.isReplaced(id) ? this.stemsOf(id).map(stem => stem.id) : [id];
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
    return !this.#closedStems.has(id);
  }

  /**
   * Show or hide a song's stems under it
   * @param {string} id
   */
  toggleStems(id) {
    if (this.#closedStems.has(id)) this.#closedStems.delete(id);
    else this.#closedStems.add(id);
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

    // Under its song a stem is marked so: there its row names only the stem
    this.#filteredItems = items.flatMap(item =>
      this.areStemsOpen(item.id)
        ? [item, ...this.stemsOf(item.id).map(stem => ({ ...stem, underSong: true }))]
        : [item]
    );
  }

  getSelectedIds() {
    return [...this.#selectedIds];
  }

  getSelectedCount() {
    return this.#selectedIds.size;
  }

  /**
   * Whether an item is selected; a song made into stems while all its stems are
   * @param {string} id
   */
  isSelected(id) {
    return this.#groupOf(id).every(member => this.#selectedIds.has(member));
  }

  isAllSelected() {
    const count = this.#countable().length;
    return count > 0 && this.#selectedIds.size === count;
  }

  /**
   * Select or deselect an item; a song made into stems selects its stems
   * @param {string} id
   */
  toggleSelection(id) {
    const select = !this.isSelected(id);
    for (const member of this.#groupOf(id)) {
      if (select) this.#selectedIds.add(member);
      else this.#selectedIds.delete(member);
    }
  }

  selectAll() {
    this.#countable().forEach(({ id }) => this.#selectedIds.add(id));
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

    const song = this.getItemById(id)?.stemOf;
    const { status } = await deleteAudioLibraryItem(id);

    if (status !== 'deleted') {
      throw new Error('Failed to delete');
    }

    this.removeItem(id);
    this.#emit('removed', { id });

    // A song made into stems goes with the last of them: it counted as gone already
    if (song && this.getItemById(song) && !this.isReplaced(song)) await this.deleteItem(song);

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
