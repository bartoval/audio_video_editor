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
import * as Workspace from './services/workspace';
import * as Api from './services/api';
import * as Offline from './services/local';
import * as EventService from './services/EventService';
import * as ShortcutService from './services/ShortcutService';
import LayoutManager from './services/LayoutManager';
import PlaybackController from './services/PlaybackController';
import { EVENT, LABEL } from './config/constants';
import { NAV } from './config/routes';
import { isWasmSupported } from './lib/audio/wasm';
import { isNative } from './services/audioEngine';
import ErrorHandler from './services/ErrorHandler';
import { discardOldUiState } from './store';
import { initStoreConnectors } from './store/storeConnectors';
import { installTooltips } from './ui';
import { openNewProject } from './components/newProject';

/**
 * What each kind of project shows: the page's class, where the player goes and as what, what
 * is hidden, and whether it has the Advanced switch. The transport sits with what it drives:
 * under the video, or over the timeline as a bar (music, no video), as in a DAW.
 */
const MUSIC = {
  className: 'studio--music',
  playerSlot: '.studio-timeline',
  playerBar: true,
  hidden: ['.studio-preview'],
  advanced: false
};
const LAYOUTS = {
  music: MUSIC,
  // Music's layout until the Song and Montage sections come (ADR 018)
  production: { ...MUSIC, advanced: true },
  video: {
    className: 'studio--video',
    playerSlot: '.studio-preview',
    playerBar: false,
    hidden: [],
    advanced: false
  }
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
    LayoutManager.init();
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
    if (!isNative && !isWasmSupported()) {
      ErrorHandler.show(LABEL.NOT_ISOLATED);
    }

    // Tabs first: the Navigator mounts the Inspector into the side panel's Inspector pane
    const sidePanel = new SidePanel(root.querySelector('.studio-library'));

    const library = new Library(root.querySelector('.studio-library .library'), {
      onAddToTimeline: tracks => EventService.emitLocal(EVENT.TIMELINE_ADD_TRACKS, tracks)
    });
    library.load();

    new Video(root.querySelector('.studio-preview'));
    new Player(root.querySelector(layout.playerSlot), { bar: layout.playerBar });
    new Header(root.querySelector('.studio-header'), { advanced: layout.advanced });
    new StatusBarPresenter(root.querySelector('.studio-footer'), { advanced: layout.advanced });
    new Navigator(root.querySelector('.studio-timeline'), {
      inspectorPane: sidePanel.getPane('inspector')
    });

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

export default App;
