// @ts-check

/**
 * The project store (ADR 008): holds the project, changes it only through commands,
 * and keeps the undo history.
 * @typedef {import('./model').Project} Project
 * @typedef {import('./commands/helpers').Command} Command
 * @typedef {import('./commands/helpers').CommandDef} CommandDef
 * @typedef {{ ok: boolean, error?: string }} CommandResult - error: why it did not run
 * @typedef {{ type: 'execute' | 'undo' | 'redo' | 'load', label?: string }} Change
 * @typedef {{ id: number, label: string, commands: Command[], inverses: Command[][] }} Step
 */
import { COMMANDS } from './commands';

const HISTORY_LIMIT = 200;

/**
 * @param {Project} initial
 * @param {{ commands?: Record<string, CommandDef>, historyLimit?: number }} [options]
 */
export function createProjectStore(
  initial,
  { commands = COMMANDS, historyLimit = HISTORY_LIMIT } = {}
) {
  let project = initial;
  /** @type {Set<(project: Project, change: Change) => void>} */
  const subscribers = new Set();
  /** @type {Step[]} */
  let undoStack = [];
  /** @type {Step[]} */
  let redoStack = [];
  let nextStepId = 1;
  /** Id of the last step when the project was saved (0: as loaded) */
  let savedStepId = 0;
  /** Id of the newest step the history dropped (0: none): the project still holds its change */
  let baseStepId = 0;
  /** @type {(Step & { error?: string }) | null} the transaction being built */
  let open = null;

  /** The project's revision: its last step, or with none left the one the history dropped */
  const lastStepId = () => undoStack.at(-1)?.id ?? baseStepId;

  /** @param {Change} change */
  const notify = change => {
    subscribers.forEach(callback => {
      try {
        callback(project, change);
      } catch (error) {
        console.error('[project] Subscriber error:', error);
      }
    });
  };

  /**
   * Validate and apply one command, without history
   * @param {Command} command
   * @returns {{ ok: true, command: Command, inverse: Command[] } | { ok: false, error: string }}
   */
  const run = command => {
    const def = commands[command?.type];

    if (!def) {
      return { ok: false, error: `Unknown command "${command?.type}"` };
    }

    const prepared = def.prepare ? def.prepare(project, command) : command;
    const error = def.validate(project, prepared);

    if (error) {
      return { ok: false, error: `${command.type}: ${error}` };
    }

    const result = def.apply(project, prepared);
    project = result.project;

    return { ok: true, command: prepared, inverse: result.inverse };
  };

  /**
   * @param {Command[]} list
   * @returns {CommandResult}
   */
  const runAll = list => {
    for (const command of list) {
      const result = run(command);

      if ('error' in result) {
        return { ok: false, error: result.error };
      }
    }

    return { ok: true };
  };

  /** @param {Step} step */
  const record = step => {
    undoStack.push(step);

    if (undoStack.length > historyLimit) {
      baseStepId = undoStack.shift().id;
    }

    redoStack = [];
  };

  return {
    /** @returns {Project} */
    getProject: () => project,

    /**
     * @param {(project: Project, change: Change) => void} callback
     * @returns {() => void} unsubscribe
     */
    subscribe(callback) {
      subscribers.add(callback);

      return () => subscribers.delete(callback);
    },

    /**
     * Change the project. Bad input is not thrown: the result says why it did not run.
     * @param {Command} command
     * @param {{ record?: boolean }} [options] - record: false for facts that cannot be
     *   undone (a video file loaded or deleted): the change is kept out of the history
     * @returns {CommandResult}
     */
    execute(command, { record: inHistory = true } = {}) {
      if (open?.error) {
        return { ok: false, error: open.error };
      }

      const result = run(command);

      if ('error' in result) {
        if (open) {
          open.error = result.error;
        }

        return result;
      }

      if (open) {
        open.commands.push(result.command);
        open.inverses.push(result.inverse);

        return { ok: true };
      }

      if (!inHistory) {
        notify({ type: 'execute', label: command.type });

        return { ok: true };
      }

      record({
        id: nextStepId++,
        label: command.type,
        commands: [result.command],
        inverses: [result.inverse]
      });
      notify({ type: 'execute', label: command.type });

      return { ok: true };
    },

    /**
     * Several commands as one undo step. If any of them fails, or `fn` throws, none
     * of them stays.
     * @param {string} label
     * @param {() => void} fn - calls execute()
     * @returns {CommandResult}
     */
    transaction(label, fn) {
      // Inside another transaction: part of that one
      if (open) {
        fn();

        return open.error ? { ok: false, error: open.error } : { ok: true };
      }

      const before = project;
      open = { id: 0, label, commands: [], inverses: [] };
      let error = null;

      try {
        fn();
      } catch (thrown) {
        error = thrown instanceof Error ? thrown.message : String(thrown);
      }

      const step = open;
      open = null;
      error = error ?? step.error ?? null;

      if (error) {
        // Nothing was changed in place: going back is taking the old project
        project = before;

        return { ok: false, error };
      }

      if (step.commands.length > 0) {
        record({ ...step, id: nextStepId++ });
        notify({ type: 'execute', label });
      }

      return { ok: true };
    },

    /** @returns {CommandResult} */
    undo() {
      const step = undoStack.at(-1);

      if (!step || open) {
        return { ok: false, error: open ? 'A transaction is open' : 'Nothing to undo' };
      }

      const before = project;
      const result = runAll([...step.inverses].reverse().flat());

      if (!result.ok) {
        project = before;

        return result;
      }

      redoStack.push(/** @type {Step} */ (undoStack.pop()));
      notify({ type: 'undo', label: step.label });

      return { ok: true };
    },

    /** @returns {CommandResult} */
    redo() {
      const step = redoStack.at(-1);

      if (!step || open) {
        return { ok: false, error: open ? 'A transaction is open' : 'Nothing to redo' };
      }

      const before = project;
      const result = runAll(step.commands);

      if (!result.ok) {
        project = before;

        return result;
      }

      undoStack.push(/** @type {Step} */ (redoStack.pop()));
      notify({ type: 'redo', label: step.label });

      return { ok: true };
    },

    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,

    /**
     * Open another project: history starts over, and it counts as saved
     * @param {Project} next
     */
    load(next) {
      project = next;
      undoStack = [];
      redoStack = [];
      savedStepId = 0;
      baseStepId = 0;
      notify({ type: 'load' });
    },

    /** The project's revision now: what to give markSaved() for the document read now */
    revision: () => lastStepId(),

    /**
     * A document was saved: the project at `revision` (read with it), by default as it is now.
     * Changes made while it was written stay unsaved
     * @param {number} [revision]
     */
    markSaved(revision = lastStepId()) {
      savedStepId = revision;
    },

    /** Whether there are changes since the last load or save (undoing back to it counts) */
    isDirty: () => lastStepId() !== savedStepId
  };
}
