import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { createCommandRegistry } from '../main/commands'
import { makeContext } from '../main/commands/fake-context'

it.each(['current', 'legacy', 'ignoresTabId', 'wrongWindow'])(
  'checks the target without creating or closing a probe tab (%s)',
  async (build) => {
    const fake = makeContext()
    const registry = createCommandRegistry()
    const socket = `/tmp/mira-target-${randomUUID()}.sock`
    const commands: string[] = []
    const server = createServer((client) => {
      let line = ''
      client.on('data', (data) => {
        line += data
        if (!line.includes('\n')) return
        const { command, params } = JSON.parse(line)
        commands.push(command)
        if (build === 'ignoresTabId' && command === 'navigate') delete params.tabId
        const result = registry.execute(command, params, fake.ctx)
        if (command === 'list-tabs' && result.ok) {
          if (build === 'wrongWindow') result.windowId = 'other'
          if (build !== 'current') delete result.tabTargeting
        }
        client.end(JSON.stringify(result) + '\n')
      })
    })
    server.listen(socket)
    await once(server, 'listening')
    try {
      const run = promisify(execFile)(
        process.execPath,
        ['bin/mira', 'open', 'https://example.test/', '-b', '--bare', '--window', 'fake-window'],
        { env: { MIRA_SOCKET: socket }, timeout: 3000 }
      )
      if (build === 'wrongWindow' || build === 'ignoresTabId') {
        await expect(run).rejects.toMatchObject({ code: 2 })
        expect(fake.tabState().tabs).toHaveLength(1)
      } else {
        // --bare: the new tab id alone, ready for $(...)
        expect((await run).stdout).toBe('tab-2\n')
        expect(fake.tabState().tabs.map((t) => t.id)).toEqual(['tab-2', 'tab-1']) // unpinned open moves to top
        expect(fake.tabState().activeId).toBe('tab-1')
      }
      expect(commands).not.toContain('close-tab')
      expect(commands.filter((c) => c === 'navigate')).toHaveLength(
        { current: 1, legacy: 2, ignoresTabId: 1, wrongWindow: 0 }[build]
      )
    } finally {
      server.close()
    }
  }
)
