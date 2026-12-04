// @ts-check

/** Workspace - runtime state for current session */
let uuid = '0';

export const init = workspaceUuid => {
  uuid = workspaceUuid || '0';
};

export const getUuid = () => uuid;
