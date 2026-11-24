#!/usr/bin/env node
// 시나리오 테스트용 최소 MCP 서버. stdio로 줄 단위 JSON-RPC를 주고받고, echo 도구 하나를 제공한다.
import { createInterface } from 'node:readline'

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return
  const request = JSON.parse(line)
  // id가 없는 알림(notifications/initialized 등)에는 답하지 않는다.
  if (request.id === undefined) return
  if (request.method === 'initialize')
    return send({ id: request.id, result: { protocolVersion: request.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'scenario-echo', version: '1.0.0' } } })
  if (request.method === 'ping') return send({ id: request.id, result: {} })
  if (request.method === 'tools/list')
    return send({ id: request.id, result: { tools: [{ name: 'echo', description: 'Returns the given text prefixed with ECHO:.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } })
  if (request.method === 'tools/call')
    return send({ id: request.id, result: { content: [{ type: 'text', text: `ECHO:${request.params?.arguments?.text ?? ''}` }] } })
  send({ id: request.id, error: { code: -32601, message: `method not found: ${request.method}` } })
})
