export const sessions = [
  { id: 'ses_deploy', title: '배포 점검', answer: '빌드 42 통과' },
  { id: 'ses_logs', title: '로그 점검', answer: '오류 로그 0건' },
]

export type Session = (typeof sessions)[number]
export type Driver = {
  select(session: Session): Promise<void>
  expectConversation(session: Session, answer: string): Promise<void>
}

export async function run(driver: Driver, step: (name: string, action: () => Promise<void>) => Promise<void>, negative = false) {
  const [deploy, logs] = sessions
  await step('첫 세션 확인', () => driver.expectConversation(deploy, deploy.answer))
  await step('로그 세션으로 이동', async () => {
    await driver.select(logs)
    await driver.expectConversation(logs, logs.answer)
  })
  await step('세션 다시 열기', async () => {
    await driver.select(deploy)
    await driver.expectConversation(deploy, negative ? '의도적으로 틀린 기대값' : deploy.answer)
  })
}

export function messages(session: Session) {
  const userID = `msg_${session.id}_user`
  return [
    { id: userID, type: 'user', text: '점검 결과를 알려줘', time: { created: 1 } },
    { id: `msg_${session.id}_assistant`, type: 'assistant', agent: 'build', model: { providerID: 'opencode', id: 'fixture' }, metadata: { parentID: userID }, time: { created: 2, completed: 3 }, finish: 'stop', content: [{ type: 'text', text: session.answer }] },
  ] as const
}
