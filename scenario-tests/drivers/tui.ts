import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { apiMessages, type Driver, type Fixture } from '../lib/scenario.ts'

export async function withTui(source: string, artifacts: string, fixture: Fixture, execute: (driver: Driver) => Promise<void>) {
  const sessions = fixture.sessions
  const helper = (file: string) => import(pathToFileURL(path.join(source, 'packages/tui/test/fixture', file)).href)
  const { createAppFixture } = await helper('app.ts')
  const { directory, json } = await helper('tui-client.ts')
  const { waitForHighlightedFrame } = await helper('frame.ts')
  const state = path.join(artifacts, 'state')
  const tabDir = path.join(state, 'test/tui')
  await mkdir(tabDir, { recursive: true })
  await Bun.write(path.join(tabDir, 'tabs.json'), JSON.stringify({ global: { tabs: sessions.map(s => ({ sessionID: s.id })), unread: {} }, cwd: {} }))
  const records = sessions.map(({ id, title }) => ({ id, title, projectID: 'proj_test', location: { directory }, cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: 1, updated: 2 } }))
  await using app = await createAppFixture({
    width: 100, height: 30, state, args: { sessionID: sessions[0].id },
    config: { animations: false, tabs: { enabled: true, scope: 'global' } },
    fetch(url: URL) {
      if (url.pathname === '/api/session') return json({ data: records, cursor: {} })
      const [, , , id, resource] = url.pathname.split('/')
      const index = sessions.findIndex(s => s.id === id)
      if (index < 0 || !url.pathname.startsWith('/api/session/')) return
      if (!resource) return json({ data: records[index] })
      if (resource === 'message') return json({ data: apiMessages(sessions[index]).toReversed(), cursor: {} })
      if (resource === 'inbox' || resource === 'permission') return json({ data: [] })
    },
  })
  try {
    await app.ready
    await execute({
      async select(session) {
        app.mockInput.pressKey(String(sessions.indexOf(session) + 1), { ctrl: true })
      },
      async expectConversation(session, answer) {
        await waitForHighlightedFrame(app, (frame: string) => frame.includes(session.title) && frame.split(answer).length === 2 && sessions.every(other => other === session || other.turns.every(turn => !frame.includes(turn.assistant))))
      },
    })
  } finally {
    await Bun.write(path.join(artifacts, 'terminal.txt'), app.captureCharFrame())
  }
}
