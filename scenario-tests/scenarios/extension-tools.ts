import path from 'node:path'
import { defineScenario, NEGATIVE_TEXT } from '../lib/scenario.ts'

const fixtures = path.join(import.meta.dirname, '../fixtures')

// 모델 모드에서 MCP 서버와 플러그인을 올리고, 모델이 각 도구를 실제로 호출해 기대한 결과를 받는지 확인한다.
const mcp = {
  id: 'ses_mcp_echo',
  title: 'MCP 도구',
  turns: [{ user: 'scenario_echo_echo 도구를 text "pong-42"로 호출하고 결과를 그대로 알려줘.', assistant: 'ECHO:pong-42', tool: { name: 'scenario_echo_echo', output: 'ECHO:pong-42', input: { text: 'pong-42' } } }],
}
const plugin = {
  id: 'ses_plugin_reverse',
  title: '플러그인 도구',
  turns: [{ user: 'scenario_reverse 도구를 text "abc"로 호출하고 결과를 그대로 알려줘.', assistant: 'cba', tool: { name: 'scenario_reverse', output: 'cba', input: { text: 'abc' } } }],
}

export default defineScenario({
  description: 'MCP 서버와 플러그인이 로드되고, 모델이 두 도구를 호출해 받은 결과가 각 세션에 보인다.',
  fixture: {
    sessions: [mcp, plugin],
    extensions: {
      mcp: { scenario_echo: { command: ['node', path.join(fixtures, 'echo-mcp.mjs')] } },
      plugins: [path.join(fixtures, 'echo-plugin.js')],
    },
  },
  async run({ driver, step, negative }) {
    await step('MCP 도구 결과 확인', () => driver.expectConversation(mcp, 'ECHO:pong-42'))
    await step('플러그인 도구 결과 확인', async () => {
      await driver.select(plugin)
      await driver.expectConversation(plugin, negative ? NEGATIVE_TEXT : 'cba')
    })
  },
})
