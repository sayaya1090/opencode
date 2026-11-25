import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { apiMessages, type Driver, type Fixture } from '../lib/scenario.ts'
import { authorization, expectedText, startServer, type ModelMode, type Server } from '../lib/model.ts'

export async function withTui(source: string, artifacts: string, fixture: Fixture, execute: (driver: Driver) => Promise<void>, mode?: ModelMode) {
  const sessions = fixture.sessions
  const helper = (file: string) => import(pathToFileURL(path.join(source, 'packages/tui/test/fixture', file)).href)
  const { createAppFixture } = await helper('app.ts')
  const { directory, json } = await helper('tui-client.ts')
  const { waitForHighlightedFrame } = await helper('frame.ts')
  const state = path.join(artifacts, 'state')
  const tabDir = path.join(state, 'test/tui')
  await mkdir(tabDir, { recursive: true })
  await Bun.write(path.join(tabDir, 'tabs.json'), JSON.stringify({ global: { tabs: sessions.map(s => ({ sessionID: s.id })), unread: {} }, cwd: {} }))
  const real = mode ? await startServer(source, path.join(artifacts, 'server'), fixture.extensions) : undefined
  const cwd = process.cwd()
  // 픽스처 서버는 멈출 때 열린 요청을 기다린다. 실제 서버로 넘긴 이벤트 스트림은 끝나지 않으므로 정리 전에 끊는다.
  const upstream = new AbortController()
  try {
    const work = path.join(artifacts, 'work')
    const answers = real && mode ? await mode.seed(real.server, work) : undefined
    // 실제 서버 모드에서는 TUI가 처음 여는 위치도 테스트용 작업 디렉터리로 둔다.
    if (real) process.chdir(work)
    const records = sessions.map(({ id, title }) => ({ id, title, projectID: 'proj_test', location: { directory }, cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: 1, updated: 2 } }))
    const mock = (url: URL) => {
      if (url.pathname === '/api/session') return json({ data: records, cursor: {} })
      const [, , , id, resource] = url.pathname.split('/')
      const index = sessions.findIndex(s => s.id === id)
      if (index < 0 || !url.pathname.startsWith('/api/session/')) return
      if (!resource) return json({ data: records[index] })
      if (resource === 'message') return json({ data: apiMessages(sessions[index]).toReversed(), cursor: {} })
      if (resource === 'inbox' || resource === 'permission') return json({ data: [] })
    }
    const app = await createAppFixture({
      width: 100, height: 30, state, args: { sessionID: sessions[0].id },
      config: { animations: false, tabs: { enabled: true, scope: 'global' } },
      fetch: real ? (url: URL, request: Request) => proxy(real.server, url, request, upstream.signal) : mock,
    })
    try {
      await app.ready
      await execute({
        async select(session) {
          app.mockInput.pressKey(String(sessions.indexOf(session) + 1), { ctrl: true })
        },
        async screen() {
          return app.captureCharFrame()
        },
        async expectConversation(session, answer) {
          const expected = expectedText(answers, session, answer)
          // 실제 서버는 응답이 프레임 예산(20프레임)보다 늦을 수 있어 더 기다린다.
          await waitForHighlightedFrame(app, (frame: string) => answers
            ? frame.includes(session.title) && frame.includes(expected)
            : frame.includes(session.title) && frame.split(answer).length === 2 && sessions.every(other => other === session || other.turns.every(turn => !frame.includes(turn.assistant))),
          answers ? { maxPasses: 900 } : undefined)
        },
      })
    } finally {
      await Bun.write(path.join(artifacts, 'terminal.txt'), app.captureCharFrame())
      upstream.abort()
      await real?.stop()
      // 실제 서버 모드에서는 TUI 클라이언트가 끊긴 이벤트 스트림에 계속 다시 연결해, 픽스처 정리(앱 종료 대기)가 끝나지 않을 수 있다.
      // 결과는 이미 기록했으므로 10초까지만 기다린다. 남은 핸들은 run.ts가 끝에서 프로세스를 종료하며 정리한다.
      const disposed = app[Symbol.asyncDispose]()
      if (!real) await disposed
      else if (!(await Promise.race([disposed.then(() => true), new Promise<boolean>((resolve) => setTimeout(resolve, 10_000, false))])))
        console.warn('TUI 테스트 픽스처 정리가 10초 안에 끝나지 않아 건너뜁니다.')
    }
  } finally {
    process.chdir(cwd)
    await real?.stop()
  }
}

// TUI 테스트 픽스처의 요청을 인증을 붙여 실제 서버로 넘긴다.
async function proxy(server: Server, url: URL, request: Request, stop: AbortSignal) {
  const headers = new Headers(request.headers)
  headers.set('authorization', authorization(server))
  headers.delete('host')
  const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer()
  const response = await fetch(server.url + url.pathname + url.search, { method: request.method, headers, body, signal: AbortSignal.any([request.signal, stop]) })
  // fetch가 이미 압축을 풀었으므로 원래 인코딩 헤더를 넘기면 TUI가 한 번 더 풀려다 실패한다.
  const out = new Headers(response.headers)
  out.delete('content-encoding')
  out.delete('content-length')
  return new Response(response.body, { status: response.status, headers: out })
}
