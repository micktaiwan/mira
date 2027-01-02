import { describe, it, expect } from 'vitest'
import { createCommandRegistry } from '.'
import { makeContext } from './fake-context'

describe('add-to-dictionary', () => {
  it('adds the trimmed word and flashes a toast', () => {
    const { ctx, dictionaryWords, toasts } = makeContext()
    const result = createCommandRegistry().execute('add-to-dictionary', { word: ' Kova ' }, ctx)
    expect(result).toEqual({ ok: true })
    expect(dictionaryWords).toEqual(['Kova'])
    expect(toasts).toEqual(['Added to Dictionary'])
  })

  it('refuses an empty or missing word', () => {
    const { ctx, dictionaryWords } = makeContext()
    const registry = createCommandRegistry()
    const error = { ok: false, error: '"word" must be a non-empty string' }
    expect(registry.execute('add-to-dictionary', { word: ' ' }, ctx)).toEqual(error)
    expect(registry.execute('add-to-dictionary', {}, ctx)).toEqual(error)
    expect(dictionaryWords).toEqual([])
  })

  it('reports a word that could not be saved, without a toast', () => {
    const { ctx, toasts } = makeContext()
    const refusing = { ...ctx, addToDictionary: () => false }
    expect(
      createCommandRegistry().execute('add-to-dictionary', { word: 'Kova' }, refusing)
    ).toEqual({ ok: false, error: 'the word could not be saved to the dictionary' })
    expect(toasts).toEqual([])
  })
})
