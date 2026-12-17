import { describe, expect, it } from 'vitest'
import { createCommandRegistry } from './index'
import { makeContext } from './fake-context'

const registry = createCommandRegistry()

describe('set-profile-agent-access', () => {
  it('closes a profile, then reopens it', async () => {
    const { ctx } = makeContext()
    expect(
      await registry.execute('set-profile-agent-access', { id: 'default', allowed: false }, ctx)
    ).toEqual({ ok: true, id: 'default', allowed: false })
    expect(
      await registry.execute('set-profile-agent-access', { id: 'default', allowed: true }, ctx)
    ).toEqual({ ok: true, id: 'default', allowed: true })
  })

  it('wants an explicit boolean and a known profile', async () => {
    const { ctx } = makeContext()
    expect(
      await registry.execute('set-profile-agent-access', { id: 'default' }, ctx)
    ).toMatchObject({ ok: false })
    expect(
      await registry.execute('set-profile-agent-access', { id: 'nope', allowed: true }, ctx)
    ).toEqual({ ok: false, error: 'unknown profile: nope' })
  })
})
