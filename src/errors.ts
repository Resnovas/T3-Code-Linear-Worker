/**
 * @file src/errors.ts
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

import { Data } from 'effect'

// Every failure carries its message as one plain sentence, because the worker
// shows it to the user as it is. Messages never contain a token or a pairing code.

/**
 * T3 Code is not running, or its runtime file cannot be trusted.
 *
 * @example
 * ```ts
 * import { T3NotRunning } from './errors.js'
 *
 * new T3NotRunning({ message: 'T3 Code is not running.' }).message // => 'T3 Code is not running.'
 * ```
 */
export class T3NotRunning extends Data.TaggedError('T3NotRunning')<{ readonly message: string }> {}

/**
 * The runtime file names an origin that is not on this computer, so the
 * pairing code and the bearer token are not sent to it.
 *
 * @example
 * ```ts
 * import { T3OriginRefused } from './errors.js'
 *
 * new T3OriginRefused({ origin: 'http://192.0.2.1:3773', message: 'Refused.' })._tag // => 'T3OriginRefused'
 * ```
 */
export class T3OriginRefused extends Data.TaggedError('T3OriginRefused')<{ readonly origin: string; readonly message: string }> {}

/**
 * No `t3` command was found in any of the places this program looks.
 *
 * @example
 * ```ts
 * import { T3BinaryNotFound } from './errors.js'
 *
 * new T3BinaryNotFound({ searched: ['/home/a/.t3/bin/t3'], message: 'Not found.' }).searched.length // => 1
 * ```
 */
export class T3BinaryNotFound extends Data.TaggedError('T3BinaryNotFound')<{ readonly searched: ReadonlyArray<string>; readonly message: string }> {}

/**
 * The `t3` command ran but did not give a usable answer.
 *
 * @example
 * ```ts
 * import { T3CommandFailed } from './errors.js'
 *
 * new T3CommandFailed({ message: 'The t3 command exited with code 1.' })._tag // => 'T3CommandFailed'
 * ```
 */
export class T3CommandFailed extends Data.TaggedError('T3CommandFailed')<{ readonly message: string }> {}

/**
 * T3 Code refused one step of the sign-in.
 *
 * @example
 * ```ts
 * import { SignInRefused } from './errors.js'
 *
 * new SignInRefused({ step: 'token', message: 'T3 Code refused the sign-in at the token step (status 400).' }).step // => 'token'
 * ```
 */
export class SignInRefused extends Data.TaggedError('SignInRefused')<{ readonly step: string; readonly message: string }> {}

/**
 * A call to T3's MCP endpoint failed or answered with something this program
 * cannot read.
 *
 * @example
 * ```ts
 * import { McpCallFailed } from './errors.js'
 *
 * new McpCallFailed({ method: 'initialize', message: 'The T3 Code MCP call initialize failed (status 500).' }).method // => 'initialize'
 * ```
 */
export class McpCallFailed extends Data.TaggedError('McpCallFailed')<{
  readonly method: string
  readonly message: string
  /** T3's error code, such as `thread_not_found`, when a tool reported a failure of its own. */
  readonly code?: string
}> {}

/**
 * A Linear session could not be opened, resumed or run in T3 Code for a reason
 * this program found itself, such as a folder that does not exist or a setting
 * with a value it does not accept.
 *
 * @example
 * ```ts
 * import { SessionFailed } from './errors.js'
 *
 * new SessionFailed({ message: 'T3 Code offers no models to run a session with.' })._tag // => 'SessionFailed'
 * ```
 */
export class SessionFailed extends Data.TaggedError('SessionFailed')<{ readonly message: string }> {}

/**
 * A resumed session's T3 thread is gone, or cannot carry on and could not be
 * replaced, so the worker must start a new session. The message says why.
 *
 * @example
 * ```ts
 * import { ThreadGone } from './errors.js'
 *
 * new ThreadGone({ message: 'The T3 thread for this session was not found.' })._tag // => 'ThreadGone'
 * ```
 */
export class ThreadGone extends Data.TaggedError('ThreadGone')<{ readonly message: string }> {}

/**
 * The worker closed standard input while a request was still being answered,
 * so the work was stopped and any sign-in it held was revoked.
 *
 * @example
 * ```ts
 * import { InputEnded } from './errors.js'
 *
 * new InputEnded({ message: 'Linear stopped waiting.' })._tag // => 'InputEnded'
 * ```
 */
export class InputEnded extends Data.TaggedError('InputEnded')<{ readonly message: string }> {}

/**
 * A local settings file exists but could not be read as JSON of the expected shape.
 *
 * @example
 * ```ts
 * import { SettingsUnreadable } from './errors.js'
 *
 * new SettingsUnreadable({ path: '/tmp/x.json', message: '/tmp/x.json could not be read.' }).path // => '/tmp/x.json'
 * ```
 */
export class SettingsUnreadable extends Data.TaggedError('SettingsUnreadable')<{ readonly path: string; readonly message: string }> {}

/**
 * Every failure that means T3 Code cannot be reached or refused this program.
 * The agent answers these on `session/new` with JSON-RPC code -32000, which the
 * worker treats as signed out.
 *
 * @example
 * ```ts
 * import { T3NotRunning, type T3Unavailable } from './errors.js'
 *
 * const failure: T3Unavailable = new T3NotRunning({ message: 'T3 Code is not running.' })
 * ```
 */
export type T3Unavailable = T3NotRunning | T3OriginRefused | T3BinaryNotFound | T3CommandFailed | SignInRefused
