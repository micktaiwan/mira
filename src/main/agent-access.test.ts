import { describe, expect, it } from 'vitest'
import { CLOSED_ERROR, agentRefusal, withoutClosedRows, type AgentScope } from './agent-access'

const OPEN_TAB = '11111111-1111-4111-8111-111111111111'
const CLOSED_TAB = '22222222-2222-4222-8222-222222222222'

const scope = (over: Partial<AgentScope> = {}): AgentScope => ({
  closed: new Set(['bank']),
  profileOf: (id) =>
    ({ [OPEN_TAB]: 'default', [CLOSED_TAB]: 'bank', default: 'default', bank: 'bank' })[id] ?? null,
  fallback: 'default',
  ...over
})

describe('agentRefusal', () => {
  it('changes nothing while no profile is closed', () => {
    const open = scope({ closed: new Set() })
    expect(agentRefusal('exec-js', { tabId: CLOSED_TAB }, open)).toBeNull()
    expect(agentRefusal('list-downloads', {}, open)).toBeNull()
  })

  it('refuses any command that names a closed profile, its tabs included', () => {
    expect(agentRefusal('exec-js', { tabId: CLOSED_TAB }, scope())).toBe(CLOSED_ERROR)
    expect(agentRefusal('dump-cookies', { tabId: CLOSED_TAB }, scope())).toBe(CLOSED_ERROR)
    expect(agentRefusal('list-logins', { profileId: 'bank' }, scope())).toBe(CLOSED_ERROR)
    expect(agentRefusal('open-profile', { id: 'bank' }, scope())).toBe(CLOSED_ERROR)
    // A param name nobody thought of, nested: still judged.
    expect(agentRefusal('new-command', { a: { b: [CLOSED_TAB] } }, scope())).toBe(CLOSED_ERROR)
  })

  it('refuses a request naming nothing when it would land on a closed profile', () => {
    const onBank = scope({ fallback: 'bank' })
    expect(agentRefusal('exec-js', { code: '1' }, onBank)).toBe(CLOSED_ERROR)
    expect(agentRefusal('brand-new-command', {}, onBank)).toBe(CLOSED_ERROR)
    expect(agentRefusal('exec-js', { code: '1', tabId: OPEN_TAB }, onBank)).toBeNull()
    expect(agentRefusal('list-windows', {}, onBank)).toBeNull()
  })

  it('does not take a typed word for a profile id', () => {
    const defaultClosed = scope({ closed: new Set(['default']), fallback: 'bank' })
    expect(agentRefusal('type-text', { focused: true, text: 'default' }, defaultClosed)).toBeNull()
  })

  it('asks for an open profile where a command spans them all', () => {
    expect(agentRefusal('list-downloads', {}, scope())).toMatch(/profileId/)
    expect(agentRefusal('list-cards', { profileId: 'default' }, scope())).toBeNull()
  })

  it('never lets an agent reopen a profile, even with none closed', () => {
    const params = { id: 'default', allowed: true }
    expect(agentRefusal('set-profile-agent-access', params, scope({ closed: new Set() }))).toMatch(
      /only the user/
    )
  })
})

describe('withoutClosedRows', () => {
  it('drops the rows of a closed profile, by profile or by tab', () => {
    const answer = {
      ok: true,
      windows: [{ profileId: 'default' }, { profileId: 'bank' }],
      tabs: [{ tabId: CLOSED_TAB }, { tabId: OPEN_TAB }]
    }
    expect(withoutClosedRows(answer, scope())).toEqual({
      ok: true,
      windows: [{ profileId: 'default' }],
      tabs: [{ tabId: OPEN_TAB }]
    })
  })
})
