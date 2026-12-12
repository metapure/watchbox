// @ts-check

/**
 * @typedef {{ id: string, color?: string, match?: { agentType?: string | string[], sessionName?: string | string[] } }} RoleDef
 */

/** A list is a set of aliases: variants of one role, one of which runs (SPEC 2.6). @param {string | string[] | undefined} m @param {string} v */
const matches = (m, v) => (Array.isArray(m) ? m.includes(v) : m === v);

/** @param {RoleDef[]} roles @param {string | undefined} agentType */
export function roleByAgentType(roles, agentType) {
  if (!agentType) return null;
  return roles.find((r) => matches(r.match?.agentType, agentType))?.id ?? null;
}

/** @param {RoleDef[]} roles @param {string | undefined} name */
export function roleBySessionName(roles, name) {
  if (!name) return null;
  return roles.find((r) => matches(r.match?.sessionName, name))?.id ?? null;
}

/**
 * SPEC 4: agent_type counts only without agent_id (inside a subagent it is the subagent's type).
 * @param {RoleDef[]} roles
 * @param {{ agentType?: string, agentId?: string, name?: string }} hints
 * @returns {string | null} role id, or null if still unknown
 */
export function resolveRole(roles, { agentType, agentId, name }) {
  if (agentType && !agentId) {
    const r = roleByAgentType(roles, agentType);
    if (r) return r;
  }
  return roleBySessionName(roles, name);
}
