// 모델 모드: 실제 OpenCode 서버에 시나리오의 사용자 질문을 보내고, 응답이 정상인지 판정한다.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, open, readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Extensions, Fixture, Session, Step } from './scenario.ts'
import { mockProvider } from './mock-model.ts'

export type ModelRef = { providerID: string; id: string }
// log: 서버 로그 디렉터리. 확장 로드가 실패했을 때 원인을 찾아 보고한다.
export type Server = { url: string; password: string; log?: string }
export type Answers = Map<string, string>
// seed가 undefined를 돌려주면(목 모델) 화면 확인은 fixture 답변을 그대로 기대한다.
export type ModelMode = { model: ModelRef; seed(server: Server, directory: string): Promise<Answers | undefined> }
export type ToolCall = { name: string; status: string; error?: string }
export type Response = { session: string; turn: number; prompt: string; passed: boolean; ms: number; modelMs?: number; overheadMs?: number; limitMs?: number; finish?: string; answer?: string; tools?: ToolCall[]; error?: string }

export function parseModel(value: string): ModelRef {
  const slash = value.indexOf('/')
  if (slash <= 0 || slash === value.length - 1) throw new Error(`--model은 provider/model 형식이어야 합니다: ${value}`)
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) }
}

// 사용자 설정 전체를 넘기면 로드할 수 없는 로컬 플러그인 때문에 기본 에이전트까지 빠질 수 있어, 모델 제공자 정의만 넘긴다.
export function configContent(extensions?: Extensions) {
  const config = process.env.SCENARIO_MOCK_URL ? { providers: mockProvider(process.env.SCENARIO_MOCK_URL) } : userProviders()
  // MCP 도구는 기본으로 Code Mode 안에서만 보이므로, 모델이 바로 부를 수 있게 codemode를 끈다.
  const servers = Object.entries(extensions?.mcp ?? {}).map(([name, server]) => [name, { type: 'local', codemode: false, ...server }])
  const plugins = (extensions?.plugins ?? []).filter((entry) => !pluginFile(entry))
  return JSON.stringify({ ...config, ...(servers.length && { mcp: { servers: Object.fromEntries(servers) } }), ...(plugins.length && { plugins }) })
}

// 목 모델이 아니면 사용자 설정에서 모델 제공자 정의만 가져온다.
function userProviders() {
  const file = process.env.SCENARIO_MODEL_CONFIG ?? path.join(os.homedir(), '.config/opencode/opencode.jsonc')
  const result = spawnSync('bun', ['-e', 'const c = (await import(process.env.SCENARIO_CONFIG_FILE)).default; console.log(JSON.stringify({ providers: c.providers ?? {} }))'], {
    encoding: 'utf8',
    env: { ...process.env, SCENARIO_CONFIG_FILE: file },
  })
  if (result.status !== 0) throw new Error(`모델 제공자 설정을 읽지 못했습니다: ${file}\n${result.stderr}`)
  return JSON.parse(result.stdout)
}

const pluginFile = (entry: string) => /\.(m?js|ts)$/.test(entry)

// 단일 파일 플러그인은 설정 디렉터리의 plugins/에 둔다. 설정의 plugins에 로컬 디렉터리를 적으면 v2.3.2는 Bun에서
// 없는 진입 파일(tui, rpc)을 오류로 처리해 플러그인 전체가 로드되지 않는다.
export async function installPlugins(configHome: string, extensions?: Extensions) {
  const files = (extensions?.plugins ?? []).filter(pluginFile)
  if (!files.length) return
  const directory = path.join(configHome, 'opencode/plugins')
  await mkdir(directory, { recursive: true })
  for (const file of files)
    await copyFile(file, path.join(directory, path.basename(file))).catch((error) => {
      throw new Error(`플러그인 파일을 복사하지 못했습니다: ${file}\n${error.message}`)
    })
}

// 서버가 테스트 위치에서 프로젝트 설정(.opencode, CLAUDE.md)을 읽지 않게 하고, 제공자 정의만 넣는다.
export function serverEnv(extensions?: Extensions) {
  return { OPENCODE_CONFIG_CONTENT: configContent(extensions), OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1' }
}

export async function freePort() {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve))
  const port = (probe.address() as { port: number }).port
  await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())))
  return port
}

// 소스의 CLI로 격리된 opencode serve를 띄운다. 로그는 root/server.log에 남는다.
export async function startServer(source: string, root: string, extensions?: Extensions) {
  for (const dir of ['config', 'state', 'data', 'cache']) await mkdir(path.join(root, dir), { recursive: true })
  await installPlugins(path.join(root, 'config'), extensions)
  const port = await freePort()
  const server = { url: `http://127.0.0.1:${port}`, password: randomBytes(18).toString('base64url'), log: path.join(root, 'data/opencode/log') }
  const log = await open(path.join(root, 'server.log'), 'w')
  const child = spawn('bun', ['run', '--define=OPENCODE_VERSION=process.env.OPENCODE_VERSION', 'src/index.ts', 'serve', '--hostname', '127.0.0.1', '--port', String(port)], {
    cwd: path.join(source, 'packages/cli'),
    detached: true,
    stdio: ['ignore', log.fd, log.fd],
    env: {
      ...process.env,
      ...serverEnv(extensions),
      XDG_CONFIG_HOME: path.join(root, 'config'),
      XDG_STATE_HOME: path.join(root, 'state'),
      XDG_DATA_HOME: path.join(root, 'data'),
      XDG_CACHE_HOME: path.join(root, 'cache'),
      OPENCODE_PASSWORD: server.password,
    },
  })
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  let stopping: Promise<void> | undefined
  const stop = () => (stopping ??= halt())
  const halt = async () => {
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch (error) {
        if ((error as { code?: string }).code !== 'ESRCH') throw error
      }
      await exited
    }
    await log.close()
  }
  try {
    await waitFor(async () => {
      if (child.exitCode !== null) throw new Error(`서버가 종료됐습니다(코드 ${child.exitCode}). ${root}/server.log 확인`)
      return request(server, '/api/info').then((response) => response.ok, () => false)
    }, 120_000, `서버가 시작되지 않았습니다. ${root}/server.log 확인`)
  } catch (error) {
    await stop()
    throw error
  }
  return { server, stop }
}

export function authorization(server: Server) {
  return `Basic ${Buffer.from(`opencode:${server.password}`).toString('base64')}`
}

export function request(server: Server, pathname: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set('authorization', authorization(server))
  if (init.body) headers.set('content-type', 'application/json')
  return fetch(server.url + pathname, { ...init, headers })
}

async function data(server: Server, pathname: string, init?: RequestInit) {
  const response = await request(server, pathname, init)
  if (!response.ok) throw new Error(`${init?.method ?? 'GET'} ${pathname} → ${response.status}: ${(await response.text()).slice(0, 500)}`)
  return (await response.json()).data
}

async function waitFor(check: () => Promise<boolean>, timeout: number, message: string | (() => Promise<string>)) {
  const deadline = Date.now() + timeout
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(typeof message === 'string' ? message : await message())
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

type ToolState = { status: string; error?: { message?: string }; content?: { type: string; text?: string }[] }
type MessageTime = { created?: number; streamed?: number; completed?: number }
type Message = { type: string; time?: MessageTime; error?: { message?: string }; finish?: string; outcome?: string; content?: { type: string; text?: string; name?: string; state?: ToolState }[] }

const key = (session: Session, turn: number) => `${session.id}#${turn}`

// 테스트는 사람 없이 돈다. 모델이 사용자에게 되묻는 question 도구를 쓰면 답을 기다리며 끝나지 않으므로 막는다.
const unattended = [{ action: 'question', resource: '*', effect: 'deny' }]

// fixture의 세션을 실제 서버에 만들고 각 턴의 사용자 질문을 보낸다. 질문마다 '모델 응답' 단계로 판정한다.
export async function seedSessions(input: { server: Server; fixture: Fixture; model: ModelRef; directory: string; step: Step; responses: Response[]; responseLimit: number }) {
  const { server, model, directory, step, responses } = input
  await mkdir(directory, { recursive: true })
  const location = `location%5Bdirectory%5D=${encodeURIComponent(directory)}`
  if (input.fixture.extensions) await checkExtensions(server, input.fixture.extensions, location, step)
  // 에이전트는 플러그인이 비동기로 올리고 서버는 기다려 주지 않으므로, 클라이언트인 테스트가 기다린다.
  await waitFor(
    async () => JSON.stringify(await data(server, `/api/agent?${location}`).catch(() => [])).includes('"build"'),
    120_000,
    '기본 에이전트(build)가 로드되지 않았습니다. 서버 로그를 확인하세요.',
  )
  const timeout = Number(process.env.SCENARIO_MODEL_TIMEOUT ?? 300) * 1000
  const answers: Answers = new Map()
  for (const session of input.fixture.sessions) {
    await data(server, '/api/session', { method: 'POST', body: JSON.stringify({ id: session.id, title: session.title, model, location: { directory }, permissions: unattended }) })
    for (const [index, turn] of session.turns.entries()) {
      await step(`모델 응답: ${session.title} ${index + 1}/${session.turns.length}`, async () => {
        const started = Date.now()
        const record: Response = { session: session.id, turn: index + 1, prompt: turn.user, passed: false, ms: 0 }
        responses.push(record)
        try {
          const idles = (await messages(server, session.id)).filter((m) => m.type === 'idle').length
          await data(server, `/api/session/${session.id}/prompt`, { method: 'POST', body: JSON.stringify({ text: turn.user }) })
          let list: Message[] = []
          await waitFor(async () => {
            list = await messages(server, session.id)
            if (list.filter((m) => m.type === 'idle').length > idles) return true
            // 셸·편집 승인처럼 사람이 답해야 하는 요청이 생기면 시간 초과까지 기다리지 않고 바로 실패로 판정한다.
            const pending: { action?: string; resources?: string[] }[] = await data(server, `/api/session/${session.id}/permission`).catch(() => [])
            if (pending.length) throw new Error(`모델이 사용자 승인을 기다립니다(${pending.map((r) => [r.action, ...(r.resources ?? [])].join(' ')).join(', ')})`)
            return false
          }, timeout, `${timeout / 1000}초 안에 응답이 끝나지 않았습니다`)
          const after = list.slice(list.findLastIndex((m) => m.type === 'user') + 1)
          const idle = after.findLast((m) => m.type === 'idle')
          const assistants = after.filter((m) => m.type === 'assistant')
          const errored = [...assistants, idle].find((m) => m?.error)
          const final = assistants.at(-1)
          const answer = assistants.flatMap((m) => m.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n').trim()
          Object.assign(record, { finish: final?.finish, answer })
          const problem = errored
            ? `오류: ${errored.error?.message ?? JSON.stringify(errored.error)}`
            : idle?.outcome !== 'succeeded'
              ? `실행 결과가 성공이 아닙니다(outcome: ${idle?.outcome ?? '없음'})`
              : !final
                ? '어시스턴트 응답이 없습니다'
                : final.finish !== 'stop'
                  ? `응답이 완료되지 않았습니다(finish: ${final.finish ?? '없음'})`
                  : !answer
                    ? '빈 응답입니다'
                    : undefined
          if (problem) throw new Error(problem)
          const toolProblem = checkTool(turn.tool, assistants, record)
          if (toolProblem) throw new Error(toolProblem)
          // 응답 시간에서 모델 자체의 지연(요청부터 마지막 토큰까지)을 빼고, 남은 서버·도구·클라이언트 처리 시간만 한도와 비교한다.
          const wall = Date.now() - started
          const modelMs = assistants.reduce((sum, m) => sum + Math.max(0, (m.time?.streamed ?? m.time?.completed ?? m.time?.created ?? 0) - (m.time?.created ?? 0)), 0)
          Object.assign(record, { modelMs, overheadMs: Math.max(0, wall - modelMs), limitMs: input.responseLimit })
          if (wall - modelMs > input.responseLimit)
            throw new Error(`응답 처리 시간 한도 초과: 전체 ${wall}ms - 모델 지연 ${modelMs}ms = ${wall - modelMs}ms > 한도 ${input.responseLimit}ms`)
          record.passed = true
          answers.set(key(session, index), answer)
        } catch (error) {
          record.error = error instanceof Error ? error.message : String(error)
          throw new Error(`${session.title} ${index + 1}번째 질문 "${turn.user}": ${record.error}`)
        } finally {
          record.ms = Date.now() - started
        }
      })
    }
  }
  return answers
}

// 모델이 지정한 도구를 실제로 호출해 성공했는지 메시지의 도구 기록으로 판정한다. 답변 문장은 도구 결과를 지어낼 수 있다.
function checkTool(expected: Fixture['sessions'][number]['turns'][number]['tool'], assistants: Message[], record: Response) {
  const calls = assistants.flatMap((m) => (m.content ?? []).filter((c) => c.type === 'tool' && c.name))
  record.tools = calls.map((c) => ({ name: c.name ?? '', status: c.state?.status ?? 'unknown', ...(c.state?.error && { error: c.state.error.message }) }))
  if (!expected) return
  const mine = calls.filter((c) => c.name === expected.name)
  if (!mine.length) return `모델이 ${expected.name} 도구를 호출하지 않았습니다(호출한 도구: ${calls.map((c) => c.name).join(', ') || '없음'})`
  const done = mine.filter((c) => c.state?.status === 'completed')
  if (!done.length) return `${expected.name} 도구 호출이 실패했습니다: ${mine.at(-1)?.state?.error?.message ?? mine.at(-1)?.state?.status}`
  const output = done.flatMap((c) => c.state?.content ?? []).map((c) => c.text ?? '').join('\n')
  if (expected.output && !output.includes(expected.output)) return `${expected.name} 도구 결과에 "${expected.output}"가 없습니다(결과: ${output.slice(0, 200)})`
}

// 선언한 MCP 서버가 연결되고 플러그인이 활성화됐는지 확인한다. 실패하면 서버가 알려 준 이유를 그대로 보고한다.
async function checkExtensions(server: Server, extensions: Extensions, location: string, step: Step) {
  for (const name of Object.keys(extensions.mcp ?? {}))
    await step(`확장 로드: MCP ${name}`, async () => {
      let last = '목록에 없음'
      await waitFor(async () => {
        const list: { name: string; status: { status: string; error?: string } }[] = await data(server, `/api/mcp?${location}`).catch(() => [])
        const found = list.find((s) => s.name === name)
        last = found?.status.status ?? '목록에 없음'
        if (found?.status.status === 'failed') throw new Error(`MCP 서버 ${name} 연결 실패: ${found.status.error}`)
        return found?.status.status === 'connected'
      }, 60_000, async () => `MCP 서버 ${name}가 60초 안에 연결되지 않았습니다(상태: ${last}). ${await reloadError(server)}`)
    })
  for (const entry of extensions.plugins ?? [])
    await step(`확장 로드: 플러그인 ${path.basename(entry)}`, async () => {
      await waitFor(async () => {
        const list: { id?: string; source: { type: string; path?: string; target?: string }; state: { status: string; error?: string } }[] =
          await data(server, `/api/plugin?${location}`).catch(() => [])
        const found = list.find((p) => (p.source.path ? path.basename(p.source.path) === path.basename(entry) : p.source.target === entry))
        if (found?.state.status === 'failed') throw new Error(`플러그인 ${path.basename(entry)} 로드 실패: ${found.state.error}`)
        return found?.state.status === 'active'
      }, 60_000, async () => `플러그인 ${path.basename(entry)}가 60초 안에 로드되지 않았습니다. ${await reloadError(server)}`)
    })
}

// 플러그인 하나가 로드에 실패하면 서버는 목록을 비운 채 이유를 로그에만 남긴다. 가장 최근 원인을 찾아 붙인다.
async function reloadError(server: Server) {
  if (!server.log) return ''
  const files = (await readdir(server.log).catch(() => [] as string[])).filter((file) => file.endsWith('.log'))
  const lines = (await Promise.all(files.map((file) => readFile(path.join(server.log ?? '', file), 'utf8').catch(() => ''))))
    .flatMap((text) => text.split('\n'))
    .filter((line) => line.includes('failed to reload plugins') || line.includes('level=ERROR') && line.includes('mcp'))
  const cause = lines.at(-1)?.match(/cause="(.*?)" [a-z.]+=/)?.[1] ?? lines.at(-1)
  return cause ? `서버 로그: ${cause.slice(0, 600)}` : '서버 로그에 원인이 없습니다.'
}

async function messages(server: Server, sessionID: string): Promise<Message[]> {
  return data(server, `/api/session/${sessionID}/message?order=asc&limit=200`)
}

// 시나리오가 기대하는 fixture 답변을 실제 모델 답 속 단어 하나로 바꾼다. 모델 답은 매번 달라 정확한 일치를 검사할 수 없다.
// 긴 답은 화면이 끝으로 스크롤되고 표·목록은 기호가 바뀌어 그려지므로, 마지막 줄에서 제목·질문에 없는 단어(2~12자)를 고른다.
export function expectedText(answers: Answers | undefined, session: Session, text: string) {
  if (!answers) return text
  const turn = session.turns.findIndex((t) => t.assistant === text)
  if (turn < 0) return text
  const answer = answers.get(key(session, turn))
  if (!answer) throw new Error(`${session.title} ${turn + 1}번째 질문의 모델 응답이 없습니다`)
  const known = `${session.title} ${session.turns[turn].user}`
  // 코드 블록은 앱마다 강조 표시 방식이 달라 글자가 그대로 보이지 않을 수 있으므로, 코드 블록 밖의 줄에서 먼저 고른다.
  let fenced = false
  const lines = answer.split('\n').map((raw) => {
    const fence = raw.trim().startsWith('```')
    if (fence) fenced = !fenced
    return { text: raw.replace(/[`*_#>|~]/g, ' ').trim(), prose: !fence && !fenced }
  }).filter((l) => l.text)
  const line = (lines.filter((l) => l.prose).at(-1) ?? lines.at(-1))?.text ?? answer.trim()
  const words = (line.match(/[\p{L}\p{N}]{2,12}/gu) ?? []).filter((word) => !known.includes(word))
  return words.sort((x, y) => [...y].length - [...x].length)[0] ?? [...line].slice(0, 24).join('').trim()
}
