// 목 모델: OpenAI 호환 /chat/completions를 흉내 내, 시나리오 fixture의 질문에 정해진 답과 도구 호출을 돌려준다.
// 실제 모델 대신 쓰면 응답 내용과 지연이 매번 같아 화면·시간 검증을 흔들림 없이 판정할 수 있다.
import { createServer, type IncomingMessage } from 'node:http'
import type { Fixture, Turn } from './scenario.ts'

export const MOCK_PROVIDER = 'scenario-mock'
export const MOCK_MODEL = 'mock'

type ChatMessage = { role: string; content?: unknown }
type ChatRequest = { messages?: ChatMessage[]; tools?: { function?: { name?: string } }[] }
export type MockCall = { prompt: string; reply: string; tool?: string; matched: boolean }

const text = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (part && typeof part === 'object' && 'text' in part ? String(part.text) : '')).join('')
      : ''

async function read(request: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

export async function startMockModel(fixture: Fixture) {
  // seedSessions는 fixture 순서대로 질문을 하나씩 보내고 끝날 때까지 기다리므로, 순서로 질문을 구분한다.
  // 같은 질문이 여러 세션에 있어도(session-reopen) 각자의 답을 돌려줄 수 있다.
  const turns: Turn[] = fixture.sessions.flatMap((session) => session.turns)
  let cursor = 0
  const delay = Number(process.env.SCENARIO_MOCK_DELAY_MS ?? 0)
  const calls: MockCall[] = []
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) return void response.writeHead(404).end()
    const body: ChatRequest = JSON.parse(await read(request))
    const messages = body.messages ?? []
    const lastUser = messages.findLastIndex((m) => m.role === 'user')
    const prompt = text(messages[lastUser]?.content).trim()
    const agent = (body.tools ?? []).length > 0
    const turn = agent ? turns[cursor] : undefined
    const matched = !!turn && prompt.includes(turn.user)
    const toolDone = messages.slice(lastUser + 1).some((m) => m.role === 'tool')
    const tool = matched && turn?.tool && !toolDone ? turn.tool : undefined
    // 도구 없는 요청(제목 생성 등)이나 순서에 맞지 않는 질문에는 짧은 고정 답을 준다. 어느 쪽이든 기록해 둔다.
    const reply = tool ? '' : matched && turn ? turn.assistant : 'OK'
    if (matched && !tool) cursor += 1
    calls.push({ prompt: prompt.slice(0, 200), reply, ...(tool && { tool: tool.name }), matched })
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const send = (event: object) =>
      response.write(`data: ${JSON.stringify({ id: `chatcmpl-mock-${calls.length}`, object: 'chat.completion.chunk', created: 0, model: MOCK_MODEL, ...event })}\n\n`)
    if (tool) {
      send({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call_mock_${calls.length}`, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.input ?? {}) } }] }, finish_reason: null }] })
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
    } else {
      send({ choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null }] })
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    }
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
    response.end('data: [DONE]\n\n')
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  return {
    url: `http://127.0.0.1:${port}/v1`,
    calls,
    stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}

// 서버 설정에 넣을 목 제공자 정의.
export function mockProvider(url: string) {
  return {
    [MOCK_PROVIDER]: {
      name: 'Scenario Mock',
      package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: url },
      models: { [MOCK_MODEL]: { name: 'Scenario Mock' } },
    },
  }
}
