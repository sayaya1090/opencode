export * as ConfigMcpSecretPlugin from "./mcp-secret.js"

import { define } from "@opencode/plugin/effect/plugin"
import { McpSecret } from "@opencode/schema/mcp-secret"
import { Effect, Stream } from "effect"
import { Bus } from "../../bus.js"
import { Credential } from "../../credential.js"
import { Mcp } from "../../mcp/index.js"

// LOCAL PATCH (sayaya1090/opencode): upstream keeps MCP headers, environment values and OAuth client secrets as plain
// strings in config and declined storing them elsewhere (#58653). This plugin resolves `{credential:NAME}` in those
// fields from key credentials stored under `McpSecret.integrationID` (`opencode mcp secret set NAME`), after the MCP
// config plugin has loaded the servers, and reloads MCP when such a credential changes. Unknown names stay as written.
export const Plugin = define({
  id: "opencode.config.mcp-secret",
  effect: Effect.fn(function* () {
    const credentials = yield* Credential.Service
    const mcp = yield* Mcp.Service
    const bus = yield* Bus.Service
    const secrets = new Map<string, string>()
    const load = credentials.list(McpSecret.integrationID).pipe(
      Effect.map((rows) =>
        rows.flatMap((row) => {
          const name = McpSecret.nameOf(row.id)
          return name && row.value.type === "key" ? [[name, row.value.key] as const] : []
        }),
      ),
      Effect.tap((entries) =>
        Effect.sync(() => {
          secrets.clear()
          for (const [name, secret] of entries) secrets.set(name, secret)
        }),
      ),
    )

    // Subscribe before the initial load so a secret saved while loading still reloads MCP.
    yield* bus.subscribe([Credential.Event.Updated, Credential.Event.Switched]).pipe(
      Stream.filter((event) => event.data.integrationID === McpSecret.integrationID),
      Stream.runForEach(() =>
        load.pipe(
          Effect.andThen(mcp.reload()),
          Effect.catchCause((cause) => Effect.logError("failed to reload MCP secrets", { cause })),
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* load

    const runSync = Effect.runSyncWith(yield* Effect.context())
    yield* mcp.transform((editor) => {
      for (const [server] of editor.list()) {
        const missing = new Set<string>()
        const fill = (value: string) => {
          const result = McpSecret.resolve(value, secrets)
          for (const name of result.missing) missing.add(name)
          return result.text
        }
        editor.update(server, (config) => {
          if (config.type === "local") {
            for (const key of Object.keys(config.environment ?? {})) config.environment![key] = fill(config.environment![key])
            return
          }
          for (const key of Object.keys(config.headers ?? {})) config.headers![key] = fill(config.headers![key])
          if (config.oauth && config.oauth.client_secret !== undefined)
            config.oauth.client_secret = fill(config.oauth.client_secret)
        })
        if (missing.size > 0)
          runSync(Effect.logWarning("MCP server references unknown secrets", { server, secrets: [...missing] }))
      }
    })
  }),
})
