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

import { Config, Effect, Option } from 'effect'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Reads an environment variable through Effect's configuration, treating an
 * empty value as unset.
 *
 * @param name - The variable to read.
 * @returns The value when it is set and not empty.
 */
const optionalVariable = (name: string): Effect.Effect<Option.Option<string>> =>
  Config.option(Config.nonEmptyString(name)).pipe(Effect.orElseSucceed(Option.none))

/**
 * The user's home folder: `HOME`, then `USERPROFILE`, then what Node reports.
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
export const homeDirectory: Effect.Effect<string> = Effect.gen(
  /**
   * Picks the first home folder that is set.
   *
   * @returns The home folder.
   */
  function* () {
    const home = yield* optionalVariable('HOME')
    if (Option.isSome(home)) return home.value
    const profile = yield* optionalVariable('USERPROFILE')
    return Option.isSome(profile) ? profile.value : homedir()
  },
)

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
