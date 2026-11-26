import { describe, expect } from "bun:test"
import { ConfigMCP } from "@opencode/schema/config/mcp"
import { McpSecret } from "@opencode/schema/mcp-secret"
import { Bus } from "@opencode/core/bus"
import { ConfigMcpSecretPlugin } from "@opencode/core/config/plugin/mcp-secret"
import { Credential } from "@opencode/core/credential"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Integration } from "@opencode/core/integration"
import { Mcp } from "@opencode/core/mcp/index"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect, Layer, type Types } from "effect"
import { it } from "../lib/effect"
import { PluginTestLayer } from "../plugin/fixture"

type ServerConfig = typeof ConfigMCP.Server.Type

// Same clone as the MCP service: the editor works on mutable copies of the configured servers.
const clone = (config: ServerConfig) => structuredClone(config) as Types.DeepMutable<ServerConfig>

// MCP state stand-in: like State, every read rebuilds from the configured servers through the registered transforms.
const mcpState = (servers: Record<string, ServerConfig>) => {
  const transforms: ((editor: Mcp.Editor) => void)[] = []
  const counts = { reloads: 0 }
  const view = () => {
    const current = new Map(Object.entries(servers).map(([name, config]) => [name, clone(config)]))
    const editor: Mcp.Editor = {
      list: () => Array.from(current, ([name, config]) => [Mcp.ServerName.make(name), config] as const),
      get: (name) => current.get(name),
      set: (name, config) => void current.set(name, clone(config)),
      update: (name, update) => {
        const config = current.get(name)
        if (config) update(config)
      },
      remove: (name) => void current.delete(name),
    }
    for (const transform of transforms) transform(editor)
    return current
  }
  const layer = Layer.mock(Mcp.Service, {
    transform: (transform) =>
      Effect.sync(() => {
        transforms.push(transform)
        return { dispose: Effect.void }
      }),
    reload: () => Effect.sync(() => void counts.reloads++),
  })
  return { view, counts, layer }
}

const servers = {
  remote: new ConfigMCP.Remote({
    type: "remote",
    url: "https://mcp.example.com",
    headers: { Authorization: "Bearer {credential:github}", "X-Other": "{credential:absent}" },
    oauth: { client_secret: "{credential:client}" },
  }),
  local: new ConfigMCP.Local({
    type: "local",
    command: ["server"],
    environment: { API_KEY: "{credential:github}", PLAIN: "value" },
  }),
}

const store = (credentials: Credential.Interface, name: string, key: string, integrationID = McpSecret.integrationID) =>
  credentials.create({
    id: integrationID === McpSecret.integrationID ? McpSecret.credentialID(name) : undefined,
    integrationID,
    label: name,
    value: Credential.Key.make({ type: "key", key }),
  })

// Activates the plugin against a real credential store; `setup` runs on that same store before activation.
const run = <A, E>(
  mcp: ReturnType<typeof mcpState>,
  setup: (credentials: Credential.Interface) => Effect.Effect<unknown>,
  body: (credentials: Credential.Interface) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const credentials = yield* Credential.Service
    const plugins = yield* Plugin.Service
    yield* setup(credentials)
    return yield* Effect.gen(function* () {
      yield* ConfigMcpSecretPlugin.Plugin.effect(yield* PluginHost.make(plugins, "test"))
      return yield* body(credentials)
    }).pipe(Effect.provide(mcp.layer))
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.fresh(AppNodeBuilder.build(LayerNode.group([Credential.node, Bus.node]), []))),
    Effect.provide(PluginTestLayer),
  )

const header = (mcp: ReturnType<typeof mcpState>) => {
  const remote = mcp.view().get("remote")
  return remote?.type === "remote" ? remote.headers?.Authorization : undefined
}

const waitForHeader = (mcp: ReturnType<typeof mcpState>, expected: string) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (header(mcp) === expected) return
      yield* Effect.sleep("10 millis")
    }
    return yield* Effect.die(new Error(`Timed out waiting for ${expected}, saw ${header(mcp)}`))
  })

describe("ConfigMcpSecretPlugin.Plugin", () => {
  it.live("resolves stored secrets in headers, environment and OAuth client secrets", () => {
    const mcp = mcpState(servers)
    return run(
      mcp,
      (credentials) =>
        Effect.all([store(credentials, "github", "ghp_value"), store(credentials, "client", "client-secret")]),
      () =>
        Effect.sync(() => {
          const view = mcp.view()
          const remote = view.get("remote")
          const local = view.get("local")
          if (remote?.type !== "remote" || local?.type !== "local") throw new Error("servers missing")
          // Unknown names stay as written so the misconfiguration is visible at the server.
          expect(remote.headers).toEqual({ Authorization: "Bearer ghp_value", "X-Other": "{credential:absent}" })
          expect(remote.oauth).toEqual({ client_secret: "client-secret" })
          expect(local.environment).toEqual({ API_KEY: "ghp_value", PLAIN: "value" })
        }),
    )
  })

  it.live("reloads MCP when an MCP secret changes and ignores other credentials", () => {
    const mcp = mcpState({ remote: servers.remote })
    return run(
      mcp,
      () => Effect.void,
      (credentials) =>
        Effect.gen(function* () {
          expect(header(mcp)).toBe("Bearer {credential:github}")

          yield* store(credentials, "github", "first")
          yield* waitForHeader(mcp, "Bearer first")
          expect(mcp.counts.reloads).toBeGreaterThan(0)

          // A credential for another integration leaves MCP alone.
          yield* Effect.sleep("100 millis")
          const settled = mcp.counts.reloads
          yield* store(credentials, "other", "unrelated", Integration.ID.make("someone-else"))
          yield* Effect.sleep("100 millis")
          expect(mcp.counts.reloads).toBe(settled)

          yield* credentials.remove(McpSecret.credentialID("github"))
          yield* waitForHeader(mcp, "Bearer {credential:github}")
          expect(mcp.counts.reloads).toBeGreaterThan(settled)
        }),
    )
  })
})
