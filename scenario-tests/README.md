# OpenCode 시나리오 테스트

OpenCode v2.3.2의 TUI, 웹, 데스크톱에서 동일한 사용자 시나리오를 실행합니다. `session-reopen`은 두 세션을 오가며 현재 세션 제목과 해당 답변을 확인합니다. 모델 API 키 없이 고정한 대화 데이터로 실행합니다.

## 준비

macOS의 OpenCode 개발 체크아웃, Bun, Node.js 24가 필요합니다. 데스크톱 테스트에는 Electron 창을 열 수 있는 그래픽 세션이 필요합니다. 웹과 데스크톱 개발 서버가 만드는 캐시와 빌드 결과를 별도로 보관하려면 테스트 전용 체크아웃을 사용하세요.

```sh
export OPENCODE_SOURCE=/absolute/path/to/opencode
(cd "$OPENCODE_SOURCE" && bun install --frozen-lockfile)
(cd "$OPENCODE_SOURCE/packages/app" && bunx playwright install chromium)
```

`OPENCODE_SOURCE`를 생략하면 이 디렉터리의 상위 디렉터리를 OpenCode 소스로 사용합니다.

## 실행

`scenario-tests` 디렉터리에서 실행합니다.

```sh
./test.sh all
./test.sh tui
./test.sh web
./test.sh desktop
```

`all`은 세 환경을 순서대로 실행하며 하나라도 실패하면 종료 코드 1을 반환합니다. 각 환경을 CI 작업으로 따로 실행할 수도 있습니다. TUI는 OpenTUI 테스트 렌더러에서 실제 앱에 키 입력을 보내고, 웹은 Chromium에서 개발 서버를 엽니다. 데스크톱은 테스트 전용 프로필로 Electron을 시작합니다.

## 실패 확인

```sh
./test.sh web --negative
```

`--negative`는 마지막 기대값만 바꿉니다. 정상적인 실패 보고라면 앞의 두 단계가 통과하고 `세션 다시 열기`에서 종료 코드 1을 반환합니다. `tui`, `desktop`, `all`에도 같은 옵션을 사용할 수 있습니다.

실행할 때 출력되는 디렉터리 아래 환경별 `result.json`에서 통과 단계와 실패 단계를 확인하세요. TUI는 `terminal.txt`, 웹과 데스크톱은 `app.log`와 화면 확보 후 실패 시 `failure.png`를 남깁니다. 결과 위치는 `SCENARIO_ARTIFACTS`로 지정할 수 있습니다.

## 시나리오 작성

`scenarios/session-reopen.ts`에서 테스트용 세션과 기대 답변을 정의합니다. `run` 안에서 사용자 행동을 이름 있는 `step`으로 나누고, `driver.select`로 세션을 선택한 후 `driver.expectConversation`으로 제목과 답변을 확인합니다. 세 환경은 이 함수를 공유합니다. 다른 종류의 사용자 행동을 추가할 때는 `Driver`와 `drivers/tui.ts`, `drivers/gui.ts`에 대응 동작을 구현합니다.
