// @ts-check

/**
 * The project (ADR 008): one store, changed only by commands, the same for the UI and
 * for an agent.
 *
 *   import { project } from './project';
 *   project.execute({ type: 'clip.setStretch', clipId, stretch: 1.5 });
 *   project.undo();
 */
import { createProject } from './model';
import { createProjectStore } from './store';

export { createProject, createClip, fitStretch, LIMITS } from './model';
export { createProjectStore } from './store';
export { describeCommands } from './commands';
export { migrateProject } from './migrate';
export * as selectors from './selectors';

/** The open project */
export const project = createProjectStore(createProject());
