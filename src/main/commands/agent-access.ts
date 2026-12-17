// Agent-access domain: close a profile to programs, or reopen it. The command is
// in the registry like every other, but the socket refuses it (agent-access.ts):
// this is the one switch an agent must not be able to flip.

import { type CommandMap, fail, type ProfileInfo } from './registry'
import type { CommandContext } from './context'

/** Agent-access capability slice. */
export interface AgentAccessContext {
  /** Open (true) or close (false) a profile to socket callers. Throws on an
   * unknown profile. */
  setProfileAgentAccess: (id: string, allowed: boolean) => ProfileInfo
}

export const agentAccessCommands: CommandMap<CommandContext> = {
  'set-profile-agent-access': (ctx, params) => {
    const { id, allowed } = (params ?? {}) as { id?: unknown; allowed?: unknown }
    if (typeof id !== 'string' || id.trim() === '') return { ok: false, error: 'missing "id"' }
    if (typeof allowed !== 'boolean') return { ok: false, error: '"allowed" must be a boolean' }
    try {
      const updated = ctx.setProfileAgentAccess(id.trim(), allowed)
      return { ok: true, id: updated.id, allowed: updated.closedToAgents !== true }
    } catch (error) {
      return fail(error)
    }
  }
}
