// @ts-check

import { LABEL, TRACK_ACTION } from '../../../../config/constants';
import { getTimeFromPosX, getTimelinePosXFromClientX } from '../../../../lib';
import { ZoneListController } from '../../../core/zones';
import Track from './TrackPresenter';
import TracksEventHandler from './TracksEventHandler';
import { CutZoneOverlay } from './views';
import * as ToolMode from '../../../../services/ToolMode';
import * as CutService from '../../../../services/CutService';
import { clipHue, icon } from '../../../../ui';
import { project, selectors } from '../../../../project';
import { newId } from '../../../../project/model';
import { mix } from '../../../../project/mix';
import { STEM_ICONS } from '../../../../project/buses';
import audioEngine from '../../../../services/audioEngine';
import uiStore from '../../../../store/uiStore';

/**
 * A separation's stem's bus shows what it carries; other audio's has its own icon
 * @param {{ stem?: string }} stem
 */
const iconOf = ({ stem }) => (stem && STEM_ICONS[stem] ? { icon: STEM_ICONS[stem] } : {});

/**
 * TracksController - Manages audio tracks in the timeline
 *
 * It draws the clips of the project store (ADR 008) and turns what the user does into
 * commands. Tool-first: tools act on the clip clicked, no prior selection needed.
 */
export default class TracksController {
  #controller = null;
  #$tracks = null;
  #$placeholder = null;
  #ruler = null;
  #cutZoneOverlay = null;
  #eventHandler = null;
  /** @type {(() => void) | null} */
  #unsubscribeProject = null;
  /** @type {(() => void) | null} */
  #unsubscribeSolo = null;
  /** @type {(() => void) | null} */
  #unsubscribeCut = null;

  onMove = null;
  onSetMenu = null;
  onRevealSelection = null;
  onTracksChange = null;

  constructor($parent, callbacks = {}) {
    this.onMove = callbacks.onMove || (() => {});
    this.onSetMenu = callbacks.onSetMenu || (() => {});
    this.onRevealSelection = callbacks.onRevealSelection || (() => {});
    this.onTracksChange = callbacks.onTracksChange || (() => {});

    this.#$tracks = this.#createTracksElement($parent);
    this.#$placeholder = this.#createPlaceholder();
    this.#controller = new ZoneListController(this.#$tracks);
    this.#eventHandler = new TracksEventHandler(this, this.#controller, this.#$tracks);
    this.#cutZoneOverlay = new CutZoneOverlay(this.#$tracks, this.#handleCutConfirm);
    this.#unsubscribeCut = CutService.onChange(change => this.#cutZoneOverlay?.update(change));
  }

  /**
   * Show the open project and follow it: every change of the project store is drawn
   * @param {Object} ruler
   */
  async init(ruler) {
    this.#ruler = ruler;
    await this.#controller.init(ruler);

    this.#unsubscribeProject?.();
    this.#unsubscribeProject = project.subscribe(current => this.#render(current));
    // A solo changes what the mix plays, not the project (ADR 018)
    let solo = uiStore.getState().soloBuses;
    this.#unsubscribeSolo?.();
    this.#unsubscribeSolo = uiStore.subscribe(({ soloBuses }) => {
      if (soloBuses === solo) return;
      solo = soloBuses;
      audioEngine.setMix(mix(project.getProject(), { solo }));
    });
    this.#render(project.getProject());

    return true;
  }

  /**
   * Bring rows and clips on screen in line with the project
   * @param {import('../../../../project/model').Project} current
   * @param {{ force?: boolean }} [options] - force: also drop previews (a refused drag)
   */
  #render(current, { force = false } = {}) {
    const controller = this.#controller;

    if (!controller) {
      return;
    }

    // The engine first: new clips find their audio there
    audioEngine.setMix(mix(current, { solo: uiStore.getState().soloBuses }));

    // Clips no longer in the project
    const gone = controller.getAllChildren().filter(zone => !current.clips[zone.getId()]);

    for (const zone of gone) {
      controller.remove(zone.getId());
      zone.clean();
    }

    // One row element per row, in the project's order; its clips take the row's hue
    const $rows = new Map();

    current.rows.forEach(({ id }, index) => {
      const $row = controller.getComposite(id) || controller.addComposite(id);
      $row.parentNode?.appendChild($row);
      $row.style.setProperty('--clip-hue', clipHue(index));
      $rows.set(id, $row);
    });

    for (const clip of Object.values(current.clips)) {
      const $row = $rows.get(clip.rowId);
      const zone = controller.getChild(clip.id);

      if (!zone) {
        const track = new Track(clip, $row);
        this.#setupTrackCallbacks(track);
        controller.add(track, null);
        continue;
      }

      const $root = zone.getRoot();

      if ($root.parentNode !== $row) {
        $row.appendChild($root);
        $root.setAttribute('data-zone-group', clip.rowId);
      }

      zone.update(clip, { force });
    }

    for (const $row of controller.getGroups()) {
      if (!$rows.has($row.getAttribute('data-zone-group'))) {
        $row.remove();
      }
    }

    if (controller.getSelected() && !current.clips[controller.getSelected().getId()]) {
      controller.setSelected(null);
    }

    controller.zoom();
    this.#updatePlaceholder();
    this.onSetMenu(this);
    this.onTracksChange();
  }

  /**
   * Change the project: the commands `fn` sends are one undo step. A refused one leaves
   * the timeline as the project has it.
   * @param {string} label
   * @param {() => void} fn
   */
  #change(label, fn) {
    const result = project.transaction(label, fn);

    if (!result.ok) {
      console.warn('[TracksController]', result.error);
      this.#render(project.getProject(), { force: true });
    }

    return result;
  }

  /** Inside a change: a row left without clips goes away, as it does on screen */
  #dropRowIfEmpty(rowId) {
    if (selectors.rowClips(project.getProject(), rowId).length === 0) {
      project.execute({ type: 'row.remove', rowId });
    }
  }

  /**
   * Put songs of the library on the timeline: each on a new row, or all on the row given
   * @param {Array<{ id: string | number, label?: string, duration: number }>} audios
   * @param {{ start?: number, rowId?: string | null, outputs?: string[] }} [options] - outputs:
   *   the bus each goes to (default Master)
   */
  addFromLibrary(audios, { start = 0, rowId = null, outputs = [] } = {}) {
    return this.#change('Add to timeline', () => {
      for (const [index, audio] of audios.entries()) {
        const row = rowId ?? newId();

        if (!rowId) {
          project.execute({ type: 'row.add', id: row });
        }

        project.execute({
          type: 'clip.add',
          clip: {
            rowId: row,
            audioId: String(audio.id),
            label: audio.label ?? '',
            start: Math.max(0, start),
            source: { start: 0, end: audio.duration },
            ...(outputs[index] && { output: outputs[index] })
          }
        });
      }
    });
  }

  /**
   * A song's stems, made: each of its clips on the timeline gives way to them (aligned, each as
   * the clip was, ADR 018), each stem going to a bus of its own, shared by the song's clips; a
   * song not on the timeline gets them on rows of their own. One step.
   * @param {string} audioId - the song
   * @param {Array<{ id: string, label: string, duration: number, stem?: string }>} stems - stem:
   *   which of a separation's, so its bus shows what it carries
   */
  placeStems(audioId, stems) {
    if (stems.length === 0) return null;
    const clips = Object.values(project.getProject().clips).filter(
      clip => clip.audioId === audioId
    );
    const busIds = stems.map(() => newId());
    if (clips.length === 0) {
      return this.#change(LABEL.SEPARATE_STEMS, () => {
        stems.forEach((stem, index) =>
          project.execute({
            type: 'bus.add',
            bus: {
              id: busIds[index],
              name: stem.label || `${LABEL.STEM} ${index + 1}`,
              kind: 'bus',
              ...iconOf(stem)
            }
          })
        );
        this.addFromLibrary(stems, { outputs: busIds });
      });
    }

    return this.#change(LABEL.SEPARATE_STEMS, () => {
      for (const clip of clips) {
        project.execute({
          type: 'clip.toStems',
          clipId: clip.id,
          stems: stems.map(stem => ({ audioId: stem.id, label: stem.label, ...iconOf(stem) })),
          busIds
        });
      }
    });
  }

  /**
   * A clip dragged to a new place (and row): the project takes it in one step
   * @param {Track} zone
   * @param {{ group: HTMLElement | null, isNewRow: boolean, insertBefore: HTMLElement | null } | null} target - row under the pointer, null to keep the row
   */
  commitMove(zone, target) {
    const clip = zone.getClip();
    const start = Math.max(0, zone.getStart());

    return this.#change('Move clip', () => {
      let rowId = clip.rowId;

      if (target?.isNewRow) {
        const current = project.getProject();
        const before = target.insertBefore?.getAttribute('data-zone-group');
        const index = before ? selectors.rowIndex(current, before) : current.rows.length;
        rowId = newId();
        project.execute({ type: 'row.add', id: rowId, index });
      } else if (target?.group) {
        rowId = target.group.getAttribute('data-zone-group');
      }

      if (Math.abs(start - clip.start) > 1e-9 || rowId !== clip.rowId) {
        project.execute({ type: 'clip.move', clipId: clip.id, start, rowId });
      }

      if (rowId !== clip.rowId) {
        this.#dropRowIfEmpty(clip.rowId);
      }
    });
  }

  /**
   * @param {string | number} id
   * @param {{ reveal?: boolean }} [options] - reveal: the user picked this clip, so show
   *   its details (opens the Inspector). Selections made by code (new track, split,
   *   duplicate) leave the side panel alone.
   */
  select(id, { reveal = false } = {}) {
    const previousZone = this.#controller.getSelected();

    if (previousZone !== null) {
      previousZone.deselect();
    }

    const currentZone =
      this.#controller.setSelected(this.#controller.getChild(id)) && this.#controller.getSelected();

    if (currentZone !== null) {
      currentZone.select();
    }

    this.onSetMenu(this);

    if (reveal && currentZone) {
      this.onRevealSelection();
    }

    return currentZone;
  }

  getSelected() {
    return this.#controller.getSelected();
  }

  /** The user clicked the clip that is already selected: show its details anyway */
  revealSelection() {
    if (this.#controller.getSelected()) {
      this.onRevealSelection();
    }
  }

  #setupTrackCallbacks(track) {
    track.setContainerCallbacks({
      getTimeFromClientX: clientX => this.getTimeFromClientX(clientX)
    });
  }

  /**
   * Remove a clip; its row goes with it when it was the last one there
   * @param {Object|string|null} zoneOrId - the clip, its id, or null for the selected one
   * @returns {Promise<boolean>}
   */
  remove(zoneOrId = null) {
    const zone =
      zoneOrId === null
        ? this.#controller.getSelected()
        : typeof zoneOrId === 'object'
          ? zoneOrId
          : this.#controller.getChild(zoneOrId);

    if (!zone) {
      return Promise.resolve(false);
    }

    const { id, rowId } = zone.getClip();
    const result = this.#change('Delete clip', () => {
      project.execute({ type: 'clip.remove', clipId: id });
      this.#dropRowIfEmpty(rowId);
    });

    return Promise.resolve(result.ok);
  }

  /**
   * Remove every clip that plays a library audio (the audio was deleted)
   * @param {string|number} idTrack
   * @returns {Promise<number>} removed count
   */
  async removeByTrackId(idTrack) {
    const clips = Object.values(project.getProject().clips).filter(
      clip => clip.audioId === String(idTrack)
    );

    if (clips.length === 0) {
      return 0;
    }

    const result = this.#change('Remove deleted audio', () => {
      for (const clip of clips) {
        project.execute({ type: 'clip.remove', clipId: clip.id });
        this.#dropRowIfEmpty(clip.rowId);
      }
    });

    return result.ok ? clips.length : 0;
  }

  /**
   * Clone a track - accepts zone directly for tool-first pattern
   * @param {Object|null} zone - Zone to clone, or null for selected
   */
  clone(zone = null) {
    const targetZone = zone || this.#controller.getSelected();

    if (!targetZone) {
      return false;
    }

    return this.#change('Duplicate clip', () => {
      project.execute({ type: 'clip.duplicate', clipId: targetZone.getId() });
    }).ok;
  }

  getCount() {
    return this.#controller.getNumChildren();
  }

  getMaxEndTime() {
    const numChildren = this.#controller.getNumChildren();

    if (numChildren === 0) {
      return 0;
    }

    let maxEnd = 0;

    for (let i = 0; i < numChildren; i++) {
      const track = this.#controller.getChildByIndex(i);
      const endTime = track.getStart() + track.getDuration();
      maxEnd = Math.max(maxEnd, endTime);
    }

    return maxEnd;
  }

  /** The active clip tool (TRACK_ACTION), or null */
  getTool() {
    return ToolMode.getMode();
  }

  /**
   * Apply the active tool to the clip clicked
   * @param {Object} zone
   * @param {number} posX - where the clip was clicked
   * @returns {boolean} whether a tool took the click
   */
  applyTool(zone, posX) {
    switch (ToolMode.getMode()) {
      case TRACK_ACTION.SPLIT:
        this.splitAt(zone, posX);

        return true;
      case TRACK_ACTION.DUPLICATE:
        this.clone(zone);

        return true;
      case TRACK_ACTION.MUTE:
        this.toggleMute(zone);

        return true;
      case TRACK_ACTION.DELETE:
        this.remove(zone);

        return true;
      default:
        return false;
    }
  }

  /**
   * Split a clip where it was clicked; nothing happens too close to its ends
   * @param {Object} zone
   * @param {number} posX
   */
  splitAt(zone, posX) {
    const time = getTimeFromPosX(posX);
    const ids = [newId(), newId()];
    const result = this.#change('Split clip', () => {
      project.execute({ type: 'clip.split', clipId: zone.getId(), time, ids });
    });

    if (result.ok) {
      this.select(ids[1]);
    }

    return result.ok;
  }

  /**
   * Cut region - removes the selected time range from a clip; the parts before and
   * after it stay as clips
   * @param {Object} zone - The zone to cut
   * @param {number} startTime - Cut region start time (absolute)
   * @param {number} endTime - Cut region end time (absolute)
   */
  cutRegion(zone, startTime, endTime) {
    const validation = CutService.validateCutRegion(zone, startTime, endTime);

    if (!validation.valid) {
      console.warn('[TracksController]', validation.error);

      return false;
    }

    const ids = [newId(), newId()];
    const result = this.#change('Cut clip', () => {
      project.execute({
        type: 'clip.cut',
        clipId: zone.getId(),
        from: startTime,
        to: endTime,
        ids
      });
    });
    const kept = ids.find(id => this.#controller.getChild(id));

    if (kept) {
      this.select(kept);
    }

    return result.ok;
  }

  /**
   * Toggle mute on a zone
   * @param {Object} zone - The zone to toggle mute on
   */
  toggleMute(zone) {
    if (!zone) {
      return false;
    }

    return this.#change(zone.isMuted() ? 'Unmute clip' : 'Mute clip', () => {
      project.execute({ type: 'clip.setMuted', clipId: zone.getId(), muted: !zone.isMuted() });
    }).ok;
  }

  back() {
    const currentZone = this.#controller.getSelected();
    const posX = this.#controller.getPosX();
    const range = this.#ruler.getRange();
    const nextPosX = posX - range.width / 2 - range.left;
    const startPosX = currentZone.getStartPosX();
    const finalPosX = nextPosX < startPosX ? startPosX : nextPosX;

    this.onMove(finalPosX);

    return true;
  }

  forward() {
    const currentZone = this.#controller.getSelected();
    const posX = this.#controller.getPosX();
    const range = this.#ruler.getRange();
    const nextPosX = posX + range.width / 2 + range.left;
    const startPosX = currentZone.getStartPosX();
    const maxWidth = this.#ruler.getMaxWidth();
    const endPosX =
      maxWidth > startPosX + currentZone.getWidth() ? startPosX + currentZone.getWidth() : maxWidth;
    const finalPosX = nextPosX > endPosX ? endPosX : nextPosX;

    this.onMove(finalPosX);

    return true;
  }

  zoom() {
    return this.#controller.zoom();
  }

  moveTo(posX) {
    if (posX < 0) {
      return false;
    }

    return this.#controller.moveTo(posX);
  }

  updateFrame(posX) {
    if (posX <= 0) {
      return false;
    }

    return this.#controller.updateFrame(posX);
  }

  getChild(id) {
    return this.#controller.getChild(id);
  }

  /** @returns {number} number of tracks */
  getNumTracks() {
    return this.#controller.getNumChildren();
  }

  /**
   * @param {number} index
   * @returns {Track|null}
   */
  getChildByIndex(index) {
    return this.#controller.getChildByIndex(index);
  }

  getRulerPosX() {
    return this.#ruler?.getPosX() ?? 0;
  }

  /** @param {number} clientX */
  getPosXFromClientX(clientX) {
    return getTimelinePosXFromClientX(clientX, this.#$tracks, this.getRulerPosX());
  }

  /** @param {number} clientX */
  getTimeFromClientX(clientX) {
    return getTimeFromPosX(this.getPosXFromClientX(clientX));
  }

  #handleCutConfirm = () => {
    const cutInfo = CutService.confirm();

    if (cutInfo) {
      const { zone, startTime, endTime } = cutInfo;

      if (zone && zone.model) {
        this.cutRegion(zone, startTime, endTime);
      }
    }

    // The cut tool stays on for the next cut, on this clip or another
  };

  #createTracksElement($parent) {
    const $tracks = document.createElement('div');
    $tracks.className = 'tracks';
    $tracks.dataset.testid = 'tracks-container';
    $parent.appendChild($tracks);

    return $tracks;
  }

  #createPlaceholder() {
    const $placeholder = document.createElement('div');
    $placeholder.className = 'tracks-placeholder';
    $placeholder.innerHTML = `
      <div class="tracks-placeholder-content">
        ${icon('music-note-list')}
        <p>${LABEL.TIMELINE_EMPTY}</p>
      </div>
    `;
    this.#$tracks.appendChild($placeholder);

    return $placeholder;
  }

  #updatePlaceholder() {
    const hasChildren = this.#controller.getNumChildren() > 0;
    this.#$placeholder.style.display = hasChildren ? 'none' : 'flex';
  }

  destroy() {
    this.#unsubscribeProject?.();
    this.#unsubscribeProject = null;
    this.#unsubscribeSolo?.();
    this.#unsubscribeSolo = null;

    this.#eventHandler?.destroy();
    this.#eventHandler = null;

    this.#unsubscribeCut?.();
    this.#unsubscribeCut = null;
    this.#cutZoneOverlay?.destroy();
    this.#cutZoneOverlay = null;

    this.#$placeholder?.remove();
    this.#$placeholder = null;

    this.#$tracks?.remove();
    this.#$tracks = null;

    this.#controller = null;
    this.#ruler = null;

    this.onMove = null;
    this.onSetMenu = null;
    this.onRevealSelection = null;
    this.onTracksChange = null;
  }
}
