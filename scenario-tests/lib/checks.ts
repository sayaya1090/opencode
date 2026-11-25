// 화면 노출 검증과 시간 검증. 시나리오가 의도한 문구 외의 오류·혼란 정보가 보이거나, 한도보다 오래 걸리면 실패한다.

// 화면에 보이면 안 되는 표기. 시나리오가 의도해 보여 주는 문구(제목·질문·답변)는 검사 전에 빼므로 여기에 걸리지 않는다.
export const FORBIDDEN: [string, RegExp][] = [
  ['오류 표기', /\b(error|exception|traceback|panic)\b|오류|에러/i],
  ['실패 표기', /\bfail(ed|ure)?\b|실패/i],
  ['내부 값 누출', /\bundefined\b|\bNaN\b|\[object Object\]/],
  ['스택 추적', /\bat \S+ \(\S+:\d+:\d+\)|\.(ts|tsx|js|mjs):\d+:\d+/],
  ['시스템 오류 코드', /\b(ENOENT|EACCES|EPERM|ECONNREFUSED|ECONNRESET|ETIMEDOUT)\b/],
  ['모의 서버 누락', /Unmocked|MockUnsupported/],
  ['HTTP 오류', /\b(401|403|404|500|502|503)\b[^\n]{0,30}(unauthori[sz]ed|forbidden|not found|internal|bad gateway|unavailable)/i],
]

export type Exposure = { rule: string; line: string }

// intended: 시나리오가 화면에 보여 주려고 정의한 문구. 화면에서 이것들을 지운 뒤 남은 텍스트만 검사한다.
export function findExposure(screen: string, intended: string[], allow: RegExp[] = []): Exposure[] {
  const phrases = [...new Set(intended.map((p) => p.trim()).filter(Boolean))].sort((a, b) => b.length - a.length)
  return screen
    .split('\n')
    .map((raw) => ({ raw: raw.trim(), rest: phrases.reduce((line, phrase) => line.split(phrase).join(' '), raw) }))
    .filter((line) => line.raw && !allow.some((pattern) => pattern.test(line.raw)))
    .flatMap((line) => FORBIDDEN.filter(([, pattern]) => pattern.test(line.rest)).map(([rule]) => ({ rule, line: line.raw.slice(0, 200) })))
}

export type Limits = { step: number; response: number }

// 한도(ms)는 환경 변수가 시나리오 값보다 우선한다. step은 화면 단계, response는 모델 지연을 뺀 응답 처리 시간이다.
export function limits(scenario?: Partial<Limits>): Limits {
  return {
    step: Number(process.env.SCENARIO_STEP_LIMIT_MS ?? scenario?.step ?? 15_000),
    response: Number(process.env.SCENARIO_RESPONSE_LIMIT_MS ?? scenario?.response ?? 20_000),
  }
}

export type Timing = { step: string; ms: number; limit?: number; modelMs?: number; overheadMs?: number }
