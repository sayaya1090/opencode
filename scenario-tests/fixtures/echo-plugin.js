// 시나리오 테스트용 최소 플러그인. 입력한 text를 거꾸로 돌려주는 도구 하나를 등록한다.
export default {
  id: 'scenario-echo-plugin',
  setup: (context) =>
    context.tool.transform((editor) =>
      editor.add({
        name: 'scenario_reverse',
        description: 'Returns the given text reversed.',
        input: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
        // Code Mode 안에만 두지 않고 모델이 바로 부를 수 있게 노출한다.
        options: { codemode: false },
        execute: async (input) => ({ content: [...String(input.text)].reverse().join('') }),
      }),
    ),
}
