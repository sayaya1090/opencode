export * as McpSecret from "./mcp-secret.js"

import { Credential } from "./credential.js"
import { IntegrationID } from "./integration-id.js"

// MCP secrets are key credentials under one integration, so `opencode.json` can name them as `{credential:NAME}`
// in MCP headers, environment values and OAuth client secrets instead of holding the value itself.
export const integrationID = IntegrationID.make("opencode.mcp-secret")

const prefix = "mcpsecret_"
const namePattern = /^[A-Za-z0-9_.-]+$/

export const isName = (name: string) => namePattern.test(name)

export const credentialID = (name: string) => Credential.ID.make(prefix + name)

export const nameOf = (id: string) => (id.startsWith(prefix) ? id.slice(prefix.length) : undefined)

/** Replaces every `{credential:NAME}` with its stored secret; unknown names stay as written and are reported. */
export function resolve(text: string, secrets: ReadonlyMap<string, string>) {
  const missing: string[] = []
  const resolved = text.replace(/\{credential:([A-Za-z0-9_.-]+)\}/g, (token, name: string) => {
    const secret = secrets.get(name)
    if (secret !== undefined) return secret
    missing.push(name)
    return token
  })
  return { text: resolved, missing }
}
