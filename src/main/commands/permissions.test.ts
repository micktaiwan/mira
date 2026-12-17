import { describe, it, expect } from 'vitest'
import { createCommandRegistry, type PermissionGrant } from '.'
import { makeContext } from './fake-context'

const registry = createCommandRegistry()

describe('list-permissions', () => {
  it('returns the grant log, most-recent-first', () => {
    const { ctx } = makeContext()
    const res = registry.execute('list-permissions', {}, ctx)
    expect(res.ok).toBe(true)
    const grants = (res as unknown as { grants: PermissionGrant[] }).grants
    expect(grants.map((g) => `${g.origin} ${g.permission}`)).toEqual([
      'https://www.google.com geolocation',
      'https://news.test notifications'
    ])
  })
})

describe('clear-permissions', () => {
  it('empties the log and reports how many were removed', () => {
    const { ctx, permissions } = makeContext()
    expect(permissions()).toHaveLength(2)
    expect(registry.execute('clear-permissions', {}, ctx)).toEqual({ ok: true, cleared: 2 })
    expect(permissions()).toHaveLength(0)
    const res = registry.execute('list-permissions', {}, ctx)
    expect((res as unknown as { grants: PermissionGrant[] }).grants).toEqual([])
  })
})

describe('open-location-settings', () => {
  it('opens the OS pane and reports it', () => {
    const { ctx } = makeContext()
    expect(registry.execute('open-location-settings', {}, ctx)).toEqual({ ok: true, opened: true })
  })
})

describe('location-auth-status', () => {
  it('returns the macOS location authorization status', () => {
    const { ctx } = makeContext()
    expect(registry.execute('location-auth-status', {}, ctx)).toEqual({
      ok: true,
      status: 'authorized'
    })
  })
})

describe('request-location-authorization', () => {
  it('fires the native prompt and returns the resulting status', () => {
    const { ctx } = makeContext()
    expect(registry.execute('request-location-authorization', {}, ctx)).toEqual({
      ok: true,
      status: 'authorized'
    })
  })
})

describe('external schemes', () => {
  it('lists the built-in ones apart from the added ones', () => {
    const { ctx } = makeContext()
    registry.execute('allow-external-scheme', { scheme: 'Notion' }, ctx)
    const res = registry.execute('list-external-schemes', {}, ctx)
    expect(res).toMatchObject({ ok: true, added: ['notion'] })
    const { builtIn } = res as unknown as { builtIn: string[] }
    expect(builtIn).toContain('slack')
    expect(builtIn).not.toContain('notion')
  })

  it('allows then removes one, returning the resulting list', () => {
    const { ctx, externalSchemes } = makeContext()
    expect(registry.execute('allow-external-scheme', { scheme: 'notion://' }, ctx)).toMatchObject({
      ok: true,
      added: ['notion']
    })
    expect(externalSchemes()).toEqual(['notion'])
    expect(registry.execute('remove-external-scheme', { scheme: 'notion' }, ctx)).toMatchObject({
      ok: true,
      added: []
    })
    expect(externalSchemes()).toEqual([])
  })

  it('refuses a forbidden, invalid or missing scheme', () => {
    const { ctx, externalSchemes } = makeContext()
    for (const params of [
      { scheme: 'file' },
      { scheme: 'a b' },
      { scheme: 3 },
      {},
      undefined,
      null
    ])
      expect(registry.execute('allow-external-scheme', params, ctx).ok).toBe(false)
    expect(externalSchemes()).toEqual([])
  })

  it('refuses to remove a built-in or unknown scheme', () => {
    const { ctx } = makeContext()
    expect(registry.execute('remove-external-scheme', { scheme: 'slack' }, ctx).ok).toBe(false)
    expect(registry.execute('remove-external-scheme', { scheme: 'notion' }, ctx).ok).toBe(false)
  })
})
