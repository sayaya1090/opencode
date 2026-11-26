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
import { Snapshot } from "@opencode/core/snapshot"
import { Document, Info } from "@opencode/schema/config"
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
    const beforeSession = [...toasts]
    // Two sessions in a row: the warning belongs to the first one only.
    for (const n of [1, 2])
      yield* bus.publish(SessionEvent.Created, {
        sessionID: Session.ID.make(`ses_home_git_guard_${n}`),
        location: Location.Ref.make({ directory: AbsolutePath.make(input.location) }),
        projectID: Project.ID.global,
        slug: `guard-${n}`,
        version: "test",
      })
    yield* Effect.sleep("50 millis")
    return { captured, beforeSession, toasts }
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
  it.live("turns snapshots off and warns when the home folder is the repository", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* setup(tmp.path, { "home/notes.txt": "one\n" }, ["home"])
        const home = path.join(tmp.path, "home")
        const result = yield* run({ tmp: tmp.path, home, location: home })
        expect(result.captured).toBe(false)
        expect(result.beforeSession).toEqual([])
        expect(result.toasts).toEqual([ConfigHomeGitGuardPlugin.MESSAGE])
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
})
