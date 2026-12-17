// One prompt at a time per URL scheme. Requests for a scheme already being asked
// about join the open prompt and get the same answer.
//
// The contract that matters: every request is answered exactly once, whatever
// happens (the prompt fails, the tab that asked closes). Pure orchestration: the
// dialog and the persistence are injected, so this is tested without Electron.

export interface SchemePromptDeps<Source> {
  /** Ask the user. `source` is the request that opened the prompt; `signal` aborts
   * once nobody is waiting for the answer any more. */
  ask: (scheme: string, source: Source, signal: AbortSignal) => Promise<boolean>
  /** Persist an allowed scheme. Runs before any request is answered. */
  remember: (scheme: string) => void
}

interface Waiter {
  answer: (granted: boolean) => void
}

interface OpenPrompt {
  waiters: Set<Waiter>
  abort: AbortController
}

export class SchemePrompts<Source> {
  private readonly open = new Map<string, OpenPrompt>()

  constructor(private readonly deps: SchemePromptDeps<Source>) {}

  /** Ask about `scheme`, or join the prompt already open for it. `answer` is called
   * exactly once, never synchronously. Returns a cancel function (the asking tab is
   * gone): it refuses this request, and dismisses the prompt if it was the last. */
  request(scheme: string, source: Source, answer: (granted: boolean) => void): () => void {
    const waiter: Waiter = { answer }
    const current = this.open.get(scheme)
    const prompt = current ?? { waiters: new Set<Waiter>(), abort: new AbortController() }
    prompt.waiters.add(waiter)
    if (!current) {
      this.open.set(scheme, prompt)
      void this.run(scheme, source, prompt)
    }
    return () => {
      if (!prompt.waiters.delete(waiter)) return
      if (prompt.waiters.size === 0) {
        this.forget(scheme, prompt)
        prompt.abort.abort()
      }
      this.settle(waiter, false)
    }
  }

  private async run(scheme: string, source: Source, prompt: OpenPrompt): Promise<void> {
    let granted = false
    try {
      // A microtask later, so that even an `ask` that throws at once answers after
      // request() has returned its cancel function.
      await Promise.resolve()
      const answer = await this.deps.ask(scheme, source, prompt.abort.signal)
      // Everyone left while it was open: nobody to open the link for, so a click
      // that raced the dismissal must not allow the scheme for good.
      if (answer && !prompt.abort.signal.aborted) {
        this.deps.remember(scheme)
        granted = true
      }
    } catch (error) {
      console.error(`[mira] asking about "${scheme}" links failed`, error)
    }
    this.forget(scheme, prompt)
    const waiters = [...prompt.waiters]
    prompt.waiters.clear()
    for (const waiter of waiters) this.settle(waiter, granted)
  }

  /** Drop the prompt, unless a newer one already took its place. */
  private forget(scheme: string, prompt: OpenPrompt): void {
    if (this.open.get(scheme) === prompt) this.open.delete(scheme)
  }

  /** One failing request must not leave the others unanswered. */
  private settle(waiter: Waiter, granted: boolean): void {
    try {
      waiter.answer(granted)
    } catch (error) {
      console.error('[mira] answering an external link request failed', error)
    }
  }
}
