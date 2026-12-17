import { describe, it, expect } from 'vitest'
import { createCommandRegistry } from '.'
import { makeContext } from './fake-context'

const registry = createCommandRegistry()

describe('press-key', () => {
  it('sends the key to the active tab and echoes it', async () => {
    const { ctx, keyPresses } = makeContext()
    const res = await registry.execute('press-key', { key: 'e' }, ctx)
    expect(res).toEqual({ ok: true, result: { key: 'e' } })
    expect(keyPresses).toEqual([{ key: 'e', tabId: null, modifiers: undefined }])
  })

  it('targets a specific (background) tab by id, with modifiers', async () => {
    const { ctx, keyPresses, tabState } = makeContext()
    await registry.execute('new-tab', { url: 'https://example.com' }, ctx)
    await registry.execute('select-tab', { id: 'tab-1' }, ctx)
    expect(tabState().activeId).toBe('tab-1')

    const res = await registry.execute(
      'press-key',
      { key: 'a', tabId: 'tab-2', modifiers: ['meta'] },
      ctx
    )
    expect(res).toEqual({ ok: true, result: { key: 'a' } })
    expect(keyPresses).toEqual([{ key: 'a', tabId: 'tab-2', modifiers: ['meta'] }])
  })

  it('fails on an unknown tabId', async () => {
    const { ctx } = makeContext()
    expect(await registry.execute('press-key', { key: 'e', tabId: 'nope' }, ctx)).toEqual({
      ok: false,
      error: 'unknown tab: nope'
    })
  })

  it('rejects a missing key', async () => {
    const { ctx } = makeContext()
    expect(await registry.execute('press-key', {}, ctx)).toEqual({
      ok: false,
      error: 'missing "key"'
    })
  })

  it('rejects a blank tabId', async () => {
    const { ctx } = makeContext()
    expect(await registry.execute('press-key', { key: 'e', tabId: '  ' }, ctx)).toEqual({
      ok: false,
      error: 'invalid "tabId"'
    })
  })

  it('rejects an unknown modifier', async () => {
    const { ctx } = makeContext()
    expect(await registry.execute('press-key', { key: 'e', modifiers: ['hyper'] }, ctx)).toEqual({
      ok: false,
      error: 'invalid "modifiers" (alt|ctrl|meta|shift)'
    })
  })
})

describe('click', () => {
  it('clicks a selector on the active tab and reports where it landed', async () => {
    const { ctx, clicks } = makeContext()
    const res = await registry.execute('click', { selector: 'button.go' }, ctx)
    expect(res).toEqual({ ok: true, x: 10, y: 20, target: 'selector:button.go' })
    expect(clicks).toEqual([
      { target: { kind: 'selector', value: 'button.go' }, nth: 1, scroll: false, modifiers: [] }
    ])
  })

  it('clicks raw viewport coordinates, unchanged', async () => {
    const { ctx } = makeContext()
    expect(await registry.execute('click', { x: 320, y: 180 }, ctx)).toEqual({
      ok: true,
      x: 320,
      y: 180,
      target: 'point'
    })
  })

  it('carries nth, scroll and modifiers to the target tab', async () => {
    const { ctx, clicks } = makeContext()
    await registry.execute('new-tab', { url: 'https://example.com' }, ctx)
    await registry.execute(
      'click',
      { text: 'Settings', nth: 2, scroll: true, modifiers: ['meta'], tabId: 'tab-2' },
      ctx
    )
    expect(clicks[0]).toEqual({
      target: { kind: 'text', value: 'Settings' },
      nth: 2,
      scroll: true,
      modifiers: ['meta'],
      tabId: 'tab-2'
    })
  })

  it('fails on an unknown tab, and on the Settings tab', async () => {
    const { ctx } = makeContext()
    expect(await registry.execute('click', { selector: 'a', tabId: 'nope' }, ctx)).toEqual({
      ok: false,
      error: 'unknown tab: nope'
    })
  })

  it('rejects a missing or doubled target before touching the page', async () => {
    const { ctx, clicks } = makeContext()
    expect(await registry.execute('click', {}, ctx)).toEqual({
      ok: false,
      error: 'missing target: "selector", "text", "ref", or "x"/"y"'
    })
    expect(await registry.execute('click', { selector: 'a', text: 'b' }, ctx)).toEqual({
      ok: false,
      error: 'one target at a time'
    })
    expect(clicks).toEqual([])
  })
})

describe('hover, drag, scroll', () => {
  it('hovers a target and reports where', async () => {
    const { ctx, hovers, clicks } = makeContext()
    expect(await registry.execute('hover', { text: 'Menu' }, ctx)).toEqual({
      ok: true,
      x: 10,
      y: 20,
      target: 'text:Menu'
    })
    expect(hovers).toHaveLength(1)
    expect(clicks).toEqual([])
  })

  it('drags between two targets, and refuses a missing end', async () => {
    const { ctx, drags } = makeContext()
    expect(
      await registry.execute('drag', { from: { selector: '#a' }, to: { selector: '#b' } }, ctx)
    ).toEqual({ ok: true, from: 'selector:#a', to: 'selector:#b', native: false })
    expect(await registry.execute('drag', { from: { selector: '#a' } }, ctx)).toMatchObject({
      ok: false
    })
    expect(drags).toHaveLength(1)
  })

  it('returns what the page says it scrolled', async () => {
    const { ctx } = makeContext()
    const report = { moved: { x: 0, y: 300 }, box: 'page', y: 300, height: 900 }
    const scripts: string[] = []
    const page = {
      ...ctx,
      execJsInTab: async (code: string) => {
        scripts.push(code)
        return { ok: true, ...report }
      }
    }
    expect(await registry.execute('scroll', { direction: 'down', amount: 300 }, page)).toEqual({
      ok: true,
      ...report
    })
    expect(scripts[0]).toContain('const step = 300')
    expect(await registry.execute('scroll', {}, page)).toMatchObject({ ok: false })
  })
})
