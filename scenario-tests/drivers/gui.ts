import { createRequire } from 'node:module'
import { open, readFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:net'
import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import { apiMessages, type Driver, type Fixture } from '../lib/scenario.ts'
import { expectedText, installPlugins, serverEnv, startServer, type Answers, type ModelMode } from '../lib/model.ts'

export async function withGui(target: string, source: string, artifacts: string, fixture: Fixture, execute: (driver: Driver) => Promise<void>, mode?: ModelMode) {
  const sessions = fixture.sessions
  const work = path.join(artifacts, 'work')
  // 모델 모드에서 웹은 테스트가 띄운 실제 서버에, 데스크톱은 앱이 띄우는 사이드카 서버에 연결한다.
  const real = mode && target !== 'desktop' ? await startServer(source, path.join(artifacts, 'server'), fixture.extensions) : undefined
  let answers: Answers | undefined
  const app = path.join(source, 'packages/app')
  const require = createRequire(path.join(app, 'package.json'))
  const { chromium, expect } = require('@playwright/test')
  const desktop = target === 'desktop'
  const profile = path.join(artifacts, 'profile')
  await mkdir(profile)
  const log = await open(path.join(artifacts, 'app.log'), 'w')
  const probe = createServer()
  await new Promise<void>((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise<void>((resolve, reject) => probe.close(error => error ? reject(error) : resolve()))
  const origin = `http://127.0.0.1:${port}`
  if (desktop) {
    const userData = path.join(profile, 'desktop')
    await mkdir(userData, { recursive: true })
    await writeFile(path.join(userData, 'opencode.settings'), JSON.stringify({ firstLaunchOnboardingComplete: true }))
    if (mode) await installPlugins(path.join(profile, 'config'), fixture.extensions)
    const config = path.join(profile, 'config/opencode')
    await mkdir(config, { recursive: true })
    await writeFile(path.join(config, 'service-local.json'), JSON.stringify({ hostname: '127.0.0.1', port }))
  }
  const child = spawn('bun', desktop ? ['run', 'dev:desktop'] : ['run', 'dev', '--host', '127.0.0.1', '--strictPort', '--port', String(port)], {
    cwd: desktop ? source : app, detached: true, stdio: ['ignore', log.fd, log.fd],
    env: { ...process.env, ...(real ? { VITE_OPENCODE_SERVER_HOST: '127.0.0.1', VITE_OPENCODE_SERVER_PORT: new URL(real.server.url).port } : { VITE_OPENCODE_TEST_FIXTURES: '1', VITE_OPENCODE_SERVER_HOST: '127.0.0.1', VITE_OPENCODE_SERVER_PORT: '4096' }), ...(mode ? serverEnv(fixture.extensions) : {}), OPENCODE_DESKTOP_TEST_ROOT: profile, XDG_CONFIG_HOME: path.join(profile,'config'), XDG_STATE_HOME: path.join(profile,'state'), XDG_DATA_HOME: path.join(profile,'data'), XDG_CACHE_HOME: path.join(profile,'cache'), OPENCODE_DESKTOP_ISOLATED_SERVER: '0', OPENCODE_DESKTOP_REMOTE_DEBUGGING_PORT: '0' },
  })
  let launchError: Error | undefined
  child.on('error', error => { launchError = error })
  let browser, page
  let passed = false
  try {
    let endpoint = origin
    await expect.poll(async () => {
      if (launchError || child.exitCode !== null || child.signalCode) throw launchError ?? new Error(`앱 종료: ${child.exitCode ?? child.signalCode}. app.log 확인`)
      if (desktop) {
        const active = await readFile(path.join(profile, 'session/DevToolsActivePort'), 'utf8').catch(() => '')
        if (!active) return false
        endpoint = `http://127.0.0.1:${Number(active.split('\n')[0])}`
      }
      return fetch(endpoint + (desktop ? '/json/version' : '/'), {signal: AbortSignal.timeout(1500)}).then(r => r.ok, () => false)
    }, {timeout: 180000}).toBe(true)
    browser = desktop ? await chromium.connectOverCDP(endpoint, { noDefaults: true }) : await chromium.launch()
    if (desktop) {
      const context = browser.contexts()[0]
      await expect.poll(async () => {
        for (const candidate of context.pages()) {
          if (await candidate.evaluate(() => typeof window.electron?.windowID === 'string').catch(() => false)) { page = candidate; return true }
        }
        return false
      }, {timeout: 60000}).toBe(true)
    } else {
      page = await browser.newPage({baseURL: origin, serviceWorkers: 'block'})
    }
    const { esm, transform } = createRequire(require.resolve('@playwright/test'))('playwright/lib/common')
    await esm.registerESMLoader()
    const { mockWorkspace } = await transform.requireOrImport(path.join(app, 'e2e/utils/workspace.ts'))
    const { sessionHref, SERVER, seed } = await transform.requireOrImport(path.join(app, 'e2e/utils/app.ts'))
    const key = desktop ? 'sidecar' : real ? real.server.url : SERVER
    const server = desktop ? origin : real ? real.server.url : SERVER
    if (desktop) {
      const registration = path.join(profile, 'state/opencode/service-local.json')
      await expect.poll(async () => {
        const contents = await readFile(registration, 'utf8').catch(() => '')
        return contents ? JSON.parse(contents).url : undefined
      }, { timeout: 60000 }).toBe(origin)
      // 모델 모드에서는 앱이 띄운 사이드카 서버에 시나리오 세션을 만든다. 비밀번호는 서비스 등록 파일에 있다.
      if (mode) answers = await mode.seed({ url: origin, password: JSON.parse(await readFile(registration, 'utf8')).password, log: path.join(profile, 'data/opencode/log') }, work)
    }
    if (real && mode) answers = await mode.seed(real.server, work)
    if (!mode) {
      await mockWorkspace(page, {name: 'Scenario', server, sessions: sessions.map(({id,title}) => ({id,title})), pageMessages: (id: string) => ({items: sessions.filter(s => s.id === id).flatMap(s => apiMessages(s))})})
      if (desktop) {
        await page.route(`${server}/api/experimental/migration/v1`, route =>
          route.fulfill({ json: { status: 'completed' } }),
        )
      }
    }
    const first = sessionHref(sessions[0].id, key)
    if (desktop) {
      const id = await page.evaluate(() => window.electron.windowID)
      const db = new DatabaseSync(path.join(profile, 'desktop/drafts.sqlite'))
      try {
        db.prepare('INSERT OR REPLACE INTO state (name,key,value,updated_at) VALUES (?,?,?,?)').run(`opencode.window.${id}.dat`, 'tabs', JSON.stringify(sessions.map(s => ({type:'session',server:key,sessionId:s.id}))), Date.now())
      } finally { db.close() }
      await page.evaluate(([id,first]) => localStorage.setItem(`opencode.desktop.window.${id}.last-active-url`,first), [id,first])
      await page.reload()
      // 마지막 활성 URL이 복원되면 첫 탭은 이미 선택돼 있다. 활성 탭을 다시 누르면 시작 오버레이가 사라질 때까지 클릭이 막힐 수 있다.
      await page.bringToFront()
      const firstTab = page.locator(`[data-titlebar-tab-link][href="${first}"]:visible`)
      await expect(firstTab).toHaveCount(1, { timeout: 30000 })
      if (await firstTab.getAttribute('aria-current') !== 'page') await firstTab.click()
    } else if (real) {
      await seed(page, { tabs: sessions.map(s => ({ session: s.id, server: real.server.url })) })
      // 웹 앱은 처음 연 주소의 auth_token으로 실제 서버의 비밀번호를 받는다.
      await page.goto(`${first}?auth_token=${encodeURIComponent(Buffer.from(`opencode:${real.server.password}`).toString('base64'))}`)
    } else await page.goto(first)
    await execute({
      // 가려진 Electron 창은 프레임을 멈춰 Playwright의 안정성 확인이 끝나지 않는다. 조작 전에 창을 앞으로 가져온다.
      async select(session) { if (desktop) await page.bringToFront(); await page.locator(`[data-titlebar-tab-link][href="${sessionHref(session.id,key)}"]:visible`).click() },
      async screen() { return page.locator('body').innerText() },
      async expectConversation(session, answer) {
        await expect(page.getByRole('heading', {name:session.title,exact:true})).toBeVisible({timeout:30000})
        const timeline = page.locator('[data-timeline-virtual-content]:visible')
        // 실제 모델의 답은 매번 달라, 응답 첫 줄 일부가 화면에 보이는지만 확인한다.
        if (answers) return await expect(timeline.getByText(expectedText(answers, session, answer)).first()).toBeVisible({timeout:30000})
        const text = timeline.getByText(answer,{exact:true})
        await expect(text).toHaveCount(1,{timeout:10000})
        await expect(text).toBeVisible()
      },
    })
    // 성공한 실행의 앱 프로필(Electron 캐시 포함)은 크기가 크므로 남기지 않는다. 실패하면 조사용으로 남긴다.
    passed = true
  } catch (error) {
    if (page) await page.screenshot({path:path.join(artifacts,'failure.png'),timeout:5000}).catch(() => {})
    throw error
  } finally {
    try { await browser?.close() } finally {
      const exited = child.exitCode !== null || child.signalCode ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve))
      if (child.pid) { try { process.kill(-child.pid,'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error } }
      await exited
      // 데스크톱 앱이 띄운 백그라운드 서비스는 자기 프로세스 그룹에서 돌아 앱과 함께 종료되지 않는다. 이 실행이 지정한 포트의 소유자를 종료한다.
      if (desktop) stopListeners(port)
      await log.close()
      await real?.stop()
      // 종료 중인 Electron 도우미 프로세스가 잠시 더 쓸 수 있어 재시도한다. 프로필 정리는 부가 작업이라 실패해도 결과를 바꾸지 않는다.
      if (passed) await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch(error => console.warn(`프로필을 지우지 못했습니다: ${profile}\n${error}`))
    }
  }
}

function stopListeners(port: number) {
  // 리스너가 없으면 lsof는 종료 코드 1로 빈 출력을 낸다.
  const output = spawnSync('lsof', ['-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout
  for (const pid of output.split('\n').filter(Boolean).map(Number)) {
    try { process.kill(-pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
}
