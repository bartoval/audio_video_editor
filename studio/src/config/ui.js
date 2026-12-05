/** UI Constants */

/**
 * Playhead knob width, the --cursor-size token (tokens.css). The timeline content (ruler,
 * thumbs, tracks) starts half of it from the navigator edge: time 0 is at MARGIN.
 */
export const SLIDER_THUMB_WIDTH = 18;
export const MARGIN = SLIDER_THUMB_WIDTH / 2;
export const SCRUBBER_LINE_OFFSET = 50;

export const CANVAS_UP_BOUND = 32767;

/** The side column, dragged at its edge: at least this wide, at most this share of the window */
export const SIDE_COLUMN = {
  MIN_WIDTH: 300,
  MAX_SHARE: 0.5
};

/** Zoom levels of the timeline in seconds per pixel; a project opens at DEFAULT */
export const TIMELINE_SCALES = {
  ALL: [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2],
  DEFAULT: 0.1
};

/** How long a toast stays; errors stay until closed */
export const TOAST_DURATION = 7000;

export const Z_INDEX = {
  toast: 1100
};

export const UPLOAD = {
  VIDEO_EXTENSIONS: '.mp4,.mov,.avi,.mkv,.webm,.m4v',
  // What the import reads (ADR 016): AIFF and AIFF-C by our reader, Opus through WebCodecs
  AUDIO_EXTENSIONS: [
    '.mp3',
    '.wav',
    '.ogg',
    '.opus',
    '.flac',
    '.aac',
    '.m4a',
    '.aif',
    '.aiff',
    '.aifc'
  ]
};

/** SuperZoom: the magnified waveform around the pointer */
export const SUPERZOOM = {
  windowSize: 0.5, // seconds to show in popup
  popupWidth: 280, // pixels
  popupHeight: 140, // pixels
  offsetX: 20, // popup offset from cursor
  offsetY: -190
};

export const PLAYBACK = {
  SKIP_SECONDS: 5, // Forward/backward skip amount
  SYNC_THRESHOLD_MS: 50 // Audio-video sync tolerance
};

/** Ids of elements one component makes and another points at (aria-controls, aria-labelledby) */
export const ELEMENT_ID = {
  MIXER: 'mixer',
  MIXER_TITLE: 'mixer-title'
};

export const SELECTOR = {
  STUDIO: '.studio'
};

export const CSS_CLASS = {
  HAS_VIDEO: 'has-video',
  HIDE: 'hide',
  LOADING: 'loading',
  VISIBLE: 'visible',
  DRAGGING: 'dragging',
  IS_DRAGGING: 'is-dragging',
  SELECTED: 'selected',
  // Video component classes
  VIDEO_CONTAINER: 'content-video',
  VIDEO_UPLOADER: 'video-uploader',
  VIDEO_EMPTY_STATE: 'video-empty-state',
  VIDEO_UPLOAD_PROGRESS: 'video-upload-progress',
  VIDEO_ACTIONS: 'video-actions',
  VIDEO_MISSING_OVERLAY: 'video-missing-overlay',
  VIDEO_VIEWER: 'viewer'
};
