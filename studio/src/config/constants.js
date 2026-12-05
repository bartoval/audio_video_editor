/** Tool modes of the timeline */
/** Clip tools: one at a time, each acting on the clips clicked while it is on */
export const TRACK_ACTION = {
  CUT: 'cut',
  SPLIT: 'split',
  DUPLICATE: 'duplicate',
  MUTE: 'mute',
  DELETE: 'delete'
};

/** Cut mode states */
export const CUT_STATE = {
  INACTIVE: 'inactive',
  ACTIVE: 'active',
  PENDING: 'pending',
  DRAGGING: 'dragging',
  READY: 'ready'
};

/** Notification types */
export const NOTIFY_TYPE = {
  SUCCESS: 'success',
  ERROR: 'error',
  WARNING: 'warning',
  INFO: 'info'
};

/** Timing constants */
export const TIMING = {
  SYNC_CHECK_INTERVAL: 500,
  UPLOAD_COMPLETE_DELAY: 2000
};

/** Audio processing limits */
export const AUDIO = {
  MAX_DURATION_WASM: 900
};

/** Tracks constants */
export const TRACKS = {
  TOOLTIP_THROTTLE_MS: 16,
  MIN_CUT_DURATION: 0.1,
  MIN_STRETCH_FACTOR: 0.5,
  MAX_STRETCH_FACTOR: 2.0
};

/**
 * Timeline length without a video: where the rightmost clip ends; DEFAULT_DURATION while
 * there are no clips.
 */
const AUDIO_ONLY = {
  DEFAULT_DURATION: 600,
  MIN_DURATION: 10
};

/** @param {number} clipsEnd - seconds where the rightmost clip ends, 0 without clips */
export const audioOnlyDuration = clipsEnd =>
  clipsEnd > 0 ? Math.max(AUDIO_ONLY.MIN_DURATION, clipsEnd) : AUDIO_ONLY.DEFAULT_DURATION;

/** Snapping configuration */
export const SNAP = {
  BASE_TOLERANCE: 14,
  HYSTERESIS_MULTIPLIER: 1.2,
  GRID_INTERVAL: 1.0
};

/** Event names for EventService */
export const EVENT = {
  TIMELINE_ADD_TRACKS: 'timeline:addTracks',
  /** A song's stems were made: { of: audio id, stems: [{ id, label, duration }] } */
  TIMELINE_PLACE_STEMS: 'timeline:placeStems',
  /** A clip's audio was rendered again (stretch, pitch): { clip } */
  CLIP_AUDIO_CHANGED: 'clip:audioChanged',
  LIBRARY_REMOVED: 'library:removed',
  /** Files of the open project's library were deleted outside the library: it reloads */
  LIBRARY_CHANGED: 'library:changed',
  /** A project was deleted outside the header: its list reloads */
  PROJECTS_CHANGED: 'projects:changed',
  /** The side panel section the user opened (the other closes): { section: 'library' | 'inspector' } */
  SIDE_PANEL_SECTION: 'sidePanel:section',
  /** Inspector opened or closed (its section, shortcut, a clip selected): { isOpen: boolean } */
  INSPECTOR_VISIBILITY: 'inspector:visibility',
  /** Save is about to write the project: the Inspector applies its draft first */
  MARKER_PREVIOUS: 'marker:previous',
  MARKER_NEXT: 'marker:next',
  LOOP_TOGGLE: 'loop:toggle',
  SCENE_DETECTION_READY: 'sceneDetection:ready'
};

/** Error Context Messages */
export const ERROR_CONTEXT = {
  DELETE_TRACK: 'Failed to delete track',
  UPLOAD_FILE: 'Failed to upload file',
  STEMS_SEPARATION: 'Failed to separate stems',
  SCENE_DETECTION: 'Scene detection failed'
};

/** Warning Messages */
export const WARNING = {
  AUDIO_EXCEEDS_VIDEO: 'Some audio tracks extend past the video duration'
};

/** UI Labels */
export const LABEL = {
  MASTER_BUS: 'Master',
  MIXER: 'Mixer',
  MIXER_HINT: 'Show or hide the Mixer: a strip for each bus, Master last',
  MIXER_CLOSE: 'Close the Mixer',
  MIXER_STRIPS: 'Buses',
  MIXER_ADD_BUS: 'Bus',
  MIXER_ADD_BUS_HINT: 'Add a bus: clips go to it from the To field of their Inspector',
  MIXER_EMPTY: 'Add a bus, then send clips to it from the To field of their Inspector',
  BUS_NAME: (/** @type {number} */ count) => `Bus ${count}`,
  BUS_FADER: (/** @type {string} */ name) => `${name} level`,
  BUS_MUTE: 'M',
  BUS_MUTE_HINT: (/** @type {string} */ name) => `Mute ${name}`,
  BUS_SOLO: 'S',
  BUS_SOLO_HINT: (/** @type {string} */ name) =>
    `Solo ${name}: hear only it, what goes into it and the other soloed buses`,
  BUS_MENU: (/** @type {string} */ name) => `${name}: more options`,
  BUS_RENAME: 'Rename',
  BUS_NAME_FIELD: 'Bus name',
  BUS_REMOVE: 'Remove bus',
  BUS_ICON_HINT: (/** @type {string} */ name) => `${name}: what it carries`,
  BUS_ICON_NONE: 'Bus',
  BUS_ICONS: {
    voice: 'Voice',
    drums: 'Drums',
    bass: 'Bass',
    guitar: 'Guitar',
    keys: 'Keys',
    other: 'Other',
    fx: 'Effects'
  },
  STEM: 'Stem',
  UNDO: 'Undo',
  REDO: 'Redo',
  SAVE: 'Save',
  SAVED: 'Saved',
  UNSAVED_CHANGES: 'Unsaved changes',
  PREVIEW: 'Preview',
  PREVIEW_HINT: (/** @type {string} */ keys) =>
    `Render the project for an export preview · ${keys}`,
  SERVER_UNREACHABLE: 'Server unreachable.',
  EXPORTING: 'Exporting...',
  EXPORTING_SUBTEXT: 'This may take a few minutes',
  EXPORT_FAILED: 'Export failed',
  EXPORT_PRESETS: {
    streaming: 'Streaming',
    cd: 'CD',
    broadcast: 'Broadcast',
    archive: 'Archive',
    custom: 'Custom'
  },
  DIRECT_STEM: 'Direct',
  EXPORT_NO_STEMS: 'Nothing reaches Master: there are no stems to export.',
  EXPORT_TOO_LARGE: (/** @type {string} */ filename) =>
    `"${filename}" would be over 4 GB, more than a WAV file holds: export a shorter range or fewer bits.`,
  TRY_AGAIN: 'Please try again',
  DOWNLOAD: 'Download',
  CLOSE: 'Close',
  TOAST_DETAILS: 'Details',
  TOAST_HIDE_DETAILS: 'Hide',
  DEFAULT_FILENAME: 'export.mp4',
  DELETE: 'Delete',
  DELETE_PROJECT: 'Delete project',
  PROJECT_OPTIONS: 'Project options',
  DELETE_PROJECT_PROMPT: 'Delete "{title}"?',
  DELETE_PROJECT_WARNING: 'This action cannot be undone.',
  PROJECT_UNAVAILABLE: 'Project unavailable',
  PROJECT_UNAVAILABLE_MESSAGE: 'This project is not available on this device.',
  CREATE: 'Create',
  CANCEL: 'Cancel',
  UNTITLED: 'Untitled',
  APPLY_CHANGES: 'Apply changes',
  INSPECTOR_NO_CLIP: 'Select a clip',
  NEW_PROJECT: 'New project',
  NEW_PROJECT_FIRST: 'Start your first project',
  PROJECT_NAME: 'Name',
  PROJECT_KIND: 'What are you making?',
  PROJECT_KIND_MUSIC: 'Music',
  PROJECT_KIND_MUSIC_HINT: 'Arrange, edit and mix audio on the timeline',
  PROJECT_KIND_PRODUCTION: 'Production',
  PROJECT_KIND_PRODUCTION_HINT:
    'Edit, mix and master songs and stems, with every professional tool',
  PROJECT_KIND_VIDEO: 'Video editing',
  PROJECT_KIND_VIDEO_HINT: 'Put music and sound to a video, in sync',
  NO_VIDEO: 'No video loaded',
  IMPORT_VIDEO: 'Import Video',
  CHANGE_VIDEO: 'Change Video',
  DELETE_VIDEO: 'Delete Video',
  RESIZE_SIDE_COLUMN: 'Resize the library and Inspector column',
  VIDEO_OPTIONS: 'Video options',
  CONFIRM: 'Confirm',
  VIDEO_MISSING: 'The video file is no longer on this device. Import it again.',
  PROJECT_MISSING: 'This project is not on this device.',
  NOT_ISOLATED:
    'Audio cannot play: this page is not cross-origin isolated. Serve it with the COOP and COEP headers.',
  PROJECT_OPEN_FAILED: 'This project could not be opened.',
  AUDIO_MISSING: 'This audio file is no longer on this device.',
  AIFF_UNSUPPORTED: (/** @type {string} */ encoding) =>
    `This AIFF file is encoded as ${encoding}, which the app cannot read. Export it as PCM or float.`,
  LIBRARY_PLAY: 'Preview audio file',
  LIBRARY_INFO: 'Track info',
  LIBRARY_ADD_TO_TIMELINE: 'Add to timeline',
  LIBRARY_DELETE: 'Delete',
  LIBRARY_DELETE_SELECTED: 'Delete selected',
  LIBRARY_ADD: 'Add',
  LIBRARY_STEMS: 'Stems',
  LIBRARY_STEMS_COUNT: (/** @type {number} */ count) => `${count} stems`,
  COUNTED: (/** @type {string} */ label, /** @type {number} */ count) => `${label} (${count})`,
  LIBRARY_SELECTED: (/** @type {number} */ count, /** @type {number} */ total) =>
    `${count} of ${total} selected`,
  DOWNLOAD_WAV: 'Download WAV',
  SEPARATE_STEMS: 'Separate stems',
  CANCEL_STEMS: 'Cancel separation',
  STEMS_RUNNING: 'Separating stems',
  STEM_NAMES: { drums: 'Drums', bass: 'Bass', other: 'Other', vocals: 'Vocals' },
  STEMS_ADDED: 'Stems on the timeline',
  STEMS_WHAT: (/** @type {string} */ name) => `"${name}" into vocals, drums, bass and other.`,
  STEMS_REPLACE: (/** @type {number} */ count) =>
    `On the timeline the stems take the place of its ${count === 1 ? 'clip' : `${count} clips`}. Undo brings the song back.`,
  STEMS_NOT_ON_TIMELINE: 'The song is not on the timeline: the stems go on rows of their own.',
  STEMS_ON_CPU:
    'No WebGPU here: it runs on the CPU, slower (about as long as the song) and a little less clean.',
  STEMS_DOWNLOAD_FIRST: (/** @type {number} */ megabytes) =>
    `First it downloads its model (${megabytes} MB), once; then it works offline.`,
  STEMS_DOWNLOADING: 'Downloading model',
  STEMS_DOWNLOADED: (/** @type {number} */ received, /** @type {number} */ total) =>
    `${received} / ${total} MB`,
  STEMS_SEPARATE: 'Separate',
  MORE_OPTIONS: 'More options',
  SCENE_DETECTION: 'Detect Scenes',
  SCENE_DETECTION_READY: 'Scene Detection Ready',
  SCENE_DETECTION_RUNNING: 'Detecting scenes',
  SCENE_DETECTION_CANCEL: 'Cancel scene detection',
  GPU_ON: 'GPU on',
  GPU_SOFTWARE: 'GPU in software',
  GPU_DISABLED: 'GPU off',
  GPU_UNSUPPORTED: 'No GPU support',
  GPU_WEBGPU_ON: 'WebGPU is on',
  GPU_WEBGPU_SOFTWARE: 'WebGPU runs on the CPU only (no GPU adapter)',
  GPU_WEBGPU_DISABLED:
    'WebGPU is turned off in this browser, or the GPU is blocklisted (see chrome://gpu)',
  GPU_WEBGPU_UNSUPPORTED: 'This browser has no WebGPU',
  GPU_STEMS: 'Stems run on the CPU: slower.',
  STORAGE_USED: 'used',
  STORAGE_USED_OF: 'used of',
  STORAGE_FREE: 'free',
  STORAGE_PERSISTED: 'The browser keeps this data until you delete it.',
  STORAGE_NOT_PERSISTED: 'The browser may clear this data when the disk runs low.',
  STORAGE_HOW_TO_FREE: 'Delete audio or projects you no longer need to free space.',
  STORAGE_DETAILS: 'Storage on this device',
  STORAGE_MEASURING: 'Measuring…',
  STORAGE_AUDIO: 'Library audio',
  STORAGE_AUDIO_HINT: 'Delete files in the library',
  STORAGE_VIDEO: 'Videos',
  STORAGE_VIDEO_HINT: 'Delete from the video menu',
  STORAGE_RENDERS: 'Renders',
  STORAGE_RENDERS_HINT: 'Stretched and pitched audio, made again when needed',
  STORAGE_WAVEFORMS: 'Waveforms',
  STORAGE_WAVEFORMS_HINT: 'Drawn again when the audio loads',
  STORAGE_THUMBNAILS: 'Video thumbnails',
  STORAGE_THUMBNAILS_HINT: 'Decoded again when the video opens',
  STORAGE_EXPORT: 'Export',
  STORAGE_EXPORT_HINT: 'Removed when its preview closes',
  STORAGE_CLEANUP: 'Clean up…',
  STORAGE_CLEANUP_TITLE: 'Clean up storage',
  STORAGE_CLEANUP_CACHES:
    'Renders, waveforms and video thumbnails of every project. They are made again when needed.',
  STORAGE_CLEANUP_AUDIO: 'Also delete the audio files no clip uses',
  STORAGE_CLEANUP_AUDIO_HINT: 'These files cannot be brought back.',
  STORAGE_CLEANUP_CONFIRM: 'Clean up',
  STORAGE_FREED: 'Freed',
  STORAGE_MANAGE: 'Manage storage…',
  STORAGE_OPEN: 'Open',
  STORAGE_CACHES: 'Renders and caches',
  STORAGE_CACHES_HINT: 'Made again when needed',
  STORAGE_CLEAR_CACHES: 'Clear caches',
  STORAGE_DELETE_PROJECT: 'Delete project',
  STORAGE_DELETE_OPEN_HINT: 'Open another project to delete this one',
  STORAGE_USED_BY: 'Used by',
  STORAGE_CLIP: 'clip',
  STORAGE_CLIPS: 'clips',
  STORAGE_UNUSED: 'Not used by any clip',
  STORAGE_VIDEO_FILE: 'Project video',
  STORAGE_IN_USE_HINT: 'delete it from the library, with its clips',
  STORAGE_IN_USE_CLOSED_HINT: 'open the project to delete it with its clips',
  STORAGE_DELETE_FILE: 'Delete file',
  STORAGE_DELETE_FILE_PROMPT: 'Delete "{name}"? It cannot be brought back.',
  STORAGE_NOTHING: 'No project keeps files on this device.',
  GPU_DETAILS: 'GPU',
  ADVANCED: 'Advanced',
  ADVANCED_HINT: 'More controls where they belong; nothing moves',
  AUDIO_OUTPUT: '{rate} kHz · {latency} ms',
  AUDIO_OUTPUT_HINT: 'Sample rate and output latency',
  PLAYBACK_BEHIND: "Can't keep up",
  PLAYBACK_BEHIND_HINT:
    'Playback is falling behind: close other tabs and apps, or play fewer clips at once.',
  LIBRARY_DRAG: 'Drag to timeline',
  LIBRARY_SELECT_ALL: 'Select All',
  LIBRARY_DESELECT_ALL: 'Deselect All',
  LIBRARY_IMPORT_FILES: 'Import Files',
  LIBRARY_IMPORT_FOLDER: 'Import Folder',
  LIBRARY_SEARCH: 'Search...',
  LIBRARY_DROP_TITLE: 'Drop audio files here',
  LIBRARY_DROP_HINT: 'or click to browse',
  LIBRARY_TRACK: 'track',
  LIBRARY_TRACKS: 'tracks',
  TRACK_INFO: 'Track Info',
  TRACK_NAME: 'Name',
  TRACK_FORMAT: 'Format',
  TRACK_CODEC: 'Codec',
  TRACK_BIT_DEPTH: 'Bit depth',
  TRACK_CHANNELS: 'Channels',
  TRACK_SAMPLE_RATE: 'Sample rate',
  TRACK_BITRATE: 'Bitrate',
  TRACK_DURATION: 'Duration',
  TRACK_SIZE: 'Size',
  // Clip EQ (ADR 014)
  EQ_TITLE: 'EQ',
  EQ_ON: 'EQ on',
  EQ_ON_HINT: 'Turn the EQ on or off. Off bypasses it and keeps its bands.',
  EQ_SUMMARY_OFF: 'Off',
  EQ_SUMMARY_FLAT: 'Flat',
  EQ_SUMMARY_BANDS: (/** @type {number} */ count) => `${count} band${count === 1 ? '' : 's'}`,
  EQ_RESET: 'Reset',
  EQ_TYPES: {
    highpass: 'Low cut',
    lowshelf: 'Low shelf',
    peaking: 'Bell',
    notch: 'Notch',
    highshelf: 'High shelf',
    lowpass: 'High cut'
  },
  EQ_TYPE: 'Type',
  EQ_FREQUENCY: 'Frequency',
  EQ_GAIN: 'Gain',
  EQ_Q: 'Q',
  EQ_SLOPE: 'Slope',
  EQ_SLOPE_UNIT: 'dB/oct',
  EQ_BAND_ON: 'Band on',
  EQ_LISTEN: 'Listen',
  EQ_LISTEN_HINT: 'Hold to hear only this band (or Alt-click a point)',
  EQ_REMOVE_BAND: 'Remove band',
  EQ_ADD_BAND_HINT: 'Double-click the curve to add a band',
  // Clip dynamics (ADR 017, ADR 024)
  DYNAMICS_TITLES: { gate: 'Gate', compressor: 'Compressor', deesser: 'De-esser' },
  DYNAMICS_ON: (/** @type {string} */ title) => `${title} on`,
  DYNAMICS_ON_HINT: (/** @type {string} */ title) =>
    `Turn the ${title.toLowerCase()} on or off. Off bypasses it and keeps its settings.`,
  DYNAMICS_SUMMARY_OFF: 'Off',
  DYNAMICS_FIELDS: {
    threshold: 'Threshold',
    depth: 'Depth',
    attack: 'Attack',
    hold: 'Hold',
    release: 'Release',
    ratio: 'Ratio',
    knee: 'Knee',
    makeup: 'Makeup',
    frequency: 'Frequency',
    amount: 'Amount'
  },
  DYNAMICS_PLACE: 'Compressor position',
  DYNAMICS_PLACES: { afterEq: 'After EQ', beforeEq: 'Before EQ' },
  DYNAMICS_PLACE_HINTS: {
    afterEq: 'Compress the EQ-adjusted signal',
    beforeEq: 'Compress the signal before the EQ'
  },
  DYNAMICS_REDUCTION: 'Reduction',
  DYNAMICS_ADVANCED: 'Advanced',
  DYNAMICS_RESET: 'Remove',
  DYNAMICS_RESET_HINT: (/** @type {string} */ title) =>
    `Remove the ${title.toLowerCase()} and its settings from this clip when you apply changes`,
  LEVEL: 'Level',
  LEVEL_UNIT: 'LUFS',
  LEVEL_HINT: 'Loudness now, momentary: the clip (top) and the master (bottom)',
  LEVEL_CLIP: 'Clip level',
  LEVEL_MASTER: 'Master level',
  // Clip and timeline tools: what each one does, then its shortcut
  CLIP_TOOLS: 'Clip tools',
  TIMELINE_SCRUBBER: 'Timeline scrubber',
  TIMELINE_VIEWPORT: 'Timeline viewport',
  TIMELINE_SCROLL_HINT: (/** @type {string} */ keys) => `Scroll timeline left or right · ${keys}`,
  TIMELINE_VIEWPORT_RANGE: (
    /** @type {string} */ start,
    /** @type {string} */ end,
    /** @type {string} */ total
  ) => `${start}–${end} of ${total}`,
  RESIZE_LEFT: 'Resize left',
  RESIZE_RIGHT: 'Resize right',
  TIMELINE_EMPTY: 'Select or drag audio tracks from the library',
  ASPECT_RATIO: 'Aspect ratio',
  CURRENT_TIME: 'Current time',
  TOTAL_DURATION: 'Total duration',
  PROJECT: 'Project',
  LIBRARY_FILES: 'Files',
  LIBRARY_FOLDER: 'Folder',
  SORT_BY: 'Sort by',
  SORT_NAME: 'Name',
  SORT_DURATION: 'Duration',
  SORT_DATE: 'Date',
  SORT_DIRECTION: 'Toggle sort direction',
  SORT_ASCENDING: 'Ascending',
  SORT_DESCENDING: 'Descending',
  IMPORTING: (/** @type {number} */ current, /** @type {number} */ total) =>
    `Importing ${current}/${total}`,
  IMPORT_COMPLETE: (/** @type {number} */ done, /** @type {number} */ total) =>
    `Complete: ${done}/${total}`,
  UPLOAD_QUEUED: 'Queued',
  UPLOAD_READING: 'Reading…',
  UPLOAD_DECODING: 'Decoding…',
  UPLOAD_SAVING: 'Saving locally…',
  GO_TO_TRACK: 'Go to track',
  SEEK: 'Seek',
  DOWNLOAD_ORIGINAL: 'Download original',
  DELETE_TRACK: 'Delete track',
  DELETE_TRACK_PROMPT: (/** @type {string} */ name) => `Are you sure you want to delete "${name}"?`,
  DELETE_TRACKS: 'Delete tracks',
  DELETE_TRACKS_PROMPT: (/** @type {number} */ count) =>
    `Are you sure you want to delete ${count} selected track${count > 1 ? 's' : ''}?`,
  INSPECTOR_CLIP: 'Clip',
  INSPECTOR_EFFECTS: 'Effects',
  INSPECTOR_SIGNAL_ORDER: 'in signal order',
  INSPECTOR_SIGNAL_PATH: 'Clip signal path',
  INSPECTOR_COMP_SHORT: 'Comp',
  INSPECTOR_BYPASSED: 'Bypassed',
  INSPECTOR_OUTPUT: 'Output',
  INSPECTOR_TO: 'To',
  INSPECTOR_TO_HINT: 'Where the clip goes: a bus of the Mixer, or Master',
  INSPECTOR_NO_FADES: 'None',
  INSPECTOR_HEAR: 'Hear',
  INSPECTOR_BEFORE: 'Before',
  INSPECTOR_AFTER: 'After',
  INSPECTOR_HEARING_CLIP: 'Edit a setting to compare it with the current clip.',
  INSPECTOR_HEARING_BEFORE: 'Before · Hearing the last applied settings.',
  INSPECTOR_HEARING_AFTER: 'After · Hearing your unapplied changes.',
  INSPECTOR_BEFORE_HINT:
    'The clip with its last applied settings. Switch while it plays to compare',
  INSPECTOR_AFTER_HINT: 'The clip with your changes, not applied yet',
  /** Match loudness (ADR 017 §3), under its switch: which version is turned down, "Before −3.3 dB" */
  INSPECTOR_MATCH: (/** @type {'before' | 'after'} */ version, /** @type {string} */ db) =>
    `${version === 'before' ? 'Before' : 'After'} ${db}`,
  INSPECTOR_MATCH_SAME: 'Already equal',
  INSPECTOR_MATCH_PENDING: 'Measuring…',
  INSPECTOR_MATCH_SILENT: 'Too quiet',
  INSPECTOR_MATCH_FAILED: 'Not measured',
  INSPECTOR_MATCH_LOUDNESS: 'Match loudness',
  INSPECTOR_MATCH_HINT:
    'Temporarily turns down the louder version so you can compare at equal loudness: “After −2 dB” is only for listening, the clip keeps its volume',
  INSPECTOR_CHANGES: (/** @type {number} */ count) =>
    count === 0
      ? 'No changes'
      : `${count} change${count === 1 ? '' : 's'}. Apply before switching clips.`,
  CHANGED: 'Changed',
  PLAY_PREVIEW: 'Play this clip on its own',
  PREVIEW_POSITION: 'Preview position',
  PITCH: 'Pitch',
  SPEED: 'Speed',
  VOLUME: 'Volume',
  PAN: 'Pan',
  PAN_CENTER: 'C',
  PAN_LEFT: (/** @type {number} */ amount) => `L${amount}`,
  PAN_RIGHT: (/** @type {number} */ amount) => `R${amount}`,
  FADES: 'Fades',
  FADE_IN: 'Fade in',
  FADE_OUT: 'Fade out',
  FADE_CURVE: (/** @type {string} */ fade) => `${fade} curve`,
  FADE_CURVES: { log: 'Smooth', linear: 'Linear', s: 'S-curve' },
  TIMELINE_TOOLS: 'Timeline tools',
  TIMELINE_OPTIONS: 'Timeline options',
  SNAP: 'Snap',
  SUPERZOOM: 'SuperZoom',
  ZOOM: 'Zoom',
  ZOOM_IN: 'Zoom in',
  ZOOM_IN_HINT: (/** @type {string} */ keys) => `Zoom in on the timeline · ${keys}`,
  ZOOM_OUT: 'Zoom out',
  ZOOM_OUT_HINT: (/** @type {string} */ keys) => `Zoom out of the timeline · ${keys}`,
  ZOOM_FIT: 'Fit',
  ZOOM_FIT_HINT: (/** @type {string} */ keys) => `Fit the timeline to the window · ${keys}`,
  PLAYBACK_CONTROLS: 'Playback controls',
  REWIND: 'Rewind to start',
  SKIP_BACK: (/** @type {number} */ seconds) => `Skip back ${seconds} s`,
  PLAY: 'Play',
  PAUSE: 'Pause',
  PLAY_TIMELINE: 'Play timeline · Space',
  PAUSE_TIMELINE: 'Pause timeline · Space',
  STOP: 'Stop',
  SKIP_FORWARD: (/** @type {number} */ seconds) => `Skip forward ${seconds} s`,
  GO_TO_END: 'Go to end',
  MARKER_NAVIGATION: 'Marker navigation',
  MARKER_NAME: (/** @type {number} */ number) => `Marker ${number}`,
  PREVIOUS_MARKER: 'Previous marker',
  PREVIOUS_MARKER_HINT: 'Previous marker ([)',
  NEXT_MARKER: 'Next marker',
  NEXT_MARKER_HINT: 'Next marker (])',
  LOOP_MARKERS: 'Loop between markers',
  LOOP_MARKERS_HINT: 'Loop between the first two markers · L',
  LOOP_MARKERS_NEEDS_TWO: 'Add two markers to set a loop',
  CLIP_MUTED: (/** @type {string} */ name) => `${name} (muted)`,
  SECTION_LIBRARY: 'Library',
  SECTION_INSPECTOR: 'Inspector',
  TOOL_CUT: 'Cut',
  TOOL_SPLIT: 'Split',
  TOOL_DUPLICATE: 'Duplicate',
  TOOL_MUTE: 'Mute',
  TOOL_DELETE: 'Delete',
  TOOLBAR_CUT: 'Cut tool (C): drag across a clip, then click the highlighted range to remove it',
  TOOLBAR_SPLIT:
    'Split tool (B): click a clip to divide it where you click · Shift+B divides the selected clip at the playhead',
  TOOLBAR_DUPLICATE:
    'Duplicate tool: click clips to duplicate them · D duplicates the selected clip',
  TOOLBAR_DELETE:
    'Delete tool: click clips to remove them · Del removes the selected marker, else the selected clip',
  TOOLBAR_MUTE:
    'Mute tool: click clips to silence them or bring them back · U for the selected clip',
  TOOL_HINT_NONE: 'Pick a tool, then click the clips',
  TOOL_HINT_CUT:
    'Drag across a clip, then click the highlighted range to remove it · double-click to split · Esc to stop',
  TOOL_HINT_SPLIT:
    'Click a clip where to divide it · Shift+B: the selected clip at the playhead · Esc to stop',
  TOOL_HINT_DUPLICATE: 'Click a clip to copy it · Esc to stop',
  TOOL_HINT_MUTE: 'Click a clip to silence it or bring it back · Esc to stop',
  TOOL_HINT_DELETE: 'Click a clip to remove it · Esc to stop',
  TOOLBAR_SNAP: 'Snap (S): clips stick to the playhead, markers and other clips',
  TOOLBAR_SUPERZOOM: 'SuperZoom (Z): a magnified waveform around the pointer',
  MARKERS_LANE: 'Click to add a marker here. Press M to add one at the playhead.',
  MARKERS_HINT: 'Markers · click to add, double-click to remove',
  MARKERS_CLEAR: 'Clear',
  MARKERS_CLEAR_TITLE: 'Remove all markers',
  MARKERS_CLEAR_MESSAGE: count => `Remove all ${count} marker${count === 1 ? '' : 's'}?`,
  REMOVE: 'Remove'
};
