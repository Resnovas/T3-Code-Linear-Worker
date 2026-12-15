/**
 * @file src/locator.ts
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

import { FileSystem } from '@effect/platform'
import { Effect, Option, Schema } from 'effect'
import { join } from 'node:path'
import { t3HomeDirectory } from './environment.js'
import { T3NotRunning, T3OriginRefused } from './errors.js'

/** The fields this program reads from T3's `server-runtime.json`; T3 writes more, which are ignored. */
const ServerRuntime = Schema.Struct({
  pid: Schema.Int,
  port: Schema.Int,
  origin: Schema.String,
})

const decodeServerRuntime = Schema.decodeUnknown(Schema.parseJson(ServerRuntime))

/**
 * A running T3 Code server that this program trusts: its process is alive and
 * it listens on the loopback interface.
 *
 * @example
 * ```ts
 * import type { T3Server } from './locator.js'
 *
 * const server: T3Server = { pid: 4242, port: 3773, origin: 'http://127.0.0.1:3773', runtimeFile: '/home/a/.t3/userdata/server-runtime.json' }
 * ```
 */
export interface T3Server {
  /** The server's process id, checked to be alive. */
  readonly pid: number
  /** The port the server listens on. */
  readonly port: number
  /** The server's origin without a trailing slash, for example `http://127.0.0.1:3773`. */
  readonly origin: string
  /** The runtime file the server was found through. */
  readonly runtimeFile: string
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', 'localhost'])

/**
 * Decides whether an origin points at this computer's loopback interface, the
 * only place this program sends a pairing code or a bearer token.
 *
 * @example
 * ```ts
 * import { isLoopbackOrigin } from './locator.js'
 *
 * isLoopbackOrigin('http://127.0.0.1:3773') // => true
 * isLoopbackOrigin('http://192.0.2.1:3773') // => false
 * ```
 * @param origin - The origin from T3's runtime file.
 * @returns True for an http or https origin whose host is 127.0.0.1, ::1 or localhost.
 */
export function isLoopbackOrigin(origin: string): boolean {
  const url = URL.parse(origin)
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) return false
  return LOOPBACK_HOSTS.has(url.hostname.toLowerCase())
}

/**
 * Gives the origin requests are sent to: the origin from the runtime file, with
 * `localhost` replaced by `127.0.0.1`. The name `localhost` is looked up through
 * the hosts file and the resolver, which could point it off this computer; a
 * literal address cannot be redirected that way. T3 Code itself writes
 * `127.0.0.1`.
 *
 * @example
 * ```ts
 * import { pinnedOrigin } from './locator.js'
 *
 * pinnedOrigin('http://localhost:3773/') // => 'http://127.0.0.1:3773'
 * ```
 * @param origin - A loopback origin, as {@link isLoopbackOrigin} accepts.
 * @returns The origin without a trailing slash and with a literal loopback host.
 */
export function pinnedOrigin(origin: string): string {
  const url = URL.parse(origin)
  if (url === null) return origin
  if (url.hostname.toLowerCase() === 'localhost') url.hostname = '127.0.0.1'
  return url.origin
}

/**
 * Checks whether a process is alive and belongs to this user, without
 * affecting it, by sending signal 0. A process owned by another user counts as
 * gone: T3 Code runs as this user and writes its runtime file in this user's
 * T3 home, so such a process is another program that reused the id.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { isProcessAlive } from './locator.js'
 *
 * Effect.runSync(isProcessAlive(process.pid)) // => true
 * ```
 * @param pid - The process id to check.
 * @returns An effect that succeeds with true when this user's process exists.
 */
export function isProcessAlive(pid: number): Effect.Effect<boolean> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return Effect.succeed(false)
  // effect-boundary: process.kill signal-0 probe throws ESRCH or EPERM synchronously
  return Effect.try({
    /**
     * Sends signal 0 to the process.
     *
     * @returns True when the signal could be delivered.
     */
    try: () => process.kill(pid, 0),
    /**
     * Treats every failure, a missing process or one this user may not signal,
     * as not alive.
     *
     * @returns False.
     */
    catch: () => false,
  }).pipe(Effect.as(true), Effect.merge)
}

/** Linux counts process start times in clock ticks of this length, `USER_HZ`, which is 100 on every common architecture. */
const TICKS_PER_SECOND = 100

/** How much earlier than a process start the runtime file may seem to be written, for clock rounding. */
const START_SLACK_MS = 2000

/**
 * Works out when a Linux process started from `/proc/<pid>/stat` and the
 * boot time in `/proc/stat`.
 *
 * @example
 * ```ts
 * import { processStartTime } from './locator.js'
 *
 * processStartTime('42 (t3 server) S 1 42 42 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 500 0', 'btime 1000\n') // => 1005000
 * ```
 * @param processStat - The text of `/proc/<pid>/stat`.
 * @param systemStat - The text of `/proc/stat`.
 * @returns The start time in milliseconds since the epoch, or undefined when either text cannot be read.
 */
export function processStartTime(processStat: string, systemStat: string): number | undefined {
  // The process name, in brackets, can contain spaces; the fields after it are fixed.
  const fields = processStat.slice(processStat.lastIndexOf(')') + 2).split(' ')
  const ticks = Number(fields[19])
  const boot = Number(/^btime (\d+)$/m.exec(systemStat)?.[1])
  if (!Number.isFinite(ticks) || !Number.isFinite(boot)) return undefined
  return boot * 1000 + (ticks * 1000) / TICKS_PER_SECOND
}

/**
 * Tells whether a process started after a time, which means its id was reused
 * after the program that wrote the runtime file exited. Only Linux exposes
 * start times this way; elsewhere, and when they cannot be read, the answer
 * is no.
 *
 * @param pid - The process id from the runtime file.
 * @param writtenAt - When the runtime file was last written.
 * @returns An effect that succeeds with true when the process is newer than the file.
 */
function startedAfter(pid: number, writtenAt: Date): Effect.Effect<boolean, never, FileSystem.FileSystem> {
  return Effect.gen(
    /**
     * Reads the start time and compares it with the file time.
     *
     * @returns Whether the process started after the file was written.
     */
    function* () {
      const fs = yield* FileSystem.FileSystem
      const processStat = yield* fs.readFileString('/proc/' + String(pid) + '/stat')
      const systemStat = yield* fs.readFileString('/proc/stat')
      const started = processStartTime(processStat, systemStat)
      return started !== undefined && started > writtenAt.getTime() + START_SLACK_MS
    },
  ).pipe(Effect.orElseSucceed(
    /**
     * Treats unreadable start times as nothing to compare.
     *
     * @returns False.
     */
    () => false,
  ))
}

/**
 * Reads when a file was last written.
 *
 * @param info - The file's details.
 * @returns The modification time, when the system reports one.
 */
function modifiedTime(info: FileSystem.File.Info): Option.Option<Date> {
  return info.mtime
}

/**
 * Finds the running T3 Code server through `<T3 home>/userdata/server-runtime.json`
 * and decides whether to trust it. This reads no other T3 file: never the
 * secrets folder and never a token.
 *
 * @example
 * ```ts
 * import { NodeContext } from '@effect/platform-node'
 * import { Effect } from 'effect'
 * import { locateT3 } from './locator.js'
 *
 * const server = Effect.runPromise(locateT3.pipe(Effect.provide(NodeContext.layer)))
 * ```
 */
export const locateT3: Effect.Effect<T3Server, T3NotRunning | T3OriginRefused, FileSystem.FileSystem> = Effect.gen(
  /**
   * Reads and checks the runtime file. A missing or unreadable file, a process
   * that has exited, belongs to another user or started after the file was
   * written all mean T3 is not running; a non-loopback origin is refused, and
   * `localhost` is pinned to `127.0.0.1`.
   *
   * @returns The trusted server.
   */
  function* () {
    const fs = yield* FileSystem.FileSystem
    const runtimeFile = join(yield* t3HomeDirectory, 'userdata', 'server-runtime.json')
    const text = yield* fs.readFileString(runtimeFile).pipe(
      Effect.mapError(
        /**
         * Reports a missing runtime file as T3 not running.
         *
         * @returns The failure shown to the user.
         */
        () => new T3NotRunning({ message: 'T3 Code is not running: it has not written ' + runtimeFile + '.' }),
      ),
    )
    const runtime = yield* decodeServerRuntime(text).pipe(
      Effect.mapError(
        /**
         * Reports a runtime file of the wrong shape.
         *
         * @returns The failure shown to the user.
         */
        () => new T3NotRunning({ message: 'T3 Code is not running: ' + runtimeFile + ' could not be read.' }),
      ),
    )
    if (!(yield* isProcessAlive(runtime.pid))) {
      return yield* new T3NotRunning({ message: 'T3 Code is not running: the process named in its runtime file has exited.' })
    }
    const writtenAt = Option.flatMap(yield* Effect.option(fs.stat(runtimeFile)), modifiedTime)
    if (Option.isSome(writtenAt) && (yield* startedAfter(runtime.pid, writtenAt.value))) {
      return yield* new T3NotRunning({ message: 'T3 Code is not running: the process named in its runtime file started after the file was written, so it is another program.' })
    }
    if (!isLoopbackOrigin(runtime.origin)) {
      return yield* new T3OriginRefused({
        origin: runtime.origin,
        message: 'T3 Code listens on ' + runtime.origin + ', which is not a loopback address, so this program will not sign in to it.',
      })
    }
    return { pid: runtime.pid, port: runtime.port, origin: pinnedOrigin(runtime.origin), runtimeFile }
  },
)
