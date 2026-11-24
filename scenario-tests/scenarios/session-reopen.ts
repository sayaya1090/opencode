import { defineScenario, NEGATIVE_TEXT } from '../lib/scenario.ts'

const deploy = { id: 'ses_deploy', title: '배포 점검', turns: [{ user: '점검 결과를 알려줘', assistant: '빌드 42 통과' }] }
const logs = { id: 'ses_logs', title: '로그 점검', turns: [{ user: '점검 결과를 알려줘', assistant: '오류 로그 0건' }] }

export default defineScenario({
  description: '두 세션을 오간 뒤 처음 세션을 다시 열면 마지막 답변이 그대로 보인다.',
  fixture: { sessions: [deploy, logs] },
  async run({ driver, step, negative }) {
    await step('첫 세션 확인', () => driver.expectConversation(deploy, '빌드 42 통과'))
    await step('로그 세션으로 이동', async () => {
      await driver.select(logs)
      await driver.expectConversation(logs, '오류 로그 0건')
    })
    await step('세션 다시 열기', async () => {
      await driver.select(deploy)
      await driver.expectConversation(deploy, negative ? NEGATIVE_TEXT : '빌드 42 통과')
    })
  },
})
