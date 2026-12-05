import * as ShortcutService from '../../../services/ShortcutService';
import * as ToolMode from '../../../services/ToolMode';
import { TRACK_ACTION } from '../../../config/constants';
import SnappingService from '../../../services/SnappingService';
import { playbackStore } from '../../../store';
import { getPosXFromTime } from '../../../lib';

const SHORTCUT_ACTIONS = [
  'toggleInspector',
  'addMarker',
  'deleteSelectedMarker',
  'deleteMarker',
  'toggleSplitMode',
  'splitSelectedAtPlayhead',
  'duplicateSelectedTrack',
  'deleteSelectedTrack',
  'toggleMuteSelectedTrack',
  'toggleSnap',
  'toggleCutMode',
  'goToPreviousMarker',
  'goToNextMarker',
  'toggleLoop',
  'zoomIn',
  'zoomOut',
  'zoomToFit'
];

/**
 * Register all navigator keyboard shortcuts.
 * Returns a cleanup function that removes all handlers.
 *
 * @param {{ inspector: any, markers: any, tracks: any, scrollBy: (fraction: number) => void, onLoopToggle: () => void, zoom: { in: () => void, out: () => void, fit: () => void } }} deps
 * @returns {() => void}
 */
export function registerNavigatorShortcuts({
  inspector,
  markers,
  tracks,
  scrollBy,
  onLoopToggle,
  zoom
}) {
  const panKeys = { 'Ctrl+Shift+ArrowLeft': -0.1, 'Ctrl+Shift+ArrowRight': 0.1 };
  for (const [key, fraction] of Object.entries(panKeys)) {
    ShortcutService.register(
      key,
      () => {
        scrollBy(fraction);
        return true;
      },
      { global: true, repeat: true }
    );
  }
  ShortcutService.setActionHandler('toggleInspector', () => inspector.toggle());
  ShortcutService.setActionHandler('addMarker', () => markers.addAtPlayhead());

  // The marker that has the focus (Tab), selected or not
  ShortcutService.setActionHandler('deleteMarker', markerId => {
    markers.remove(markerId);

    return true;
  });

  ShortcutService.setActionHandler('deleteSelectedMarker', () => {
    const selected = markers.getSelected();

    if (selected) {
      markers.remove(selected.getId());

      return true;
    }

    return false;
  });

  // Tools need no selection: the shortcut picks the tool, like its button
  ShortcutService.setActionHandler('toggleSplitMode', () => ToolMode.toggle(TRACK_ACTION.SPLIT));

  // The selected clip, divided where the playhead is (the later part stays selected)
  ShortcutService.setActionHandler('splitSelectedAtPlayhead', () => {
    const selected = tracks.getSelected();

    return selected
      ? tracks.splitAt(selected, getPosXFromTime(playbackStore.getState().time))
      : false;
  });

  ShortcutService.setActionHandler('duplicateSelectedTrack', () => {
    const selected = tracks.getSelected();

    if (selected) {
      tracks.clone(selected);
    }
  });

  ShortcutService.setActionHandler('deleteSelectedTrack', () => {
    const selected = tracks.getSelected();

    if (selected) {
      tracks.remove(selected);
    }
  });

  ShortcutService.setActionHandler('toggleMuteSelectedTrack', () => {
    const selected = tracks.getSelected();

    if (selected) {
      tracks.toggleMute(selected);
    }
  });

  ShortcutService.setActionHandler('toggleSnap', () => {
    SnappingService.setEnabled(!SnappingService.isEnabled());
  });

  ShortcutService.setActionHandler('toggleCutMode', () => ToolMode.toggle(TRACK_ACTION.CUT));

  ShortcutService.setActionHandler('goToPreviousMarker', () => {
    markers.goToPrevious(playbackStore.getState().time);
  });

  ShortcutService.setActionHandler('goToNextMarker', () => {
    markers.goToNext(playbackStore.getState().time);
  });

  ShortcutService.setActionHandler('toggleLoop', () => {
    onLoopToggle();
  });

  if (zoom) {
    ShortcutService.setActionHandler('zoomIn', () => zoom.in());
    ShortcutService.setActionHandler('zoomOut', () => zoom.out());
    ShortcutService.setActionHandler('zoomToFit', () => zoom.fit());
  }

  return () => {
    Object.keys(panKeys).forEach(ShortcutService.unregister);
    SHORTCUT_ACTIONS.forEach(action => ShortcutService.clearActionHandler(action));
  };
}
