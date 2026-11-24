// 시나리오 파일(scenarios/*.ts)과 환경별 드라이버(drivers/*.ts)가 공유하는 형식.

export type Turn = { user: string; assistant: string }
export type Session = { id: string; title: string; turns: Turn[] }
export type Fixture = { sessions: Session[] }

// 세 환경(TUI·웹·데스크톱)이 각자 구현하는 사용자 행동.
export type Driver = {
  // 탭에서 세션을 선택한다. fixture.sessions의 순서가 탭 순서다(최대 9개).
  select(session: Session): Promise<void>
  // 선택된 세션의 제목이 보이고, 대화 영역에 text가 정확히 한 번 표시되는지 확인한다.
  expectConversation(session: Session, text: string): Promise<void>
}

export type Step = (name: string, action: () => Promise<void>) => Promise<void>

export type Scenario = {
  description: string
  fixture: Fixture
  // negative가 true이면 마지막 확인에 NEGATIVE_TEXT를 기대해, 실패 보고가 그 단계를 가리키는지 확인한다.
  run(context: { driver: Driver; step: Step; negative: boolean }): Promise<void>
}

export const NEGATIVE_TEXT = '의도적으로 틀린 기대값'

export function defineScenario(scenario: Scenario) {
  return scenario
}

// 모의 서버가 돌려줄 세션 메시지. 시간순이며, 각 턴은 사용자 메시지와 완료된 어시스턴트 답변 한 쌍이다.
export function apiMessages(session: Session) {
  return session.turns.flatMap((turn, index) => {
    const user = `msg_${session.id}_${index}_user`
    const created = index * 10 + 1
    return [
      { id: user, type: 'user', text: turn.user, time: { created } },
      {
        id: `msg_${session.id}_${index}_assistant`,
        type: 'assistant',
        agent: 'build',
        model: { providerID: 'opencode', id: 'fixture' },
        metadata: { parentID: user },
        time: { created: created + 1, completed: created + 2 },
        finish: 'stop',
        content: [{ type: 'text', text: turn.assistant }],
      },
    ]
  })
}
