/**
 * @file src/environment.ts
 *
 * Copyright 2026 Jonathan Stevens trading as Resnovas. All rights reserved.
 * Licensed under the Fair Core License, Version 1.0, MIT Future License
 * (FCL-1.0-MIT); see LICENSE. You may not move, change, disable or circumvent
 * the licence key functionality, or modify any part of the software that the
 * licence key protects.
 *
 * Contributions are made under the Developer Certificate of Origin (DCO.md) and
 * the Contributing Guidelines (CONTRIBUTING.md), subject to the Code of Conduct
 * (CODE_OF_CONDUCT.md) and the Cooperation Commitment (COOPERATION_COMMITMENT.md).
 *
 * DELETING THIS NOTICE AUTOMATICALLY VOIDS YOUR LICENSE.
 */

import { Config, Duration, Effect, Option } from 'effect'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SessionFailed } from './errors.js'

/**
 * Reads an environment variable through Effect's configuration, treating an
 * empty value as unset.
 *
 * @example
 * ```ts
 * import { optionalVariable } from './environment.js'
 *
 * const stateHome = optionalVariable('XDG_STATE_HOME')
 * ```
 * @param name - The variable to read.
 * @returns The value when it is set and not empty.
 */
export const optionalVariable = (name: string): Effect.Effect<Option.Option<string>> =>
  Config.option(Config.nonEmptyString(name)).pipe(Effect.orElseSucceed(Option.none))

/**
 * The user's home folder on one platform, found the way Node's `os.homedir()`
 * finds it, which is what T3 Code and Linear's worker use: `USERPROFILE`
 * first on Windows, `HOME` first elsewhere, then the other variable, then
 * what Node reports. On Windows a `HOME` set by a Unix-style shell can point
 * somewhere else, so it only counts when `USERPROFILE` is missing.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { homeDirectoryFor } from './environment.js'
 *
 * const home = Effect.runSync(homeDirectoryFor('win32'))
 * ```
 * @param platform - The operating system, as `process.platform` names it.
 * @returns The home folder.
 */
export function homeDirectoryFor(platform: NodeJS.Platform): Effect.Effect<string> {
  const [first, second] = platform === 'win32' ? (['USERPROFILE', 'HOME'] as const) : (['HOME', 'USERPROFILE'] as const)
  return Effect.gen(
    /**
     * Picks the first home folder that is set.
     *
     * @returns The home folder.
     */
    function* () {
      const preferred = yield* optionalVariable(first)
      if (Option.isSome(preferred)) return preferred.value
      const other = yield* optionalVariable(second)
      return Option.isSome(other) ? other.value : homedir()
    },
  )
}

/**
 * The user's home folder on this platform; see {@link homeDirectoryFor}.
 * Tests replace the variables through a config provider.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { homeDirectory } from './environment.js'
 *
 * const home = Effect.runSync(homeDirectory)
 * ```
 */
export const homeDirectory: Effect.Effect<string> = homeDirectoryFor(process.platform)

/**
 * T3 Code's home folder: `T3CODE_HOME` when set, otherwise `.t3` in the user's
 * home folder. T3 uses the same rule on every operating system.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { t3HomeDirectory } from './environment.js'
 *
 * const t3Home = Effect.runSync(t3HomeDirectory)
 * ```
 */
export const t3HomeDirectory: Effect.Effect<string> = Effect.gen(
  /**
   * Prefers the override, then falls back to the default location.
   *
   * @returns The T3 home folder.
   */
  function* () {
    const configured = yield* optionalVariable('T3CODE_HOME')
    return Option.isSome(configured) ? configured.value : join(yield* homeDirectory, '.t3')
  },
)

/**
 * The explicit path to the `t3` command from `T3_LINEAR_T3_BIN`, if any.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { t3BinaryOverride } from './environment.js'
 *
 * const override = Effect.runSync(t3BinaryOverride)
 * ```
 */
export const t3BinaryOverride: Effect.Effect<Option.Option<string>> = optionalVariable('T3_LINEAR_T3_BIN')

/**
 * The folders on `PATH` (or `Path` on Windows), in order.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { searchPath } from './environment.js'
 *
 * const folders = Effect.runSync(searchPath)
 * ```
 */
export const searchPath: Effect.Effect<ReadonlyArray<string>> = Effect.gen(
  /**
   * Splits the first search path variable that is set on the platform separator.
   *
   * @returns The folders, without empty entries.
   */
  function* () {
    const upper = yield* optionalVariable('PATH')
    const value = Option.isSome(upper) ? upper : yield* optionalVariable('Path')
    if (Option.isNone(value)) return []
    return value.value.split(process.platform === 'win32' ? ';' : ':').filter(Boolean)
  },
)

/**
 * Which models the worker is offered: favourites (the default) or every listed model.
 *
 * @example
 * ```ts
 * import type { ModelsMode } from './environment.js'
 *
 * const mode: ModelsMode = 'all'
 * ```
 */
export type ModelsMode = 'favorites' | 'all'

/**
 * The model list mode from `T3_LINEAR_MODELS`. Anything other than `all`
 * means favourites.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { modelsMode } from './environment.js'
 *
 * Effect.runSync(modelsMode) // => 'favorites'
 * ```
 */
export const modelsMode: Effect.Effect<ModelsMode> = Effect.map(optionalVariable('T3_LINEAR_MODELS'), toModelsMode)

/**
 * Maps the raw variable to a mode.
 *
 * @param value - The variable's value, when set.
 * @returns `all` only when asked for exactly, otherwise `favorites`.
 */
function toModelsMode(value: Option.Option<string>): ModelsMode {
  return Option.isSome(value) && value.value.trim().toLowerCase() === 'all' ? 'all' : 'favorites'
}

/**
 * T3's runtime modes: how much a thread's agent may do without asking.
 *
 * @example
 * ```ts
 * import { RUNTIME_MODES } from './environment.js'
 *
 * RUNTIME_MODES.includes('full-access') // => true
 * ```
 */
export const RUNTIME_MODES = ['approval-required', 'auto-accept-edits', 'auto', 'full-access'] as const

/**
 * One of T3's runtime modes.
 *
 * @example
 * ```ts
 * import type { RuntimeMode } from './environment.js'
 *
 * const mode: RuntimeMode = 'full-access'
 * ```
 */
export type RuntimeMode = (typeof RUNTIME_MODES)[number]

/**
 * The runtime mode for new T3 threads from `T3_LINEAR_RUNTIME_MODE`:
 * `full-access` when unset, because T3's approval requests cannot be answered
 * from Linear. Only T3's four modes are accepted; any other value fails with
 * a sentence naming them.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { runtimeMode } from './environment.js'
 *
 * Effect.runSync(runtimeMode) // => 'full-access'
 * ```
 */
export const runtimeMode: Effect.Effect<RuntimeMode, SessionFailed> = Effect.flatMap(optionalVariable('T3_LINEAR_RUNTIME_MODE'), toRuntimeMode)

/**
 * Checks the raw variable against T3's runtime modes.
 *
 * @param value - The variable's value, when set.
 * @returns The mode, or the failure naming the accepted values.
 */
function toRuntimeMode(value: Option.Option<string>): Effect.Effect<RuntimeMode, SessionFailed> {
  if (Option.isNone(value)) return Effect.succeed('full-access')
  const wanted = value.value.trim().toLowerCase()
  for (const mode of RUNTIME_MODES) {
    if (mode === wanted) return Effect.succeed(mode)
  }
  return Effect.fail(new SessionFailed({ message: 'T3_LINEAR_RUNTIME_MODE is ' + value.value + ', but it must be one of ' + RUNTIME_MODES.join(', ') + '.' }))
}

/**
 * Whether the worker's instructions reach the T3 thread, from
 * `T3_LINEAR_INSTRUCTIONS`: `none` drops them; anything else, or no value,
 * forwards them with a note that Linear's tools are missing in T3.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { instructionsMode } from './environment.js'
 *
 * Effect.runSync(instructionsMode) // => 'forward'
 * ```
 */
export const instructionsMode: Effect.Effect<'forward' | 'none'> = Effect.map(optionalVariable('T3_LINEAR_INSTRUCTIONS'), toInstructionsMode)

/**
 * Maps the raw variable to a mode.
 *
 * @param value - The variable's value, when set.
 * @returns `none` only when asked for exactly, otherwise `forward`.
 */
function toInstructionsMode(value: Option.Option<string>): 'forward' | 'none' {
  return Option.isSome(value) && value.value.trim().toLowerCase() === 'none' ? 'none' : 'forward'
}

/** How long a session keeps trying to reach T3 Code again when no limit is set. */
const DEFAULT_RECONNECT_SECONDS = 60

/**
 * How long a session keeps trying to sign in to T3 Code again after T3 stops
 * answering or refuses the token, from `T3_LINEAR_RECONNECT_SECONDS`: a
 * positive number of seconds, fractions allowed, 60 when unset or not a
 * positive number.
 *
 * @example
 * ```ts
 * import { Duration, Effect } from 'effect'
 * import { reconnectLimit } from './environment.js'
 *
 * Duration.toSeconds(Effect.runSync(reconnectLimit)) // => 60
 * ```
 */
export const reconnectLimit: Effect.Effect<Duration.Duration> = Effect.map(optionalVariable('T3_LINEAR_RECONNECT_SECONDS'), toReconnectLimit)

/**
 * Maps the raw variable to a time limit.
 *
 * @param value - The variable's value, when set.
 * @returns The limit; the default for a value that is not a positive number.
 */
function toReconnectLimit(value: Option.Option<string>): Duration.Duration {
  const seconds = Option.isSome(value) ? Number(value.value.trim()) : Number.NaN
  return Duration.seconds(Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_RECONNECT_SECONDS)
}

/** How often, in seconds, an open session looks at its thread between Linear prompts when no value is set. */
const DEFAULT_WATCH_SECONDS = 5

/**
 * How often an open session looks at its T3 thread between Linear prompts,
 * for runs started in T3 Code, from `T3_LINEAR_WATCH_SECONDS`: a number of
 * seconds, fractions allowed, 5 when unset or not a number. `0` turns the
 * watching off, and with it everything that relays runs started in T3.
 *
 * @example
 * ```ts
 * import { Duration, Effect, Option } from 'effect'
 * import { watchInterval } from './environment.js'
 *
 * Option.map(Effect.runSync(watchInterval), Duration.toSeconds) // => Option.some(5)
 * ```
 */
export const watchInterval: Effect.Effect<Option.Option<Duration.Duration>> = Effect.map(optionalVariable('T3_LINEAR_WATCH_SECONDS'), toWatchInterval)

/**
 * Maps the raw variable to an interval.
 *
 * @param value - The variable's value, when set.
 * @returns The interval, or none when watching is off.
 */
function toWatchInterval(value: Option.Option<string>): Option.Option<Duration.Duration> {
  const seconds = Option.isSome(value) && value.value.trim() !== '' ? Number(value.value.trim()) : Number.NaN
  if (!Number.isFinite(seconds) || seconds < 0) return Option.some(Duration.seconds(DEFAULT_WATCH_SECONDS))
  return seconds === 0 ? Option.none() : Option.some(Duration.seconds(seconds))
}

/**
 * The folder where this program keeps its own small state, such as which T3
 * thread replaced the thread of a resumed session: `T3_LINEAR_STATE_HOME`
 * when set, else `.t3-linear-worker` in the user's home folder. It is never a
 * T3 Code or Linear folder.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { stateDirectory } from './environment.js'
 *
 * const folder = Effect.runSync(stateDirectory)
 * ```
 */
export const stateDirectory: Effect.Effect<string> = Effect.gen(
  /**
   * Prefers the override, then falls back to the home folder.
   *
   * @returns The state folder.
   */
  function* () {
    const configured = yield* optionalVariable('T3_LINEAR_STATE_HOME')
    return Option.isSome(configured) ? configured.value : join(yield* homeDirectory, '.t3-linear-worker')
  },
)
