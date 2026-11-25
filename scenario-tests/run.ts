import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Driver, Scenario, Step } from './lib/scenario.ts'
import { parseModel, seedSessions, type Answers, type ModelMode, type Response, type Server } from './lib/model.ts'
import { MOCK_MODEL, MOCK_PROVIDER, startMockModel, type MockCall } from './lib/mock-model.ts'
import { findExposure, limits, type Timing } from './lib/checks.ts'

const environments = ['tui', 'web', 'desktop']
const usage = '사용법: ./test.sh [all|tui|web|desktop] [시나리오 이름...] [--negative] [--model mock|provider/model]'
const args = process.argv.slice(2)
const negative = args.includes('--negative')
const modelAt = args.indexOf('--model')
const modelName = modelAt >= 0 ? args[modelAt + 1] : undefined
if (modelAt >= 0 && (!modelName || modelName.startsWith('--'))) throw new Error(usage)
const mock = modelName === 'mock'
const model = mock ? { providerID: MOCK_PROVIDER, id: MOCK_MODEL } : modelName ? parseModel(modelName) : undefined
const [target = 'all', ...names] = args.filter((arg, index) => arg !== '--negative' && !(modelAt >= 0 && (index === modelAt || index === modelAt + 1)))
if (![...environments, 'all'].includes(target)) throw new Error(usage)
const scenarios = path.join(import.meta.dirname, 'scenarios')
const available = (await readdir(scenarios)).filter(file => file.endsWith('.ts')).map(file => file.slice(0, -3)).sort()
const unknown = names.filter(name => !available.includes(name))
if (unknown.length) throw new Error(`알 수 없는 시나리오: ${unknown.join(', ')}\n사용 가능: ${available.join(', ')}\n${usage}`)
const source = path.resolve(process.env.OPENCODE_SOURCE ?? path.join(import.meta.dirname, '..'))
const output = path.resolve(process.env.SCENARIO_ARTIFACTS ?? path.join(import.meta.dirname, 'artifacts'))
await mkdir(output, { recursive: true })
const directory = await mkdtemp(path.join(output, 'run-'))
console.log(directory)

// 드라이버가 Playwright의 ESM 로더를 등록하면 그 뒤의 .ts import는 CommonJS로 해석되므로, 시나리오는 실행 전에 모두 불러 둔다.
const selected: [string, Scenario][] = []
for (const name of names.length ? names : available) selected.push([name, (await import(pathToFileURL(path.join(scenarios, `${name}.ts`)).href)).default])

for (const [name, scenario] of selected) {
  for (const env of target === 'all' ? environments : [target]) {
    const artifacts = path.join(directory, name, env)
    await mkdir(artifacts, { recursive: true })
    const steps: string[] = []
    const timings: Timing[] = []
    const responses: Response[] = []
    const limit = limits(scenario.limits)
    let answers: Answers | undefined
    let driver: Driver | undefined
    let mockCalls: MockCall[] | undefined
    let stage = '환경 준비'
    let failure: string | undefined
    let stack: string | undefined
    // 화면에 보여도 되는 문구: 시나리오가 정의한 제목·질문·답변과, 실제 모델 모드라면 모델이 실제로 한 답.
    const intended = () => [
      ...scenario.fixture.sessions.flatMap((s) => [s.title, ...s.turns.flatMap((t) => [t.user, t.assistant])]),
      ...[...(answers?.values() ?? [])].flatMap((a) => a.split('\n').flatMap((line) => [line, line.replace(/[`*_#>|~]/g, ' ').trim()])),
    ]
    const step: Step = async (stepName, action) => {
      stage = stepName
      const started = Date.now()
      await action()
      const ms = Date.now() - started
      // 모델 응답 단계는 모델 지연을 뺀 시간으로 seedSessions가, 확장 로드는 자체 대기 한도로 판정한다. 나머지 화면 단계는 여기서 본다.
      const screen = !stepName.startsWith('모델 응답') && !stepName.startsWith('확장 로드')
      timings.push({ step: stepName, ms, ...(screen && { limit: limit.step }), ...(responses.at(-1) && stepName.startsWith('모델 응답') && { modelMs: responses.at(-1)?.modelMs, overheadMs: responses.at(-1)?.overheadMs, limit: limit.response }) })
      if (screen && ms > limit.step) throw new Error(`시간 한도 초과: ${stepName} ${ms}ms > 한도 ${limit.step}ms`)
      if (screen && driver) {
        const found = findExposure(await driver.screen(), intended(), scenario.allow)
        if (found.length) throw new Error(`의도하지 않은 정보가 화면에 보입니다:\n${found.map((f) => `- [${f.rule}] ${f.line}`).join('\n')}`)
      }
      steps.push(stepName)
      console.log(`${name} / ${env} ✓ ${stepName} (${ms}ms)`)
    }
    const execute = async (current: Driver) => {
      driver = current
      await scenario.run({ driver: current, negative, step })
      stage = '환경 정리'
    }
    // 모델 모드: 드라이버가 실제 서버를 준비하면, 화면을 열기 전에 fixture의 질문을 모델에 보내고 응답을 판정한다.
    const mode: ModelMode | undefined = model && {
      model,
      seed: async (server: Server, work: string) => {
        answers = await seedSessions({ server, fixture: scenario.fixture, model, directory: work, step, responses, responseLimit: limit.response })
        // 목 모델의 답은 fixture와 같으므로, 화면 확인은 fixture 문구를 그대로 기대한다.
        return mock ? undefined : answers
      },
    }
    const mockModel = mock ? await startMockModel(scenario.fixture) : undefined
    if (mockModel) {
      process.env.SCENARIO_MOCK_URL = mockModel.url
      mockCalls = mockModel.calls
    }
    try {
      if (env === 'tui') await (await import('./drivers/tui.ts')).withTui(source, artifacts, scenario.fixture, execute, mode)
      else await (await import('./drivers/gui.ts')).withGui(env, source, artifacts, scenario.fixture, execute, mode)
    } catch (error) {
      // Bun은 메시지에 따라 stack 첫 줄에 메시지를 넣지 않는 경우가 있어, 메시지와 stack을 따로 남긴다.
      failure = error instanceof Error ? error.message || String(error) : String(error)
      stack = error instanceof Error ? error.stack : undefined
      console.error(`${name} / ${env} ✗ ${stage}\n${failure}\n${stack ?? ''}`)
      process.exitCode = 1
    } finally {
      delete process.env.SCENARIO_MOCK_URL
      await mockModel?.stop()
      await writeFile(path.join(artifacts, 'result.json'), JSON.stringify({ scenario: name, environment: env, ...(modelName && { model: modelName }), passed: !failure, steps, timings, limits: limit, ...(model && { responses }), ...(mockCalls && { mockCalls }), ...(failure && { failedStep: stage, error: failure, stack }) }, null, 2))
    }
  }
}

// 모든 결과를 기록했다. 실제 서버 모드에서 테스트 픽스처가 남긴 연결 재시도 같은 핸들이 프로세스를 붙잡지 않도록 명시적으로 종료한다.
process.exit(process.exitCode ?? 0)
