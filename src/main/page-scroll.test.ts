import { describe, expect, it } from 'vitest'
import { interpretScroll, parseScrollParams, scrollScript } from './page-scroll'

describe('parseScrollParams', () => {
  it('takes a direction, a target, or both', () => {
    expect(parseScrollParams({ direction: 'down' })).toEqual({ direction: 'down' })
    expect(parseScrollParams({ text: 'Invoices' })).toEqual({
      target: { kind: 'text', value: 'Invoices' }
    })
    expect(parseScrollParams({ direction: 'up', amount: 50, selector: '.list' })).toEqual({
      direction: 'up',
      amount: 50,
      target: { kind: 'selector', value: '.list' }
    })
  })

  it('refuses what it could only guess', () => {
    expect(parseScrollParams({})).toHaveProperty('error')
    expect(parseScrollParams({ direction: 'sideways' })).toHaveProperty('error')
    expect(parseScrollParams({ direction: 'top', amount: 10 })).toHaveProperty('error')
    expect(parseScrollParams({ x: 1, y: 2 })).toEqual({ error: 'a point needs a "direction"' })
    expect(parseScrollParams({ text: 'a', selector: 'b' })).toEqual({
      error: 'one target at a time'
    })
  })
})

describe('scrollScript', () => {
  it('is valid JavaScript for every kind of target', () => {
    for (const target of [
      undefined,
      { kind: 'ref', ref: 3 } as const,
      { kind: 'point', x: 1, y: 2 } as const,
      { kind: 'selector', value: 'a[b="c"]' } as const,
      { kind: 'text', value: 'it\'s "here"' } as const
    ]) {
      expect(() => new Function(`return ${scrollScript({ direction: 'down', target })}`)).not.toThrow()
    }
  })
})

describe('interpretScroll', () => {
  it('passes the report through, and a refusal as an error', () => {
    const report = { moved: { x: 0, y: 5 }, box: 'page', y: 5, height: 9, atTop: false, atBottom: true }
    expect(interpretScroll({ ok: true, ...report })).toEqual(report)
    expect(interpretScroll({ ok: false, reason: 'no match' })).toEqual({ error: 'no match' })
    expect(interpretScroll(null)).toHaveProperty('error')
  })
})
