import { describe, expect, test } from "bun:test"
import { McpSecret } from "@opencode/schema/mcp-secret"

describe("McpSecret", () => {
  const secrets = new Map([
    ["github", "ghp_value"],
    ["api.key", "k-1"],
  ])

  test("replaces every reference with its stored secret", () => {
    expect(McpSecret.resolve("Bearer {credential:github}", secrets)).toEqual({ text: "Bearer ghp_value", missing: [] })
    expect(McpSecret.resolve("{credential:api.key}:{credential:github}", secrets)).toEqual({
      text: "k-1:ghp_value",
      missing: [],
    })
  })

  test("keeps unknown references as written and reports them", () => {
    expect(McpSecret.resolve("Bearer {credential:absent}", secrets)).toEqual({
      text: "Bearer {credential:absent}",
      missing: ["absent"],
    })
  })

  test("leaves text without references unchanged", () => {
    expect(McpSecret.resolve("plain {env:X} value", secrets)).toEqual({ text: "plain {env:X} value", missing: [] })
  })

  test("does not resolve references that appear inside a stored secret", () => {
    const nested = new Map([["outer", "pre-{credential:inner}-post"], ["inner", "leaked"]])
    expect(McpSecret.resolve("Bearer {credential:outer}", nested)).toEqual({
      text: "Bearer pre-{credential:inner}-post",
      missing: [],
    })
  })

  test("keeps special replacement characters in secrets literally", () => {
    const special = new Map([["token", "a$&b$1c$$"]])
    expect(McpSecret.resolve("{credential:token}", special).text).toBe("a$&b$1c$$")
  })

  test("maps names to credential IDs and back", () => {
    expect(McpSecret.nameOf(McpSecret.credentialID("github"))).toBe("github")
    expect(McpSecret.nameOf("cred_other")).toBeUndefined()
    expect(McpSecret.isName("api.key-1_x")).toBe(true)
    expect(McpSecret.isName("bad name")).toBe(false)
  })
})
