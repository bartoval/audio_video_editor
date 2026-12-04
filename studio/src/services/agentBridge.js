// @ts-check

/**
 * Agent bridge (ADR 009): while the user allows it, an agent reaches the project open in
 * this tab through the server (MCP). Its calls arrive over SSE; each runs on the project
 * store with the same commands as the UI, so the user can undo it, and its result goes
 * back to the server. Nothing is saved: saving stays the user's action.
 */
import { AGENT_ROUTES } from '../config/routes';
import { describeCommands, project, selectors } from '../project';
import { list, object, oneOf } from '../project/commands/schema';
import IndexedDB from './local/IndexedDB';
import * as LocalMedia from './local/LocalMedia';
import { getUuid } from './workspace';

/** @typedef {'off' | 'connecting' | 'connected'} AgentStatus */

/** MCP tool names: letters, digits, _ and - ("clip.split" → "clip_split") */
const toolName = type => type.replace('.', '_');

const json = body => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

/** The tools this tab offers: reading the project and its library, and every command */
export function agentTools() {
  const commands = describeCommands();

  return [
    {
      name: 'get_project',
      description:
        'The project open in Studio: rows (top to bottom), clips with their length on the timeline, markers, and the length of the timeline. Times are in seconds.',
      inputSchema: object({})
    },
    {
      name: 'list_library',
      description:
        'The audio files of the project library: id (the audioId of clip_add), name and duration in seconds.',
      inputSchema: object({})
    },
    ...commands.map(({ type, description, schema }) => ({
      name: toolName(type),
      description: `${description}. One step the user can undo.`,
      inputSchema: schema
    })),
    {
      name: 'run_commands',
      description:
        'Run several commands as one step the user can undo at once; if one fails, none stays. Each command is { type, ...the arguments of its tool }, type with a dot (clip.split).',
      inputSchema: object({
        commands: list('the commands, in order', {
          type: 'object',
          properties: {
            type: oneOf(
              'the command',
              commands.map(command => command.type)
            )
          },
          required: ['type']
        })
      })
    },
    {
      name: 'undo',
      description: 'Undo the last change to the project, the user’s or an agent’s',
      inputSchema: object({})
    },
    {
      name: 'redo',
      description: 'Redo the last change undone',
      inputSchema: object({})
    }
  ];
}

/** The project with what is computed from it: clip lengths and timeline length */
const describeProject = () => {
  const current = project.getProject();

  return {
    ...current,
    clips: Object.fromEntries(
      Object.entries(current.clips).map(([id, clip]) => [
        id,
        { ...clip, duration: selectors.clipDuration(clip) }
      ])
    ),
    duration: selectors.projectDuration(current)
  };
};

const listLibrary = async () =>
  Object.entries(await LocalMedia.library()).map(([id, metadata]) => ({
    id,
    name: metadata?.name ?? metadata?.filename ?? id,
    duration: (metadata?.duration ?? 0) / 1000
  }));

/**
 * Run a tool an agent called
 * @param {string} name
 * @param {Record<string, any>} [args]
 * @returns {Promise<unknown>} its result, sent back to the agent
 */
export async function runTool(name, args = {}) {
  switch (name) {
    case 'get_project':
      return describeProject();
    case 'list_library':
      return listLibrary();
    case 'undo':
      return project.undo();
    case 'redo':
      return project.redo();
    case 'run_commands':
      return project.transaction('Agent: several changes', () => {
        for (const command of args.commands ?? []) {
          project.execute(command);
        }
      });
  }

  const command = describeCommands().find(({ type }) => toolName(type) === name);

  if (!command) {
    return { ok: false, error: `Unknown tool "${name}"` };
  }

  return project.transaction(`Agent: ${command.type}`, () => {
    project.execute({ ...args, type: command.type });
  });
}

/** @type {EventSource | null} */
let source = null;
let sessionId = '';
/** @type {AgentStatus} */
let status = 'off';
/** @type {Set<(status: AgentStatus) => void>} */
const listeners = new Set();

/** @param {AgentStatus} next */
const setStatus = next => {
  status = next;
  listeners.forEach(listener => listener(status));
};

/** Tell the server which project this tab has open, and the tools it offers */
async function announce() {
  const uuid = getUuid();
  const title = (await IndexedDB.getWorkspace(uuid))?.title ?? '';
  const response = await fetch(`${AGENT_ROUTES.sessions}/${sessionId}`, {
    ...json({ project: { uuid, title }, tools: agentTools() }),
    method: 'PUT'
  });

  setStatus(response.ok ? 'connected' : 'connecting');
}

/** @param {MessageEvent} event */
async function handleMessage(event) {
  const { type, payload } = JSON.parse(event.data);

  if (type !== 'agent:request') {
    return;
  }

  let body;

  try {
    body = { result: await runTool(payload.tool, payload.arguments ?? {}) };
  } catch (error) {
    body = { error: error instanceof Error ? error.message : String(error) };
  }

  await fetch(`${AGENT_ROUTES.results}/${payload.id}`, json(body));
}

/** Let an agent reach the project open in this tab (until disallow or the tab closes) */
export function allow() {
  if (source) {
    return;
  }

  sessionId = crypto.randomUUID();
  source = new EventSource(`${AGENT_ROUTES.events}?session=${sessionId}`);
  // Also after a reconnection: the server forgets a tab whose stream closed
  source.addEventListener('open', () => announce().catch(() => setStatus('connecting')));
  source.addEventListener('message', event => handleMessage(event));
  source.addEventListener('error', () => setStatus('connecting'));
  setStatus('connecting');
}

/** No agent may reach this tab any more */
export function disallow() {
  source?.close();
  source = null;
  setStatus('off');
}

export const getStatus = () => status;

/**
 * @param {(status: AgentStatus) => void} listener
 * @returns {() => void} unsubscribe
 */
export function onStatus(listener) {
  listeners.add(listener);

  return () => listeners.delete(listener);
}
