/** UI Constants */

/**
 * Playhead knob width, the --cursor-size token (tokens.css). The timeline content (ruler,
 * thumbs, tracks) starts half of it from the navigator edge: time 0 is at MARGIN.
 */
export const SLIDER_THUMB_WIDTH = 18;
export const MARGIN = SLIDER_THUMB_WIDTH / 2;
export const SCRUBBER_LINE_OFFSET = 50;

export const RESIZE_BOUNDS = {
  minHeightPercent: 0.25,
  defaultHeightPercent: 0.35
};

export const CANVAS_UP_BOUND = 32767;

/** Zoom levels of the timeline in seconds per pixel; a project opens at DEFAULT */
export const TIMELINE_SCALES = {
  ALL: [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2],
  DEFAULT: 0.1
};

/** How long a toast stays; errors stay until closed */
export const TOAST_DURATION = 7000;

export const Z_INDEX = {
  dropdown: 1000,
  modal: 1050,
  toast: 1100
};

export const UPLOAD = {
  VIDEO_EXTENSIONS: '.mp4,.mov,.avi,.mkv,.webm,.m4v',
  AUDIO_EXTENSIONS: ['.mp3', '.wav', '.ogg', '.flac', '.aac', '.m4a']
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

export const WORKSPACE = {
  DEFAULT_UUID: '0'
};

export const SELECTOR = {
  STUDIO: '.studio',
  PREVIEW: '.studio-preview',
  TIMELINE: '.studio-timeline'
};

export const CSS_CLASS = {
  HAS_VIDEO: 'has-video',
  HIDE: 'hide',
  LOADING: 'loading',
  VISIBLE: 'visible',
  DRAGGING: 'dragging',
  SELECTED: 'selected',
  ACTIVE: 'active',
  // Video component classes
  VIDEO_CONTAINER: 'content-video',
  VIDEO_UPLOADER: 'video-uploader',
  VIDEO_EMPTY_STATE: 'video-empty-state',
  VIDEO_UPLOAD_PROGRESS: 'video-upload-progress',
  VIDEO_ACTIONS: 'video-actions',
  VIDEO_MISSING_OVERLAY: 'video-missing-overlay',
  VIDEO_VIEWER: 'viewer',
  VIDEO_RESIZER: 'resizer'
};
