import { $ } from "bun"
import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { ConfigHomeGitGuardPlugin } from "@opencode/core/config/plugin/home-git-guard"
import { ConfigSnapshotPlugin } from "@opencode/core/config/plugin/snapshot"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Location } from "@opencode/core/location"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { Project } from "@opencode/core/project"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionEvent } from "@opencode/core/session/event"
import { SessionMessage } from "@opencode/core/session/message"
import { Snapshot } from "@opencode/core/snapshot"
import { Document, Event, Info } from "@opencode/schema/config"
import { Money } from "@opencode/schema/money"
import { TuiEvent } from "@opencode/schema/tui-event"
import { Global } from "@opencode/util/global"
import { Effect, Layer, Stream } from "effect"
import { initGit } from "../fixture/git"
import { withTempDir } from "../fixture/tmpdir"
import { it } from "../lib/effect"
import { PluginTestLayer } from "../plugin/fixture"

// Runs both snapshot config plugins in production order and reports whether a capture happened and which toasts were sent.
const run = (input: { tmp: string; home: string; location: string; snapshots?: boolean }) =>
  Effect.gen(function* () {
    const snapshot = yield* Snapshot.Service
    const bus = yield* Bus.Service
    const config = yield* Config.Test
    const plugins = yield* Plugin.Service
    const toasts: string[] = []
    yield* bus.subscribe(TuiEvent.ToastShow).pipe(
      Stream.runForEach((event) => Effect.sync(() => toasts.push(event.data.message))),
      Effect.forkChild({ startImmediately: true }),
    )
    yield* config.setEntries(
      input.snapshots === undefined ? [] : [new Document({ type: "document", info: new Info({ snapshots: input.snapshots }) })],
    )
    const host = yield* PluginHost.make(plugins, "test")
    yield* ConfigSnapshotPlugin.Plugin.effect(host)
    yield* ConfigHomeGitGuardPlugin.Plugin.effect(host)
    const captured = (yield* snapshot.capture()) !== undefined
    yield* Effect.sleep("20 millis")
    // Two sessions; the warning waits for each session's first step and is not repeated within a session.
    const sessions = [1, 2].map((n) => Session.ID.make(`ses_home_git_guard_${n}`))
    for (const [n, sessionID] of sessions.entries())
      yield* bus.publish(SessionEvent.Created, {
        sessionID,
        location: Location.Ref.make({ directory: AbsolutePath.make(input.location) }),
        projectID: Project.ID.global,
        slug: `guard-${n}`,
        version: "test",
      })
    yield* Effect.sleep("20 millis")
    const beforeStep = [...toasts]
    for (const [n, sessionID] of [sessions[0], sessions[0], sessions[1]].entries())
      yield* bus.publish(SessionEvent.Step.Ended, {
        sessionID,
        assistantMessageID: SessionMessage.ID.make(`msg_home_git_guard_${n}`),
        finish: "stop",
        cost: Money.USD.make(0),
        tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      })
    yield* Effect.sleep("50 millis")
    return { captured, beforeStep, toasts }
  }).pipe(Effect.provide(layer(input)))

// The plugin reads Location and Global itself, so it gets the same bound Location and home as the Snapshot service.
const layer = (input: { tmp: string; home: string; location: string }) => {
  const global = Global.layerWith({ data: path.join(input.tmp, "data"), config: path.join(input.tmp, "config"), home: input.home })
  const replacements = [
    Location.node.replace(Location.boundNode(Location.Ref.make({ directory: AbsolutePath.make(input.location) }))),
    Global.node.replace(global),
  ]
  return Layer.mergeAll(
    AppNodeBuilder.build(Snapshot.node, replacements),
    AppNodeBuilder.build(Location.node, replacements),
    global,
  )
}

const setup = (tmp: string, files: Record<string, string>, repos: string[]) =>
  Effect.promise(async () => {
    for (const [file, text] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(tmp, file)), { recursive: true })
      await fs.writeFile(path.join(tmp, file), text)
    }
    for (const repo of repos) await initGit(path.join(tmp, repo))
  })

describe("ConfigHomeGitGuardPlugin.Plugin", () => {
  it.live("turns snapshots off and warns once per session when the home folder is the repository", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* setup(tmp.path, { "home/notes.txt": "one\n" }, ["home"])
        const home = path.join(tmp.path, "home")
        const result = yield* run({ tmp: tmp.path, home, location: home })
        expect(result.captured).toBe(false)
        expect(result.beforeStep).toEqual([])
        expect(result.toasts).toEqual([ConfigHomeGitGuardPlugin.MESSAGE, ConfigHomeGitGuardPlugin.MESSAGE])
      }),
    ).pipe(Effect.provide(PluginTestLayer)),
  )

  it.live("leaves a plain folder under the home repository alone, since captures stay inside it", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* setup(tmp.path, { "home/work/app.ts": "x\n" }, ["home"])
        const home = path.join(tmp.path, "home")
        const result = yield* run({ tmp: tmp.path, home, location: path.join(home, "work") })
        expect(result.captured).toBe(true)
        expect(result.toasts).toEqual([])
      }),
    ).pipe(Effect.provide(PluginTestLayer)),
  )

  it.live("respects snapshots set explicitly in config", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* setup(tmp.path, { "home/notes.txt": "one\n" }, ["home"])
        const home = path.join(tmp.path, "home")
        const result = yield* run({ tmp: tmp.path, home, location: home, snapshots: true })
        expect(result.captured).toBe(true)
        expect(result.toasts).toEqual([])
      }),
    ).pipe(Effect.provide(PluginTestLayer)),
  )

  it.live("leaves a project repository under the home folder alone", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* setup(tmp.path, { "home/project/app.ts": "x\n" }, ["home", "home/project"])
        const home = path.join(tmp.path, "home")
        const result = yield* run({ tmp: tmp.path, home, location: path.join(home, "project") })
        expect(result.captured).toBe(true)
        expect(result.toasts).toEqual([])
      }),
    ).pipe(Effect.provide(PluginTestLayer)),
  )

  it.live("steps back when snapshots are set explicitly while running", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* setup(tmp.path, { "home/notes.txt": "one\n" }, ["home"])
        const home = path.join(tmp.path, "home")
        yield* Effect.gen(function* () {
          const snapshot = yield* Snapshot.Service
          const bus = yield* Bus.Service
          const config = yield* Config.Test
          const plugins = yield* Plugin.Service
          yield* config.setEntries([])
          const host = yield* PluginHost.make(plugins, "test")
          yield* ConfigSnapshotPlugin.Plugin.effect(host)
          yield* ConfigHomeGitGuardPlugin.Plugin.effect(host)
          expect(yield* snapshot.capture()).toBeUndefined()

          yield* config.setEntries([new Document({ type: "document", info: new Info({ snapshots: true }) })])
          yield* bus.publish(Event.Updated, {})
          for (let attempt = 0; attempt < 200; attempt++) {
            if ((yield* snapshot.capture()) !== undefined) return
            yield* Effect.sleep("10 millis")
          }
          return yield* Effect.die(new Error("Timed out waiting for the guard to step back"))
        }).pipe(Effect.provide(layer({ tmp: tmp.path, home, location: home })))
      }),
    ).pipe(Effect.provide(PluginTestLayer)),
  )

  it.live("also guards a home folder that is a linked worktree, whose .git is a file", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        const main = path.join(tmp.path, "main")
        const home = path.join(tmp.path, "home")
        yield* Effect.promise(async () => {
          await fs.mkdir(main)
          await fs.writeFile(path.join(main, "readme.md"), "x\n")
          await $`git init -q`.cwd(main).quiet()
          await $`git -c user.email=t@t -c user.name=t -c core.fsmonitor=false add .`.cwd(main).quiet()
          await $`git -c user.email=t@t -c user.name=t commit -qm init`.cwd(main).quiet()
          await $`git worktree add -q ${home}`.cwd(main).quiet()
        })
        expect((yield* Effect.promise(() => fs.stat(path.join(home, ".git")))).isFile()).toBe(true)
        // Only the capture matters here; sessions need a project row that a linked worktree does not get in this layer.
        const captured = yield* Effect.gen(function* () {
          const snapshot = yield* Snapshot.Service
          const config = yield* Config.Test
          const plugins = yield* Plugin.Service
          yield* config.setEntries([])
          const host = yield* PluginHost.make(plugins, "test")
          yield* ConfigSnapshotPlugin.Plugin.effect(host)
          yield* ConfigHomeGitGuardPlugin.Plugin.effect(host)
          return (yield* snapshot.capture()) !== undefined
        }).pipe(Effect.provide(layer({ tmp: tmp.path, home, location: home })))
        expect(captured).toBe(false)
      }),
    ).pipe(Effect.provide(PluginTestLayer)),
  )
})
