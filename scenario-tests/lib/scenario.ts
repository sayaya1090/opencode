// 시나리오 파일(scenarios/*.ts)과 환경별 드라이버(drivers/*.ts)가 공유하는 형식.

// tool: 모델 모드에서 이 질문에 모델이 반드시 호출해 성공해야 하는 도구. output을 주면 도구 결과에 그 문자열이 있어야 한다.
// input: 목 모델이 이 도구를 부를 때 넘길 인자. 실제 모델 모드에서는 쓰지 않는다.
export type ToolExpectation = { name: string; output?: string; input?: Record<string, unknown> }
// error: 이 답변이 오류로 끝났다고 정의한다(fixture 모드 전용). 앱이 그리는 오류 문구는 의도한 문구가 아니므로,
// 시나리오 allow로 허용하지 않으면 노출 검증에서 실패한다.
export type Turn = { user: string; assistant: string; tool?: ToolExpectation; error?: string }
export type Session = { id: string; title: string; turns: Turn[] }
// 모델 모드에서 서버에 함께 올릴 MCP 서버와 플러그인. 모의 모드에서는 쓰지 않는다.
export type McpServer = { command: string[]; environment?: Record<string, string> }
export type Extensions = { mcp?: Record<string, McpServer>; plugins?: string[] }
export type Fixture = { sessions: Session[]; extensions?: Extensions }

// 세 환경(TUI·웹·데스크톱)이 각자 구현하는 사용자 행동.
export type Driver = {
  // 탭에서 세션을 선택한다. fixture.sessions의 순서가 탭 순서다(최대 9개).
  select(session: Session): Promise<void>
  // 선택된 세션의 제목이 보이고, 대화 영역에 text가 정확히 한 번 표시되는지 확인한다.
  expectConversation(session: Session, text: string): Promise<void>
  // 지금 화면에 보이는 텍스트 전체. 단계가 끝날 때마다 의도하지 않은 정보가 노출됐는지 검사하는 데 쓴다.
  screen(): Promise<string>
}

export type Step = (name: string, action: () => Promise<void>) => Promise<void>

export type Scenario = {
  description: string
  fixture: Fixture
  // 시간 한도(ms). step은 화면 단계, response는 모델 응답 단계에서 모델 지연을 뺀 처리 시간이다. 환경 변수가 우선한다.
  limits?: { step?: number; response?: number }
  // 노출 검증에서 예외로 둘 화면 줄. 의도한 문구라도 fixture에 없는 경우에만 쓴다.
  allow?: RegExp[]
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
        finish: turn.error ? 'error' : 'stop',
        ...(turn.error && { error: { type: 'unknown', message: turn.error } }),
        content: [{ type: 'text', text: turn.assistant }],
      },
    ]
  })
}
