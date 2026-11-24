# OpenCode 시나리오 테스트

OpenCode v2.3.2의 TUI, 웹, 데스크톱에서 동일한 사용자 시나리오를 실행합니다. 시나리오는 `scenarios/` 아래 파일 하나에 하나씩 두며, 모델 API 키 없이 각 시나리오가 정의한 고정 대화 데이터로 실행합니다.

## 준비

macOS의 OpenCode 개발 체크아웃, Bun, Node.js 24가 필요합니다. 데스크톱 테스트에는 Electron 창을 열 수 있는 그래픽 세션이 필요합니다. 웹과 데스크톱 개발 서버가 만드는 캐시와 빌드 결과를 별도로 보관하려면 테스트 전용 체크아웃을 사용하세요.

```sh
export OPENCODE_SOURCE=/absolute/path/to/opencode
(cd "$OPENCODE_SOURCE" && bun install --frozen-lockfile)
(cd "$OPENCODE_SOURCE/packages/app" && bunx playwright install chromium)
```

`OPENCODE_SOURCE`를 생략하면 이 디렉터리의 상위 디렉터리를 OpenCode 소스로 사용합니다.

## 실행

`scenario-tests` 디렉터리에서 실행합니다. 첫 인자는 환경, 그 뒤는 실행할 시나리오 이름(파일 이름에서 `.ts`를 뺀 것)입니다. 시나리오를 지정하지 않으면 `scenarios/`의 모든 시나리오를 실행합니다.

```sh
./test.sh all                              # 모든 시나리오 × 세 환경
./test.sh web                              # 모든 시나리오 × 웹
./test.sh desktop session-reopen           # 한 시나리오 × 데스크톱
./test.sh all session-reopen tab-history   # 고른 시나리오 × 세 환경
```

하나라도 실패하면 종료 코드 1을 반환합니다. 각 환경을 CI 작업으로 따로 실행할 수도 있습니다. TUI는 OpenTUI 테스트 렌더러에서 실제 앱에 키 입력을 보내고, 웹은 Chromium에서 개발 서버를 엽니다. 데스크톱은 테스트 전용 프로필로 Electron을 시작합니다.

| 시나리오 | 확인하는 것 |
|---|---|
| `session-reopen` | 두 세션을 오간 뒤 처음 세션을 다시 열면 마지막 답변이 그대로 보인다. |
| `tab-history` | 세 탭을 역순으로 돌아본 뒤 처음 세션으로 돌아오면 두 턴의 대화가 모두 보인다. |

## 실패 확인

```sh
./test.sh web --negative
```

`--negative`는 각 시나리오의 마지막 확인에서 기대값을 일부러 틀리게 바꿉니다. 실패 보고가 정상이라면 마지막 단계 전까지는 통과하고, 마지막 단계에서 종료 코드 1을 반환합니다.

실행할 때 출력되는 디렉터리 아래 `<시나리오>/<환경>/result.json`에서 통과 단계와 실패 단계를 확인하세요. TUI는 `terminal.txt`, 웹과 데스크톱은 `app.log`와 실패 시 `failure.png`를 남깁니다. 웹과 데스크톱의 앱 프로필은 실패한 실행에서만 남깁니다. 결과 위치는 `SCENARIO_ARTIFACTS`로 지정할 수 있습니다.

## 모델 테스트

새 모델이 기존 시나리오에 정상 응답하는지 확인하려면 `--model 제공자/모델`을 붙입니다.

```sh
./test.sh all --model ollama/gpt-oss:20b                  # 모든 시나리오 × 세 환경
./test.sh tui session-reopen --model ollama/gpt-oss:20b   # 한 시나리오 × TUI
```

모델 모드에서는 모의 서버 대신 실제 OpenCode 서버를 씁니다. TUI와 웹은 테스트가 격리된 서버를 띄우고, 데스크톱은 앱이 띄우는 사이드카 서버를 씁니다. 화면을 열기 전에 각 시나리오 `fixture`의 사용자 질문을 지정한 모델에 보내고, 질문마다 `모델 응답: <세션 제목> n/m` 단계로 다음 기준을 판정합니다.

- 어시스턴트 메시지와 실행 결과에 오류가 없다.
- 실행 결과(`outcome`)가 `succeeded`다.
- 마지막 응답의 `finish`가 `stop`이다(길이 초과로 잘린 응답은 실패).
- 응답 텍스트가 비어 있지 않다.

그 다음 기존 시나리오 단계를 실행합니다. 모델 답은 매번 달라서, 화면 확인은 `fixture`의 답변 문구 대신 실제 응답 마지막 줄의 단어 하나가 해당 세션에 보이는지로 바꿉니다. `--negative`도 그대로 쓸 수 있습니다.

`result.json`에는 `model`과 질문별 `responses`(응답 시간, `finish`, 응답 전문, 오류)가 함께 기록됩니다.

### 설정과 주의사항

- 모델 제공자 정의는 `~/.config/opencode/opencode.jsonc`의 `providers`만 가져옵니다. 다른 파일을 쓰려면 `SCENARIO_MODEL_CONFIG`로 지정하세요. 플러그인 등 나머지 설정은 넘기지 않습니다. 로드할 수 없는 플러그인이 있으면 기본 에이전트까지 빠질 수 있기 때문입니다.
- 서버는 격리된 디렉터리를 쓰므로 저장된 로그인 정보는 쓰이지 않습니다. 원격 제공자는 `providers` 설정이나 환경 변수로 키를 제공하세요.
- 테스트는 사람 없이 돌기 때문에 모델이 사용자에게 되묻는 `question` 도구는 막아 둡니다. 셸·편집 승인 같은 다른 승인 요청이 생기면 기다리지 않고 바로 실패로 기록합니다.
- 질문당 대기 시간은 기본 300초이며 `SCENARIO_MODEL_TIMEOUT`(초)으로 바꿀 수 있습니다. 로컬 `gpt-oss:20b` 기준으로 질문 하나에 2~170초가 걸렸습니다. 에이전트가 작업 디렉터리를 도구로 살펴본 경우 오래 걸립니다.
- 없는 모델을 지정하면 첫 `모델 응답` 단계에서 `Model unavailable`로 실패합니다.

## 시나리오 작성

`scenarios/<이름>.ts` 파일을 추가하면 실행기가 자동으로 찾습니다. 파일은 `defineScenario`로 만든 객체를 기본 내보내기로 둡니다.

```ts
import { defineScenario, NEGATIVE_TEXT } from '../lib/scenario.ts'

const a = { id: 'ses_a', title: '세션 A', turns: [{ user: '질문', assistant: '답변 A' }] }
const b = { id: 'ses_b', title: '세션 B', turns: [{ user: '질문', assistant: '답변 B' }] }

export default defineScenario({
  description: '무엇을 확인하는지 한 문장',
  fixture: { sessions: [a, b] }, // 배열 순서가 탭 순서(최대 9개)
  async run({ driver, step, negative }) {
    await step('B로 이동', async () => {
      await driver.select(b)
      await driver.expectConversation(b, negative ? NEGATIVE_TEXT : '답변 B')
    })
  },
})
```

- `fixture`: 앱이 보여 줄 세션과 대화입니다. 각 환경의 모의 서버가 이 데이터로 응답합니다. 세션 ID와 제목은 시나리오 안에서 고유해야 합니다.
- `step`: 사용자 행동 단위로 이름을 붙입니다. 실패하면 `result.json`의 `failedStep`에 이 이름이 기록됩니다.
- `negative`: 마지막 확인에서 `NEGATIVE_TEXT`를 기대하도록 해 두면 `--negative`로 실패 보고를 점검할 수 있습니다.
- 사용할 수 있는 행동은 `driver.select`(탭에서 세션 선택)와 `driver.expectConversation`(제목과 대화 문구 확인)입니다. 다른 행동이 필요하면 `lib/scenario.ts`의 `Driver`에 추가하고 `drivers/tui.ts`와 `drivers/gui.ts`에 구현합니다.
