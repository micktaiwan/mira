import { describe, expect, it } from 'vitest'
import { DEEP_DOM } from './deep-dom'

// The helpers are text evaluated in a page. Here they run on a hand-made tree:
// document > host > (shadow root > inner host > (shadow root > button)).
interface FakeNode {
  name: string
  parentNode?: FakeNode
  host?: FakeNode
  shadowRoot?: FakeNode
  matches?: string[]
  querySelectorAll?: (sel: string) => FakeNode[]
  elementFromPoint?: () => FakeNode
  getRootNode?: () => FakeNode
  closest?: (sel: string) => FakeNode | null
}

function tree(): Record<'document' | 'host' | 'inner' | 'button', FakeNode> {
  const root = (name: string, child: () => FakeNode): FakeNode => ({
    name,
    querySelectorAll: (sel) => (sel === '*' || child().matches?.includes(sel) ? [child()] : []),
    elementFromPoint: () => child()
  })
  const element = (name: string, matches: string[]): FakeNode => {
    const el: FakeNode = { name, matches }
    el.closest = (sel) => (matches.includes(sel) ? el : null)
    return el
  }
  const host = element('host', ['x-app', '[inert]'])
  const inner = element('inner', ['x-button'])
  const button = element('button', ['button'])
  const document = root('document', () => host)
  const outerRoot = { ...root('outer root', () => inner), host }
  const innerRoot = { ...root('inner root', () => button), host: inner }
  host.shadowRoot = outerRoot
  inner.shadowRoot = innerRoot
  Object.assign(host, { parentNode: document, getRootNode: () => document })
  Object.assign(inner, { parentNode: outerRoot, getRootNode: () => outerRoot })
  Object.assign(button, { parentNode: innerRoot, getRootNode: () => innerRoot })
  return { document, host, inner, button }
}

const run = (nodes: ReturnType<typeof tree>, expression: string): unknown =>
  new Function('document', 'host', 'inner', 'button', `${DEEP_DOM}; return ${expression}`)(
    nodes.document,
    nodes.host,
    nodes.inner,
    nodes.button
  )

describe('DEEP_DOM', () => {
  it('finds an element behind nested shadow roots', () => {
    const t = tree()
    expect(run(t, "deepAll('button')")).toEqual([t.button])
  })

  it('names the real element under a point, not its host', () => {
    const t = tree()
    expect(run(t, 'deepHit(1, 1)')).toBe(t.button)
  })

  it('follows containment and closest() across the boundary', () => {
    const t = tree()
    expect(run(t, 'deepContains(host, button)')).toBe(true)
    expect(run(t, 'deepContains(button, host)')).toBe(false)
    expect(run(t, "deepClosest(button, '[inert]')")).toBe(t.host)
  })

  it('keeps only the deepest of a chain', () => {
    const t = tree()
    expect(run(t, 'deepestOf([host, inner, button])')).toEqual([t.button])
  })
})
