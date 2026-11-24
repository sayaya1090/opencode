import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { run, type Driver } from './scenarios/session-reopen.ts'

const target = process.argv[2] ?? 'all'
if (!['tui', 'web', 'desktop', 'all'].includes(target) || process.argv.slice(3).some(arg => arg !== '--negative')) throw new Error('사용법: bun run.ts [all|tui|web|desktop] [--negative]')
const source = path.resolve(process.env.OPENCODE_SOURCE ?? path.join(import.meta.dirname, '..'))
const output = path.resolve(process.env.SCENARIO_ARTIFACTS ?? path.join(import.meta.dirname, 'artifacts'))
await mkdir(output, { recursive: true })
const directory = await mkdtemp(path.join(output, 'session-reopen-'))
console.log(directory)
for (const env of target === 'all' ? ['tui', 'web', 'desktop'] : [target]) {
  const artifacts = path.join(directory, env)
  await mkdir(artifacts)
  const steps: string[] = []
  let stage = '환경 준비'
  let failure: string | undefined
  const execute = async (driver: Driver) => {
    await run(driver, async (name, action) => {
      stage = name
      await action()
      steps.push(name)
      console.log(`${env} ✓ ${name}`)
    }, process.argv.includes('--negative'))
    stage = '환경 정리'
  }
  try {
    if (env === 'tui') await (await import('./drivers/tui.ts')).withTui(source, artifacts, execute)
    else await (await import('./drivers/gui.ts')).withGui(env, source, artifacts, execute)
  } catch (error) {
    failure = error instanceof Error ? error.stack ?? error.message : String(error)
    console.error(`${env} ✗ ${stage}\n${failure}`)
    process.exitCode = 1
  } finally {
    await writeFile(path.join(artifacts, 'result.json'), JSON.stringify({ scenario: 'session-reopen', environment: env, passed: !failure, steps, ...(failure && { failedStep: stage, error: failure }) }, null, 2))
  }
}
