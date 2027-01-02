// Spelling domain: teach the spellchecker a word, so it stops being underlined.
// Backs the page right-click "Add to Dictionary"; a socket / MCP client can do the
// same. The word is page content: it is never logged nor echoed in an error.

import { type CommandMap, fail } from './registry'
import type { CommandContext } from './context'

/** Spelling capability slice. */
export interface SpellingContext {
  /** Add a word to the custom dictionary of the target window's profile (macOS
   * also stores it in the system one). False when it could not be saved. */
  addToDictionary: (word: string) => boolean
}

export const spellingCommands: CommandMap<CommandContext> = {
  'add-to-dictionary': (ctx, params) => {
    const { word } = (params ?? {}) as { word?: unknown }
    if (typeof word !== 'string' || word.trim() === '') {
      return { ok: false, error: '"word" must be a non-empty string' }
    }
    try {
      if (!ctx.addToDictionary(word.trim())) {
        return { ok: false, error: 'the word could not be saved to the dictionary' }
      }
      ctx.showToast('Added to Dictionary')
      return { ok: true }
    } catch (error) {
      return fail(error)
    }
  }
}
