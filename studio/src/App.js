/**
 * Audio Video Sync Studio
 */
import './styles/index.css';
import Library from './components/audioLibrary';
import Navigator from './components/timeline/Navigator';
import Video from './components/playback/video';
import Player from './components/playback/PlayerPresenter';
import { ToastPresenter } from './components/core/toast';
import { Header } from './components/header';
import { StatusBarPresenter } from './components/footer';
import { AppLoader } from './components/loader';
import Mediator from './components/Mediator';
import { SidePanel } from './components/sidePanel';
import { MixerPresenter } from './components/mixer';
import * as Workspace from './services/workspace';
import * as Api from './services/api';
import * as Offline from './services/local';
import * as EventService from './services/EventService';
import * as ShortcutService from './services/ShortcutService';
import PlaybackController from './services/PlaybackController';
import { EVENT, LABEL } from './config/constants';
import { SIDE_COLUMN } from './config/ui';
import { NAV } from './config/routes';
import { isWasmSupported } from './lib/audio/wasm';
import ErrorHandler from './services/ErrorHandler';
import {
  clearSideColumnWidth,
  readSideColumnWidth,
  saveSideColumnWidth
} from './services/layoutPreferences';
import { discardOldUiState, uiStore } from './store';
import { initStoreConnectors } from './store/storeConnectors';
import { createSplitter, installTooltips } from './ui';
import { openNewProject } from './components/newProject';

/**
 * What each kind of project shows: the page's class, what is hidden, and whether it has the
 * Advanced switch. The layout is one (layout.css): a Video project adds its video over the
 * library; the transport is a bar over the timeline in every project, as in a DAW.
 */
const MUSIC = {
  className: 'studio--music',
  hidden: ['.studio-preview'],
  advanced: false
};
const LAYOUTS = {
  music: MUSIC,
  // Music's layout until the Song and Montage sections come (ADR 018)
  production: { ...MUSIC, advanced: true },
  video: { className: 'studio--video', hidden: [], advanced: false }
};

class App {
  /**
   * @param {string} workspaceUuid
   * @param {import('./services/api').ProjectKind} kind - decides the layout (LAYOUTS)
   */
  async init(workspaceUuid, kind) {
    Workspace.init(workspaceUuid);
    await discardOldUiState();

    initStoreConnectors();
    PlaybackController.startLoop();
    ShortcutService.init();
    // Every data-tooltip in the page, also on elements made later
    installTooltips();

    const root = document.querySelector('.studio');
    const layout = LAYOUTS[kind];
    root.classList.add(layout.className);
    layout.hidden.forEach(selector => (root.querySelector(selector).hidden = true));

    new ToastPresenter(root);

    // The mixer runs only on a shared memory (ADR 016): without it the page says so, and the
    // engine does not play
    if (!isWasmSupported()) {
      ErrorHandler.show(LABEL.NOT_ISOLATED);
    }

    // The side column is as wide as it is dragged at its edge, also on the next visit on this
    // device (within the window it opens in); a double click gives back the layout's width.
    // The panels follow their room
    uiStore.subscribe(({ sideColumnWidth }) => {
      if (sideColumnWidth !== null) {
        root.style.setProperty('--side-column-width', `${sideColumnWidth}px`);
      }
    });
    const $workspace = root.querySelector('.studio-workspace');
    const layoutWidth = $workspace.getBoundingClientRect().width;
    const maxWidth = () => window.innerWidth * SIDE_COLUMN.MAX_SHARE;
    const kept = readSideColumnWidth();
    const width =
      kept === null
        ? layoutWidth
        : Math.round(Math.max(SIDE_COLUMN.MIN_WIDTH, Math.min(kept, maxWidth())));
    if (kept !== null) uiStore.actions.setSideColumnWidth(width);
    const sideColumn = createSplitter({
      label: LABEL.RESIZE_SIDE_COLUMN,
      value: width,
      reset: layoutWidth,
      min: SIDE_COLUMN.MIN_WIDTH,
      max: maxWidth,
      onChange: next => uiStore.actions.setSideColumnWidth(next),
      onEnd: saveSideColumnWidth,
      onReset: clearSideColumnWidth
    });
    $workspace.after(sideColumn.el);

    // Tabs first: the Navigator mounts the Inspector into the side panel's Inspector pane
    const sidePanel = new SidePanel(root.querySelector('.studio-library'));

    const library = new Library(root.querySelector('.studio-library .library'), {
      onAddToTimeline: tracks => EventService.emitLocal(EVENT.TIMELINE_ADD_TRACKS, tracks)
    });
    library.load();

    new Video(root.querySelector('.studio-preview'));
    new Player(root.querySelector('.studio-transport'));
    new Header(root.querySelector('.studio-header'), { advanced: layout.advanced });
    new StatusBarPresenter(root.querySelector('.studio-footer'), { advanced: layout.advanced });
    new Navigator(root.querySelector('.studio-timeline'), {
      inspectorPane: sidePanel.getPane('inspector')
    });
    // Under the timeline, closed until the transport opens it
    new MixerPresenter(root.querySelector('.studio-timeline'));

    try {
      const response = await Api.load();

      // With its video when it has one, else audio only (an empty project too)
      await Mediator.open(response);
    } catch (err) {
      console.error('[App] Could not open workspace:', err);
      renderWorkspaceUnavailable(workspaceUuid, err.message);
      await AppLoader.hide();
      return false;
    }

    await AppLoader.hide();

    return true;
  }
}

function renderWorkspaceUnavailable(uuid, message) {
  const $root = document.querySelector('.studio');

  if (!$root) {
    return;
  }

  const $container = document.createElement('div');
  $container.className = 'workspace-unavailable bullseye';

  const $content = document.createElement('div');
  $content.className = 'workspace-unavailable__content stack stack--gap-lg';

  const $title = document.createElement('h1');
  $title.className = 'workspace-unavailable__title';
  $title.textContent = LABEL.PROJECT_UNAVAILABLE;

  const $message = document.createElement('p');
  $message.className = 'workspace-unavailable__message';
  $message.textContent = message || LABEL.PROJECT_UNAVAILABLE_MESSAGE;

  const $link = document.createElement('a');
  $link.className = 'button button--primary';
  $link.href = NAV.home;
  $link.textContent = 'Go to Home';

  $content.append($title, $message, $link);
  $container.append($content);
  $root.replaceChildren($container);
}

document.addEventListener('DOMContentLoaded', async () => {
  await Offline.init();

  const pathParts = window.location.pathname.split('/').filter(Boolean);
  const uuid = pathParts[0] || null;

  let projects = [];
  try {
    projects = await Api.getProjects();
    if (!uuid && !projects.some(project => project.hasLocalState)) {
      // No project yet: the first one is made with its kind, which decides the layout
      await AppLoader.hide();
      openNewProject({ first: true });
      return;
    }

    if (!uuid) {
      if (projects.length > 0) {
        window.location.href = NAV.workspace(projects.find(project => project.hasLocalState).uuid);

        return;
      }
    }

    // UUID in URL but doesn't exist → show error
    if (uuid && !projects.find(p => p.uuid === uuid)) {
      AppLoader.hide();
      renderWorkspaceUnavailable(uuid);

      return;
    }
  } catch (err) {
    console.error('Error fetching projects:', err);
  }

  try {
    await new App().init(uuid, projects.find(project => project.uuid === uuid)?.kind ?? 'music');
  } catch (err) {
    console.error('[App] Could not initialize workspace:', err);
    renderWorkspaceUnavailable(uuid, LABEL.PROJECT_OPEN_FAILED);
    await AppLoader.hide();
  }
});
