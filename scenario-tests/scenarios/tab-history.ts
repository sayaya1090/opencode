import { defineScenario, NEGATIVE_TEXT } from '../lib/scenario.ts'

const release = {
  id: 'ses_release',
  title: '릴리스 준비',
  turns: [
    { user: '릴리스 노트 초안 써줘', assistant: '초안 작성 완료' },
    { user: '변경 사항이 몇 건이야?', assistant: '변경 사항 12건' },
  ],
}
const deploy = { id: 'ses_deploy', title: '배포 점검', turns: [{ user: '점검 결과를 알려줘', assistant: '빌드 42 통과' }] }
const logs = { id: 'ses_logs', title: '로그 점검', turns: [{ user: '점검 결과를 알려줘', assistant: '오류 로그 0건' }] }

export default defineScenario({
  description: '세 탭을 역순으로 돌아본 뒤 처음 세션으로 돌아오면 두 턴의 대화가 모두 보인다.',
  fixture: { sessions: [release, deploy, logs] },
  async run({ driver, step, negative }) {
    await step('여러 턴 대화 확인', async () => {
      await driver.expectConversation(release, '초안 작성 완료')
      await driver.expectConversation(release, '변경 사항 12건')
    })
    await step('세 번째 탭으로 이동', async () => {
      await driver.select(logs)
      await driver.expectConversation(logs, '오류 로그 0건')
    })
    await step('두 번째 탭으로 이동', async () => {
      await driver.select(deploy)
      await driver.expectConversation(deploy, '빌드 42 통과')
    })
    await step('첫 탭으로 돌아오기', async () => {
      await driver.select(release)
      await driver.expectConversation(release, '초안 작성 완료')
      await driver.expectConversation(release, negative ? NEGATIVE_TEXT : '변경 사항 12건')
    })
  },
})
