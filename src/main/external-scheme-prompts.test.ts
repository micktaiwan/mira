import { describe, it, expect, vi, afterEach } from 'vitest'
import { SchemePrompts } from './external-scheme-prompts'

afterEach(() => vi.restoreAllMocks())

/** A prompt harness whose answers are given by hand, one per opened prompt. */
function make(): {
  prompts: SchemePrompts<string>
  asked: Array<{
    scheme: string
    source: string
    signal: AbortSignal
    resolve: (granted: boolean) => void
    reject: (error: Error) => void
  }>
  remember: ReturnType<typeof vi.fn<(scheme: string) => void>>
} {
  const asked: ReturnType<typeof make>['asked'] = []
  const remember = vi.fn<(scheme: string) => void>()
  const prompts = new SchemePrompts<string>({
    ask: (scheme, source, signal) =>
      new Promise((resolve, reject) => asked.push({ scheme, source, signal, resolve, reject })),
    remember
  })
  return { prompts, asked, remember }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('SchemePrompts', () => {
  it('on yes, remembers the scheme before answering', async () => {
    const { prompts, asked, remember } = make()
    const answer = vi.fn()
    prompts.request('notion', 'tab1', answer)
    await flush()
    expect(answer).not.toHaveBeenCalled()
    asked[0].resolve(true)
    await flush()
    expect(remember.mock.calls).toEqual([['notion']])
    expect(answer.mock.calls).toEqual([[true]])
    expect(remember.mock.invocationCallOrder[0]).toBeLessThan(answer.mock.invocationCallOrder[0])
  })

  it('on no, remembers nothing and asks again next time', async () => {
    const { prompts, asked, remember } = make()
    const answer = vi.fn()
    prompts.request('notion', 'tab1', answer)
    await flush()
    asked[0].resolve(false)
    await flush()
    expect(answer.mock.calls).toEqual([[false]])
    expect(remember).not.toHaveBeenCalled()
    prompts.request('notion', 'tab1', vi.fn())
    await flush()
    expect(asked).toHaveLength(2)
  })

  it('shares one prompt between requests for the same scheme', async () => {
    const { prompts, asked, remember } = make()
    const a = vi.fn()
    const b = vi.fn()
    prompts.request('notion', 'tab1', a)
    prompts.request('notion', 'tab2', b)
    await flush()
    expect(asked.map((p) => p.source)).toEqual(['tab1'])
    asked[0].resolve(true)
    await flush()
    expect(a.mock.calls).toEqual([[true]])
    expect(b.mock.calls).toEqual([[true]])
    expect(remember).toHaveBeenCalledTimes(1)
  })

  it('asks separately about different schemes', async () => {
    const { prompts, asked } = make()
    prompts.request('notion', 'tab1', vi.fn())
    prompts.request('figma', 'tab1', vi.fn())
    await flush()
    expect(asked.map((p) => p.scheme)).toEqual(['notion', 'figma'])
  })

  it('refuses when the prompt fails, even if it throws at once', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { prompts, asked, remember } = make()
    const answer = vi.fn()
    prompts.request('notion', 'tab1', answer)
    await flush()
    asked[0].reject(new Error('no dialog'))
    await flush()
    expect(answer.mock.calls).toEqual([[false]])
    expect(remember).not.toHaveBeenCalled()

    const throwing = new SchemePrompts<string>({
      ask: () => {
        throw new Error('boom')
      },
      remember
    })
    const late = vi.fn()
    throwing.request('notion', 'tab1', late)
    expect(late).not.toHaveBeenCalled()
    await flush()
    expect(late.mock.calls).toEqual([[false]])
  })

  it('refuses when the scheme could not be saved', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { prompts, asked, remember } = make()
    remember.mockImplementation(() => {
      throw new Error('disk full')
    })
    const answer = vi.fn()
    prompts.request('notion', 'tab1', answer)
    await flush()
    asked[0].resolve(true)
    await flush()
    expect(answer.mock.calls).toEqual([[false]])
  })

  it('a closed tab is refused once and dismisses the prompt', async () => {
    const { prompts, asked, remember } = make()
    const answer = vi.fn()
    const cancel = prompts.request('notion', 'tab1', answer)
    await flush()
    cancel()
    cancel()
    expect(asked[0].signal.aborted).toBe(true)
    asked[0].resolve(true) // a click racing the dismissal
    await flush()
    expect(answer.mock.calls).toEqual([[false]])
    expect(remember).not.toHaveBeenCalled()
  })

  it('a closed tab leaves the prompt open for the others', async () => {
    const { prompts, asked } = make()
    const a = vi.fn()
    const b = vi.fn()
    const cancel = prompts.request('notion', 'tab1', a)
    prompts.request('notion', 'tab2', b)
    await flush()
    cancel()
    expect(asked[0].signal.aborted).toBe(false)
    asked[0].resolve(true)
    await flush()
    expect(a.mock.calls).toEqual([[false]])
    expect(b.mock.calls).toEqual([[true]])
  })

  it('cancelling after the answer changes nothing', async () => {
    const { prompts, asked } = make()
    const answer = vi.fn()
    const cancel = prompts.request('notion', 'tab1', answer)
    await flush()
    asked[0].resolve(true)
    await flush()
    cancel()
    expect(answer.mock.calls).toEqual([[true]])
  })

  it('a dismissed prompt does not close the one that replaced it', async () => {
    const { prompts, asked } = make()
    prompts.request('notion', 'tab1', vi.fn())()
    const b = vi.fn()
    prompts.request('notion', 'tab2', b)
    await flush()
    asked[0].resolve(false)
    await flush()
    const c = vi.fn()
    prompts.request('notion', 'tab3', c)
    await flush()
    expect(asked).toHaveLength(2)
    asked[1].resolve(true)
    await flush()
    expect(b.mock.calls).toEqual([[true]])
    expect(c.mock.calls).toEqual([[true]])
  })

  it('answers the others when one answer throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { prompts, asked } = make()
    const b = vi.fn()
    prompts.request('notion', 'tab1', () => {
      throw new Error('gone')
    })
    prompts.request('notion', 'tab2', b)
    await flush()
    asked[0].resolve(true)
    await flush()
    expect(b.mock.calls).toEqual([[true]])
  })
})
