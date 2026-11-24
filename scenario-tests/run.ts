import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Driver, Scenario } from './lib/scenario.ts'

const environments = ['tui', 'web', 'desktop']
const usage = '사용법: ./test.sh [all|tui|web|desktop] [시나리오 이름...] [--negative]'
const negative = process.argv.includes('--negative')
const [target = 'all', ...names] = process.argv.slice(2).filter(arg => arg !== '--negative')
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
    let stage = '환경 준비'
    let failure: string | undefined
    const execute = async (driver: Driver) => {
      await scenario.run({
        driver,
        negative,
        step: async (step, action) => {
          stage = step
          await action()
          steps.push(step)
          console.log(`${name} / ${env} ✓ ${step}`)
        },
      })
      stage = '환경 정리'
    }
    try {
      if (env === 'tui') await (await import('./drivers/tui.ts')).withTui(source, artifacts, scenario.fixture, execute)
      else await (await import('./drivers/gui.ts')).withGui(env, source, artifacts, scenario.fixture, execute)
    } catch (error) {
      failure = error instanceof Error ? error.stack ?? error.message : String(error)
      console.error(`${name} / ${env} ✗ ${stage}\n${failure}`)
      process.exitCode = 1
    } finally {
      await writeFile(path.join(artifacts, 'result.json'), JSON.stringify({ scenario: name, environment: env, passed: !failure, steps, ...(failure && { failedStep: stage, error: failure }) }, null, 2))
    }
  }
}
