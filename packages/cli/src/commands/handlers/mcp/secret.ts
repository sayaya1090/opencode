import { EOL } from "node:os"
import { password } from "@clack/prompts"
import { McpSecret } from "@opencode/schema/mcp-secret"
import { Effect, Option } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { createClient, request } from "../auth/shared"
import { prompt, requireInteractive } from "../../../ui/prompt"
import { errorMessage } from "../../../util/error"
import { readStdin } from "../../../util/io"

// LOCAL PATCH (sayaya1090/opencode): stores MCP secrets in the credential store so `opencode.json` can reference them
// as `{credential:NAME}`. See packages/core/src/config/plugin/mcp-secret.ts.
export default Runtime.handler(
  Commands.commands.mcp.commands.secret,
  Effect.fn("cli.mcp.secret")(
    function* (input) {
      const client = yield* createClient()
      const stored = (yield* request((signal) => client.credential.list({ signal }))).filter(
        (credential) => credential.integrationID === McpSecret.integrationID,
      )
      if (input.action === "list") {
        const names = stored.flatMap((credential) => McpSecret.nameOf(credential.id) ?? [])
        process.stdout.write((names.length ? names.join(EOL) : "No MCP secrets stored") + EOL)
        return
      }

      const name = Option.getOrUndefined(input.name)
      if (!name || !McpSecret.isName(name))
        return yield* Effect.fail(new Error("Give a secret name made of letters, digits, '_', '.' or '-'"))
      const id = McpSecret.credentialID(name)
      const exists = stored.some((credential) => credential.id === id)

      if (input.action === "remove") {
        if (!exists) return yield* Effect.fail(new Error(`No MCP secret named ${name}`))
        yield* request((signal) => client.credential.remove({ credentialID: id }, { signal }))
        process.stderr.write(`Removed MCP secret ${name}` + EOL)
        return
      }

      const value = process.stdin.isTTY
        ? yield* requireInteractive("Pipe the secret into stdin").pipe(
            Effect.andThen(prompt<string>(() => password({ message: `Value for ${name}`, validate: (v) => (!v ? "Required" : undefined) }))),
          )
        : (yield* request(() => readStdin())).replace(/\r?\n$/, "")
      if (!value) return yield* Effect.fail(new Error("The secret is empty"))
      // The store cannot replace a key in place, so a new value replaces the credential.
      if (exists) yield* request((signal) => client.credential.remove({ credentialID: id }, { signal }))
      yield* request((signal) =>
        client.credential.create(
          { id, integrationID: McpSecret.integrationID, label: name, value: { type: "key", key: value } },
          { signal },
        ),
      )
      process.stderr.write(`Saved MCP secret ${name}. Reference it as {credential:${name}} in MCP config.` + EOL)
    },
    Effect.catch((error) =>
      Effect.sync(() => {
        process.stderr.write(errorMessage(error) + EOL)
        process.exitCode = 1
      }),
    ),
  ),
)
