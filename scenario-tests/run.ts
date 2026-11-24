import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Driver, Scenario, Step } from './lib/scenario.ts'
import { parseModel, seedSessions, type ModelMode, type Response, type Server } from './lib/model.ts'

const environments = ['tui', 'web', 'desktop']
const usage = '사용법: ./test.sh [all|tui|web|desktop] [시나리오 이름...] [--negative] [--model provider/model]'
const args = process.argv.slice(2)
const negative = args.includes('--negative')
const modelAt = args.indexOf('--model')
const modelName = modelAt >= 0 ? args[modelAt + 1] : undefined
if (modelAt >= 0 && (!modelName || modelName.startsWith('--'))) throw new Error(usage)
const model = modelName ? parseModel(modelName) : undefined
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
    const responses: Response[] = []
    let stage = '환경 준비'
    let failure: string | undefined
    let stack: string | undefined
    const step: Step = async (stepName, action) => {
      stage = stepName
      await action()
      steps.push(stepName)
      console.log(`${name} / ${env} ✓ ${stepName}`)
    }
    const execute = async (driver: Driver) => {
      await scenario.run({ driver, negative, step })
      stage = '환경 정리'
    }
    // 모델 모드: 드라이버가 실제 서버를 준비하면, 화면을 열기 전에 fixture의 질문을 모델에 보내고 응답을 판정한다.
    const mode: ModelMode | undefined = model && {
      model,
      seed: (server: Server, work: string) => seedSessions({ server, fixture: scenario.fixture, model, directory: work, step, responses }),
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
      await writeFile(path.join(artifacts, 'result.json'), JSON.stringify({ scenario: name, environment: env, ...(modelName && { model: modelName }), passed: !failure, steps, ...(model && { responses }), ...(failure && { failedStep: stage, error: failure, stack }) }, null, 2))
    }
  }
}

// 모든 결과를 기록했다. 실제 서버 모드에서 테스트 픽스처가 남긴 연결 재시도 같은 핸들이 프로세스를 붙잡지 않도록 명시적으로 종료한다.
process.exit(process.exitCode ?? 0)
