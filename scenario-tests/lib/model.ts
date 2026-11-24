// 모델 모드: 실제 OpenCode 서버에 시나리오의 사용자 질문을 보내고, 응답이 정상인지 판정한다.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, open } from 'node:fs/promises'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Fixture, Session, Step } from './scenario.ts'

export type ModelRef = { providerID: string; id: string }
export type Server = { url: string; password: string }
export type Answers = Map<string, string>
export type ModelMode = { model: ModelRef; seed(server: Server, directory: string): Promise<Answers> }
export type Response = { session: string; turn: number; prompt: string; passed: boolean; ms: number; finish?: string; answer?: string; error?: string }

export function parseModel(value: string): ModelRef {
  const slash = value.indexOf('/')
  if (slash <= 0 || slash === value.length - 1) throw new Error(`--model은 provider/model 형식이어야 합니다: ${value}`)
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) }
}

// 사용자 설정 전체를 넘기면 로드할 수 없는 로컬 플러그인 때문에 기본 에이전트까지 빠질 수 있어, 모델 제공자 정의만 넘긴다.
export function configContent() {
  const file = process.env.SCENARIO_MODEL_CONFIG ?? path.join(os.homedir(), '.config/opencode/opencode.jsonc')
  const result = spawnSync('bun', ['-e', 'const c = (await import(process.env.SCENARIO_CONFIG_FILE)).default; console.log(JSON.stringify({ providers: c.providers ?? {} }))'], {
    encoding: 'utf8',
    env: { ...process.env, SCENARIO_CONFIG_FILE: file },
  })
  if (result.status !== 0) throw new Error(`모델 제공자 설정을 읽지 못했습니다: ${file}\n${result.stderr}`)
  return result.stdout.trim()
}

// 서버가 테스트 위치에서 프로젝트 설정(.opencode, CLAUDE.md)을 읽지 않게 하고, 제공자 정의만 넣는다.
export function serverEnv() {
  return { OPENCODE_CONFIG_CONTENT: configContent(), OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1' }
}

export async function freePort() {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve))
  const port = (probe.address() as { port: number }).port
  await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())))
  return port
}

// 소스의 CLI로 격리된 opencode serve를 띄운다. 로그는 root/server.log에 남는다.
export async function startServer(source: string, root: string) {
  for (const dir of ['config', 'state', 'data', 'cache']) await mkdir(path.join(root, dir), { recursive: true })
  const port = await freePort()
  const server = { url: `http://127.0.0.1:${port}`, password: randomBytes(18).toString('base64url') }
  const log = await open(path.join(root, 'server.log'), 'w')
  const child = spawn('bun', ['run', '--define=OPENCODE_VERSION=process.env.OPENCODE_VERSION', 'src/index.ts', 'serve', '--hostname', '127.0.0.1', '--port', String(port)], {
    cwd: path.join(source, 'packages/cli'),
    detached: true,
    stdio: ['ignore', log.fd, log.fd],
    env: {
      ...process.env,
      ...serverEnv(),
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

async function waitFor(check: () => Promise<boolean>, timeout: number, message: string) {
  const deadline = Date.now() + timeout
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(message)
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}

type Message = { type: string; error?: { message?: string }; finish?: string; outcome?: string; content?: { type: string; text?: string }[] }

const key = (session: Session, turn: number) => `${session.id}#${turn}`

// 테스트는 사람 없이 돈다. 모델이 사용자에게 되묻는 question 도구를 쓰면 답을 기다리며 끝나지 않으므로 막는다.
const unattended = [{ action: 'question', resource: '*', effect: 'deny' }]

// fixture의 세션을 실제 서버에 만들고 각 턴의 사용자 질문을 보낸다. 질문마다 '모델 응답' 단계로 판정한다.
export async function seedSessions(input: { server: Server; fixture: Fixture; model: ModelRef; directory: string; step: Step; responses: Response[] }) {
  const { server, model, directory, step, responses } = input
  await mkdir(directory, { recursive: true })
  const location = `location%5Bdirectory%5D=${encodeURIComponent(directory)}`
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
  const line = answer.split('\n').map((l) => l.replace(/[`*_#>|~]/g, ' ').trim()).filter(Boolean).at(-1) ?? answer.trim()
  const words = (line.match(/[\p{L}\p{N}]{2,12}/gu) ?? []).filter((word) => !known.includes(word))
  return words.sort((x, y) => [...y].length - [...x].length)[0] ?? [...line].slice(0, 24).join('').trim()
}
