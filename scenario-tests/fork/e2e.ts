// 포크 로컬 패치(FORK.md)의 E2E. 빌드한 opencode 바이너리를 실제로 띄워 세 패치를 판정한다.
// 사용: OPENCODE_BIN=<빌드한 바이너리> bun scenario-tests/fork/e2e.ts [home-git-guard|compaction|mcp-secret ...]
// 모든 상태는 새 임시 폴더(HOME, XDG_*)에 두고 끝나면 지운다. 사용자의 서비스나 설정은 건드리지 않는다.
import { mkdtemp, mkdir, readdir, rm, writeFile, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

const bin = process.env.OPENCODE_BIN
if (!bin) throw new Error("OPENCODE_BIN에 빌드한 opencode 바이너리 경로를 지정하세요 (FORK.md 참고)")
const selected = process.argv.slice(2)
const failures: string[] = []
const check = (label: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`)
  if (!ok) failures.push(label)
}

// ---- 공용 도구 ----
const root = await mkdtemp(path.join(tmpdir(), "opencode-fork-e2e-"))
const env = (state: string, extra: Record<string, string> = {}) => ({
  PATH: "/usr/bin:/bin",
  HOME: path.join(state, "home"),
  XDG_CONFIG_HOME: path.join(state, "c"),
  XDG_DATA_HOME: path.join(state, "d"),
  XDG_STATE_HOME: path.join(state, "s"),
  XDG_CACHE_HOME: path.join(state, "k"),
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  ...extra,
})

async function exec(cmd: string[], options: { cwd: string; env: Record<string, string>; stdin?: string; timeout?: number }) {
  const proc = Bun.spawn(cmd, { cwd: options.cwd, env: options.env, stdin: options.stdin === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe" })
  if (options.stdin !== undefined) {
    proc.stdin!.write(options.stdin)
    proc.stdin!.end()
  }
  const timer = setTimeout(() => proc.kill("SIGKILL"), options.timeout ?? 120_000)
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  const code = await proc.exited
  clearTimeout(timer)
  return { code, output: out + err }
}

async function hasSnapshotRepo(dir: string): Promise<boolean> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isFile() && entry.name === "HEAD" && full.includes(`${path.sep}snapshot${path.sep}`)) return true
    if (entry.isDirectory() && (await hasSnapshotRepo(full))) return true
  }
  return false
}

async function git(cwd: string, ...args: string[]) {
  const result = await exec(["git", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, env: { PATH: "/usr/bin:/bin", HOME: cwd } })
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} 실패: ${result.output}`)
}

// OpenAI 호환 스트리밍 목 모델. 컴팩션 요청에는 템플릿 형식의 요약을, 나머지에는 REPRO_OK를 준다.
const SUMMARY = ["## Objective", "Answer prompts.", "## Requirements", "- none", "## Decisions", "- none", "## Work State", "### Completed", "- answered", "### Active", "- none", "### Blocked", "- none", "## Next Move", "- wait", "## Relevant Files", "- none", "## Important Context", "- none"].join("\n")
function mockModel(options: { usage: boolean }) {
  const calls: ("chat" | "compaction")[] = []
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = await request.text()
      const kind = body.includes("Do not continue the task or call tools") ? "compaction" : "chat"
      calls.push(kind)
      const chunk = (data: object) => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "mock", ...data })}\n\n`
      const text = kind === "compaction" ? SUMMARY : "REPRO_OK"
      const usage = options.usage ? chunk({ choices: [], usage: { prompt_tokens: Math.floor(body.length / 4), completion_tokens: 10, total_tokens: Math.floor(body.length / 4) + 10 } }) : ""
      const out = chunk({ choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] }) + chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) + usage + "data: [DONE]\n\n"
      return new Response(out, { headers: { "Content-Type": "text/event-stream" } })
    },
  })
  return { url: `http://127.0.0.1:${server.port}/v1`, calls, stop: () => server.stop(true) }
}

const providerConfig = (url: string, extra: object = {}) =>
  JSON.stringify({
    providers: { "scenario-mock": { name: "Mock", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: url }, models: { mock: { name: "Mock", limit: { context: 40_000, output: 4_000 } } } } },
    model: "scenario-mock/mock",
    ...extra,
  })

const runPrompt = (cwd: string, state: string, config: string, extraArgs: string[] = []) =>
  exec([bin, "run", "--standalone", ...extraArgs, "-m", "scenario-mock/mock", "say hi"], { cwd, env: env(state, { OPENCODE_CONFIG_CONTENT: config }) })

// ---- 1. 홈 git 가드: 홈이 저장소 루트면 스냅샷을 끄고, 하위 폴더와 명시 설정은 그대로 둔다 ----
async function homeGitGuard() {
  const model = mockModel({ usage: true })
  try {
    for (const [label, location, extra, expectRepo] of [
      ["홈 자체", "", {}, false],
      ["홈 하위 폴더", "proj", {}, true],
      ["홈 자체 + snapshots:true", "", { snapshots: true }, true],
    ] as const) {
      const state = await mkdtemp(path.join(root, "hgg-"))
      const home = path.join(state, "home")
      await mkdir(path.join(home, "proj"), { recursive: true })
      await writeFile(path.join(home, ".zshrc"), "x\n")
      await writeFile(path.join(home, "proj", "readme.md"), "hi\n")
      await git(home, "init", "-q")
      await git(home, "add", ".zshrc")
      await git(home, "commit", "-qm", "init")
      const result = await runPrompt(path.join(home, location), state, providerConfig(model.url, extra))
      const repo = await hasSnapshotRepo(path.join(state, "d"))
      check(`home-git-guard: ${label}`, result.code === 0 && result.output.includes("REPRO_OK") && repo === expectRepo, `exit=${result.code} snapshot_repo=${repo} (기대 ${expectRepo})`)
    }
  } finally {
    model.stop()
  }
}

// ---- 2. 컴팩션 실측 대기: usage를 주지 않는 게이트웨이에서 첫 컴팩션 뒤 추정만으로 다시 컴팩션하지 않는다 ----
async function compaction() {
  const model = mockModel({ usage: false })
  try {
    const state = await mkdtemp(path.join(root, "cmp-"))
    const project = path.join(state, "project")
    await mkdir(project, { recursive: true })
    // 40k 창의 임계값은 24k. 지시 파일만으로 추정치가 약 27k가 되게 한다.
    await writeFile(path.join(project, "AGENTS.md"), "# Project instructions\n\n" + "Project rule: keep answers short and precise for every request in this repository. ".repeat(1300))
    const counts: number[] = []
    let replies = true
    for (const args of [[], ["-c"], ["-c"]]) {
      const before = model.calls.filter((kind) => kind === "compaction").length
      const result = await runPrompt(project, state, providerConfig(model.url), args)
      replies &&= result.code === 0 && result.output.includes("REPRO_OK")
      counts.push(model.calls.filter((kind) => kind === "compaction").length - before)
    }
    check("compaction: usage 없는 게이트웨이에서 컴팩션 1/0/0", replies && counts.join("/") === "1/0/0", `실행별 컴팩션 ${counts.join("/")}, 응답 ${replies}`)
  } finally {
    model.stop()
  }
}

// ---- 3. MCP secret: {credential:NAME}을 저장소 값으로 치환, 교체·삭제 반영, CLI 오류 경로 ----
async function mcpSecret() {
  const expected = "good-key"
  const seen: string[] = []
  const mcp = Bun.serve({
    port: 0,
    async fetch(request) {
      const auth = request.headers.get("Authorization") ?? ""
      seen.push(auth)
      const ok = auth === `Bearer ${expected}`
      if (request.method === "DELETE") return Response.json({})
      if (request.method === "GET") return new Response(null, { status: ok ? 405 : 401 })
      if (!ok) return Response.json({ error: "invalid_token" }, { status: 401, headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' } })
      const message = (await request.json()) as { id?: number; method: string; params?: { protocolVersion?: string } }
      if (message.id === undefined) return new Response(null, { status: 202 })
      const result = message.method === "initialize" ? { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1" } } : message.method === "tools/list" ? { tools: [] } : {}
      return Response.json({ jsonrpc: "2.0", id: message.id, result })
    },
  })
  const state = await mkdtemp(path.join(root, "mcp-"))
  const work = path.join(state, "work")
  await mkdir(work, { recursive: true })
  const port = await new Promise<number>((resolve) => {
    const probe = Bun.serve({ port: 0, fetch: () => new Response() })
    const value = probe.port
    probe.stop(true)
    resolve(value)
  })
  const password = "fork-e2e"
  const config = JSON.stringify({ mcp: { servers: { demo: { type: "remote", url: `http://127.0.0.1:${mcp.port}/mcp`, oauth: false, headers: { Authorization: "Bearer {credential:demo}" } } } } })
  const serve = Bun.spawn([bin, "serve", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: work, env: env(state, { OPENCODE_PASSWORD: password, OPENCODE_CONFIG_CONTENT: config }), stdout: "ignore", stderr: "ignore" })
  const base = `http://127.0.0.1:${port}`
  const auth = { Authorization: `Basic ${btoa(`opencode:${password}`)}` }
  const status = async () => {
    const response = await fetch(`${base}/api/mcp?directory=${encodeURIComponent(work)}`, { headers: auth }).catch(() => undefined)
    const data = response?.ok ? ((await response.json()) as { data: { name: string; status: { status: string } }[] }).data : []
    return data.find((server) => server.name === "demo")?.status.status ?? "absent"
  }
  const waitStatus = async (want: string) => {
    for (let attempt = 0; attempt < 60; attempt++) {
      if ((await status()) === want) return want
      await Bun.sleep(500)
    }
    return status()
  }
  const cliState = path.join(state, "cli")
  await mkdir(path.join(cliState, "home"), { recursive: true })
  const cli = (args: string[], stdin?: string) => exec([bin, "mcp", "secret", ...args, "--server", base], { cwd: cliState, env: env(cliState, { OPENCODE_PASSWORD: password }), stdin })
  try {
    for (let attempt = 0; attempt < 60 && !(await fetch(`${base}/api/info`, { headers: auth }).then((r) => r.ok).catch(() => false)); attempt++) await Bun.sleep(500)

    check("mcp-secret 1) 키 없음 → 자리표시자 그대로, 401로 실패", (await waitStatus("failed")) === "failed" && seen.includes("Bearer {credential:demo}"))
    let result = await cli(["set", "demo"], `${expected}\n`)
    check("mcp-secret 2) 올바른 키 저장 → 연결", result.code === 0 && (await waitStatus("connected")) === "connected" && seen.includes(`Bearer ${expected}`), result.output.trim())
    for (const path_ of ["api/config", "api/mcp"]) {
      const text = await fetch(`${base}/${path_}?directory=${encodeURIComponent(work)}`, { headers: auth }).then((r) => r.text())
      check(`mcp-secret    /${path_} 응답에 비밀값 노출 없음`, !text.includes(expected))
    }
    result = await cli(["set", "demo"], "wrong-key\n")
    check("mcp-secret 3) 틀린 키로 교체 → 실패", result.code === 0 && (await waitStatus("failed")) === "failed" && seen.includes("Bearer wrong-key"))
    result = await cli(["set", "demo"], `${expected}\n`)
    check("mcp-secret 4) 올바른 키로 복구 → 연결", result.code === 0 && (await waitStatus("connected")) === "connected")
    result = await cli(["list"])
    check("mcp-secret    list에 이름만 표시", result.code === 0 && result.output.includes("demo") && !result.output.includes(expected), result.output.trim())
    result = await cli(["remove", "demo"])
    check("mcp-secret 5) 삭제 → 다시 실패", result.code === 0 && (await waitStatus("failed")) === "failed")

    result = await cli(["set", "bad name"], "x\n")
    check("mcp-secret CLI: 잘못된 이름은 exit 1", result.code === 1 && result.output.includes("Give a secret name"), result.output.trim())
    result = await cli(["remove", "nope"])
    check("mcp-secret CLI: 없는 이름 삭제는 exit 1", result.code === 1 && result.output.includes("No MCP secret named nope"), result.output.trim())
    result = await cli(["set", "empty"], "\n")
    check("mcp-secret CLI: 빈 값은 exit 1", result.code === 1 && result.output.includes("The secret is empty"), result.output.trim())
    result = await cli(["set"], "x\n")
    check("mcp-secret CLI: 이름 없이 set은 exit 1", result.code === 1 && result.output.includes("Give a secret name"), result.output.trim())
    result = await exec([bin, "mcp", "secret", "list", "--server", "http://127.0.0.1:1"], { cwd: cliState, env: env(cliState, { OPENCODE_PASSWORD: password }), timeout: 60_000 })
    check("mcp-secret CLI: 서버에 연결할 수 없으면 exit 1", result.code === 1 && result.output.includes("Could not reach server"), result.output.trim().split("\n").at(-1))
  } finally {
    serve.kill("SIGTERM")
    await serve.exited
    mcp.stop(true)
  }
}

const suites: Record<string, () => Promise<void>> = { "home-git-guard": homeGitGuard, compaction, "mcp-secret": mcpSecret }
try {
  for (const [name, suite] of Object.entries(suites)) if (!selected.length || selected.includes(name)) await suite()
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log(failures.length ? `\n실패 ${failures.length}건` : "\n모두 통과")
process.exit(failures.length ? 1 : 0)
