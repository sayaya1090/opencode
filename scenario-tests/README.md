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

## 목 모델

`--model mock`은 실제 모델 대신 테스트가 띄우는 OpenAI 호환 목 모델을 씁니다. 서버·도구·화면은 실제 모델 모드와 똑같이 실제로 동작하고, 모델의 답만 고정됩니다. 그래서 결과가 매번 같고 모델 API 키나 로컬 모델이 필요 없습니다.

```sh
./test.sh all --model mock
```

- 목 모델은 fixture의 질문을 보낸 순서대로 받아, 해당 턴의 `assistant` 문구를 그대로 답합니다. 같은 질문이 여러 세션에 있어도 순서로 구분합니다.
- 턴에 `tool`이 있으면 먼저 그 도구를 `tool.input` 인자로 호출하고, 도구 결과를 받은 뒤 답합니다.
- 도구가 없는 요청(제목 생성 등)이나 순서에 맞지 않는 질문에는 `OK`로 답하고 `result.json`의 `mockCalls`에 `matched: false`로 남깁니다.
- 사용자 설정 파일(`opencode.jsonc`)은 읽지 않습니다.
- `SCENARIO_MOCK_DELAY_MS`로 응답마다 지연을 넣을 수 있습니다. 모델 지연을 뺀 시간 검증이 동작하는지 확인할 때 씁니다.

## 노출 검증과 시간 검증

모든 모드에서 화면 단계가 끝날 때마다 두 가지를 검사합니다.

**노출 검증**: 화면 전체 텍스트(TUI는 터미널 프레임, 웹·데스크톱은 페이지 `body`)에서 시나리오가 정의한 문구(세션 제목, 질문, 답변, 실제 모델 모드라면 모델이 실제로 한 답)를 지운 뒤, 남은 텍스트에 다음이 있으면 실패합니다. 규칙은 `lib/checks.ts`의 `FORBIDDEN`에 있습니다.

| 규칙 | 예 |
|---|---|
| 오류 표기 | `Error`, `Exception`, `Traceback`, `오류`, `에러` |
| 실패 표기 | `failed`, `failure`, `실패` |
| 내부 값 누출 | `undefined`, `NaN`, `[object Object]` |
| 스택 추적 | `at fn (file.ts:12:3)`, `index.js:10:5` |
| 시스템 오류 코드 | `ENOENT`, `EACCES`, `ECONNREFUSED` |
| 모의 서버 누락 | `Unmocked`, `MockUnsupported` |
| HTTP 오류 | `404 Not Found`, `500 Internal` |

의도적으로 오류를 보여 주는 시나리오라면 시나리오의 `allow`에 그 줄을 맞추는 정규식을 넣습니다. fixture 모드에서는 턴에 `error: '메시지'`를 주면 앱이 그 답변을 오류로 끝난 것으로 그립니다.

**시간 검증**

| 단계 | 기준 | 기본 한도 | 바꾸는 방법 |
|---|---|---|---|
| 화면 단계 | 단계 전체 시간 | 15초 | 시나리오 `limits.step`, `SCENARIO_STEP_LIMIT_MS` |
| `모델 응답` | 전체 시간 − 모델 지연 | 20초 | 시나리오 `limits.response`, `SCENARIO_RESPONSE_LIMIT_MS` |

모델 지연은 서버가 기록한 어시스턴트 메시지마다 요청 시작(`time.created`)부터 마지막 토큰(`time.streamed`)까지의 합입니다. 나머지(서버 처리, 도구 실행, 폴링)만 한도와 비교하므로 느린 모델 때문에 실패하지는 않습니다. 환경 변수가 시나리오 값보다 우선합니다.

`result.json`에는 단계별 `timings`(소요 시간과 한도)와 `limits`, 모델 모드에서는 질문별 `responses[].modelMs`·`overheadMs`가 남습니다.

## 모델 테스트

새 모델이 기존 시나리오에 정상 응답하는지 확인하려면 `--model 제공자/모델`을 붙입니다. 실제 모델 없이 같은 경로를 확인하려면 `--model mock`을 쓰세요.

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

## MCP·플러그인 테스트

모델 모드에서 시나리오가 MCP 서버와 플러그인을 함께 올리고, 모델이 그 도구를 실제로 호출해 성공하는지 확인할 수 있습니다. 예시는 `scenarios/extension-tools.ts`입니다.

```sh
./test.sh all extension-tools --model ollama/gpt-oss:20b
```

`fixtures/`에는 의존성 없는 테스트용 확장이 있습니다.

- `echo-mcp.mjs`: stdio MCP 서버. `echo` 도구가 `ECHO:<text>`를 돌려줍니다. 모델에게는 `scenario_echo_echo`로 보입니다(서버 이름_도구 이름).
- `echo-plugin.js`: 플러그인. `scenario_reverse` 도구가 text를 거꾸로 돌려줍니다.

### 선언 방법

`fixture.extensions`에 확장을, 질문(`turns`)마다 `tool`에 모델이 반드시 호출해야 할 도구를 적습니다.

```ts
fixture: {
  sessions: [{ id: 'ses_mcp', title: 'MCP 도구', turns: [{
    user: 'scenario_echo_echo 도구를 text "pong-42"로 호출하고 결과를 알려줘.',
    assistant: 'ECHO:pong-42',
    tool: { name: 'scenario_echo_echo', output: 'ECHO:pong-42' },
  }] }],
  extensions: {
    mcp: { scenario_echo: { command: ['node', '/절대/경로/echo-mcp.mjs'] } },
    plugins: ['/절대/경로/echo-plugin.js'],
  },
}
```

- `mcp`: 이름별 로컬(stdio) MCP 서버. `command`, 선택적으로 `environment`를 적습니다. 모델이 도구를 바로 부를 수 있도록 `codemode: false`로 등록합니다.
- `plugins`: `.js`·`.mjs`·`.ts` 파일 경로는 테스트 서버 설정 디렉터리의 `plugins/`에 복사해 올립니다. 그 밖의 값(npm 패키지 이름, 디렉터리)은 설정의 `plugins`에 그대로 넣습니다. 플러그인 도구도 Code Mode 안에만 두지 않으려면 도구 `options`에 `codemode: false`를 주세요(`fixtures/echo-plugin.js` 참고).
- `tool.output`을 주면 도구 결과에 그 문자열이 있어야 통과합니다.

### 판정 단계

| 단계 | 통과 조건 |
|---|---|
| `확장 로드: MCP <이름>` | `/api/mcp`에서 해당 서버가 `connected`. `failed`면 서버가 보고한 오류로 즉시 실패 |
| `확장 로드: 플러그인 <파일>` | `/api/plugin`에서 해당 플러그인이 `active`. 60초 안에 보이지 않으면 서버 로그의 플러그인 로드 오류를 붙여 실패 |
| `모델 응답: …` | 기존 응답 기준에 더해, `tool`로 지정한 도구 호출 기록이 있고 `completed`이며 결과에 `output`이 있음 |

도구 호출 여부는 답변 문장이 아니라 메시지의 도구 호출 기록으로 판정합니다. 검증 중 모델이 실패한 도구 결과를 성공한 것처럼 지어내 답한 사례가 있었습니다. `result.json`의 `responses[].tools`에 질문마다 호출한 도구와 상태가 남습니다.

### 확인된 OpenCode v2.3.2 동작

- 설정 `plugins`에 **로컬 디렉터리**를 적으면 Bun에서 로드되지 않습니다. 진입 파일을 찾을 때 없는 `tui`·`rpc` 파일의 오류(`ResolveMessage`)가 `Error` 인스턴스가 아니라서 무시되지 않기 때문입니다(`packages/plugin/src/host.ts`의 `resolve`). 이때 플러그인 전체가 다시 로드되지 않아 기본 `build` 에이전트도 사라집니다. 이 테스트는 `확장 로드: 플러그인` 단계에서 서버 로그의 원인(`Cannot find module '…/tui'`)과 함께 실패를 보고합니다. 단일 파일 플러그인은 영향이 없습니다.
- MCP 도구와 플러그인 도구는 기본으로 Code Mode의 `execute` 안에서만 보입니다. `codemode: false`가 없으면 모델이 `No tool named …` 오류를 받습니다.
- 작은 로컬 모델은 지시해도 가끔 도구를 호출하지 않습니다. 이때 `모델 응답` 단계가 `모델이 … 도구를 호출하지 않았습니다`로 실패합니다.

## 포크 패치 E2E

포크 로컬 패치(홈 git 가드, 컴팩션 실측 대기, MCP secret)는 화면 시나리오가 아니라 빌드한 바이너리를 직접 실행해 확인합니다. 내용과 실행 방법은 저장소 루트의 `FORK.md`를 보세요.

```sh
OPENCODE_BIN=<빌드한 바이너리> bun scenario-tests/fork/e2e.ts [home-git-guard|compaction|mcp-secret]
```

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
