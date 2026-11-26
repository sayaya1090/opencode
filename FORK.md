# 포크 로컬 패치 (sayaya1090/opencode)

이 브랜치는 업스트림 `anomalyco/opencode` v2.3.2 위에 아래 로컬 패치를 얹은 것입니다. 코드에서는 모두 `LOCAL PATCH` 주석으로 표시돼 있습니다. 업스트림을 받을 때는 이 문서의 "되돌릴 조건"을 먼저 확인하세요.

| 패치 | 주요 파일 | 되돌릴 조건 |
|---|---|---|
| 홈 git 가드 | `packages/core/src/config/plugin/home-git-guard.ts` | 업스트림이 스냅샷 스캔 범위·시간을 제한하면(#65239, #62442) 재검토 |
| 컴팩션 직후 실측 대기 | `packages/core/src/session/compaction.ts`의 `due()` | 업스트림이 반복 컴팩션을 고치면(#50474, #54993, #48827) `git revert` |
| MCP secret | `packages/core/src/config/plugin/mcp-secret.ts`, `packages/schema/src/mcp-secret.ts`, `packages/cli/src/commands/handlers/mcp/secret.ts` | 업스트림은 #58653을 not_planned로 닫음. 계속 유지 |
| 시나리오 테스트 | `scenario-tests/` | 포크 전용. 유지 |

업스트림 파일에서 바뀐 곳은 등록용 몇 줄뿐입니다: `packages/core/src/plugin/internal.ts`(내장 플러그인 등록), `packages/cli/src/commands/commands.ts`·`packages/cli/src/index.ts`(`mcp secret` 명령 등록), `compaction.ts`의 조건 한 줄.

## 홈 git 가드

홈 폴더 자체가 git 저장소 루트이고 OpenCode를 홈 폴더에서 열면, 매 턴 전 스냅샷이 홈 전체를 훑어 응답이 오류 없이 멈출 수 있습니다. 이 경우에만 스냅샷(되돌리기)을 끄고, 각 세션의 첫 스텝이 끝난 뒤 경고 토스트를 한 번 띄웁니다.

- 대상: Location 디렉터리 = 홈 = 저장소 루트. 홈의 `.git`이 파일(git worktree)이어도 해당합니다.
- 대상 아님: 홈 아래의 하위 폴더(스냅샷 범위가 그 폴더로 한정됨), 자체 `.git`이 있는 프로젝트.
- 설정에 `"snapshots"`를 직접 적으면(실행 중에 바꿔도) 가드는 물러납니다.
- 토스트는 휘발성 이벤트라 드물게 놓칠 수 있고, 그 경우 다음 세션에서 다시 뜹니다.

## 컴팩션 직후 실측 대기

업스트림은 컴팩션 직후 실측 토큰이 없는 상태에서 로컬 추정(글자 수 ÷ 4)만으로 자동 컴팩션을 판정해, 곧바로 다시 컴팩션할 수 있습니다. 이 패치는 **완료된 컴팩션 이후 현재 프로바이더가 보고한 실측 응답이 올 때까지** 자동 사전 판정을 미룹니다.

- 실패한 컴팩션은 대기 조건이 아닙니다.
- 다른 프로바이더의 응답은 실측으로 치지 않으므로, 컴팩션 뒤 프로바이더를 바꾸면 그 프로바이더의 첫 응답까지 기다립니다.
- **usage를 보내지 않는 게이트웨이**에서는 첫 컴팩션 이후 사전 판정이 계속 미뤄지고, 실제로 창을 넘으면 프로바이더 거절 → 오버플로 컴팩션으로 처리됩니다. 그 순간 요청 한 번이 거절됐다가 재시도됩니다.
- `compaction.auto: false`로 끄면 오버플로 복구도 함께 꺼지므로 권하지 않습니다.

## MCP secret

`opencode.json`의 MCP 인증값을 평문 대신 credential 저장소(프로바이더 키와 같은 DB)에 두는 기능입니다.

```sh
printf '%s' "$TOKEN" | opencode mcp secret set github   # TTY에서는 숨김 입력
opencode mcp secret list                                # 이름만 표시
opencode mcp secret remove github
```

```jsonc
"mcp": { "servers": { "github": {
  "type": "remote",
  "url": "https://mcp.example.com",
  "headers": { "Authorization": "Bearer {credential:github}" }
} } }
```

- 치환되는 필드: 원격 서버의 `headers`, 로컬 서버의 `environment`, `oauth.client_secret`.
- 이름 규칙: 영문·숫자·`_`·`.`·`-`.
- 저장·교체·삭제하면 서버가 MCP를 자동으로 다시 불러옵니다. 교체는 삭제 후 생성이라, 그 사이 아주 잠깐 자리표시자로 재접속할 수 있습니다.
- 저장되지 않은 이름은 `{credential:이름}` 그대로 남고 경고 로그가 찍힙니다. 서버 쪽에서는 보통 401로 보입니다.
- 비밀값 안의 `{credential:…}`는 다시 치환하지 않습니다.
- `/api/config`, `/api/mcp` 응답에는 치환된 값이 나오지 않습니다.
- `--server`로 다른 서버를 가리킬 수 있습니다. 서버에 연결할 수 없거나 이름이 잘못되면 exit 1입니다.

## 검증

단위 테스트(패키지 디렉터리에서 실행):

```sh
cd packages/schema && bun test test/mcp-secret.test.ts
cd packages/core   && bun test test/config/home-git-guard.test.ts test/config/mcp-secret.test.ts test/session-compaction.test.ts
```

E2E는 빌드한 바이너리로 세 패치를 실제로 실행합니다. 빌드 스크립트는 Bun 1.4.4 이상을 요구합니다.

```sh
(cd packages/cli && bun run script/build.ts --single --skip-install --skip-web-ui --outdir=/tmp/opencode-build)
OPENCODE_BIN=/tmp/opencode-build/cli-darwin-arm64/bin/opencode bun scenario-tests/fork/e2e.ts            # 전체
OPENCODE_BIN=... bun scenario-tests/fork/e2e.ts mcp-secret                                               # 하나만
```

| E2E | 확인 내용 |
|---|---|
| `home-git-guard` | 홈 자체에서는 스냅샷 저장소가 생기지 않고, 하위 폴더와 `snapshots: true`에서는 생김. 모두 응답 정상 |
| `compaction` | usage를 주지 않는 목 모델, 40k 창, 큰 지시 파일에서 같은 세션 3회 실행 시 컴팩션 요청이 1/0/0 |
| `mcp-secret` | 401을 돌려주는 목 MCP로 키 없음→실패, 저장→연결, 틀린 키→실패, 복구→연결, 삭제→실패. API 응답 비밀값 노출 없음. CLI 오류 경로(잘못된 이름, 없는 이름, 빈 값, 이름 누락, 서버 연결 불가) |

모든 상태는 새 임시 폴더(HOME, XDG_*)에 두고 끝나면 지웁니다. 사용자의 서비스와 설정은 건드리지 않습니다. Windows에서는 실행해 보지 않았습니다.
