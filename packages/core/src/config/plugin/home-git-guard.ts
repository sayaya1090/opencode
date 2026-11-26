export * as ConfigHomeGitGuardPlugin from "./home-git-guard.js"

import { define } from "@opencode/plugin/effect/plugin"
import { TuiEvent } from "@opencode/schema/tui-event"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Effect, Stream } from "effect"
import path from "path"
import { Bus } from "../../bus.js"
import { Config } from "../../config.js"
import { Location } from "../../location.js"
import { Snapshot } from "../../snapshot.js"
import { ConfigEntryObserver } from "./entry-observer.js"

export const MESSAGE =
  'Your home folder is a Git repository, so undo snapshots are off to keep replies from hanging. Open a project folder, or set "snapshots": true to turn them back on.'

// LOCAL PATCH (sayaya1090/opencode): see FORK.md. Revisit once upstream bounds snapshot scans (#65239, #62442).
// A home folder that is a Git repository makes every pre-turn snapshot walk the whole home directory, which can
// stall replies without an error. Unless the user set `snapshots` explicitly, turn snapshots off there and say so.
export const Plugin = define({
  id: "opencode.config.home-git-guard",
  effect: Effect.fn(function* (ctx) {
    const config = yield* Config.Service
    const snapshot = yield* Snapshot.Service
    const bus = yield* Bus.Service
    const home = yield* isHomeRepository
    const loaded = yield* ConfigEntryObserver.observe(config, ctx.event, snapshot.reload())
    const guarded = () => home && Config.latest(loaded.entries, "snapshots") === undefined
    // The toast is ephemeral: a client only shows it while it is subscribed and already on that Location, which is
    // not yet true while the plugin activates or the first session is being created. Warn after each session's first
    // step instead, so a client that missed one warning sees the next. Subscribing before snapshots turn off means the
    // first guarded turn is never missed.
    const warned = new Set<string>()
    yield* ctx.event.subscribe({ types: ["session.step.ended"] }).pipe(
      Stream.filter((event) => guarded() && !warned.has(event.data.sessionID)),
      Stream.runForEach((event) =>
        Effect.andThen(
          Effect.sync(() => warned.add(event.data.sessionID)),
          bus.publish(TuiEvent.ToastShow, {
            title: "Snapshots turned off",
            message: MESSAGE,
            variant: "warning",
            duration: 15_000,
          }),
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* snapshot.transform((editor) => {
      if (guarded()) editor.configure(false)
    })
  }),
})

// Captures are scoped to the Location directory, so only a Location at the home folder itself walks the whole home
// repository; a subfolder scans just that subfolder. The nearest `.git` is found the same way Git discovery does.
const isHomeRepository = Effect.gen(function* () {
  const location = yield* Location.Service
  if (location.vcs?.type !== "git") return false
  const global = yield* Global.Service
  const fs = yield* FSUtil.Service
  const real = (target: string) => fs.realPath(target).pipe(Effect.orElseSucceed(() => path.resolve(target)))
  const home = yield* real(global.home)
  if ((yield* real(location.directory)) !== home) return false
  const dotGit = yield* fs.up({ targets: [".git"], start: location.directory, mode: "first" }).pipe(
    Effect.map((matches) => matches[0]),
    Effect.orElseSucceed(() => undefined),
  )
  return dotGit !== undefined && (yield* real(path.dirname(dotGit))) === home
})
