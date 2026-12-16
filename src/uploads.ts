/**
 * @file src/uploads.ts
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

import { HttpClient, HttpClientRequest } from '@effect/platform'
import { Duration, Effect } from 'effect'
import { McpCallFailed } from './errors.js'
import { connectionCode } from './mcp.js'

// The upload of one attachment's bytes to T3 Code. T3 hands out a signed path
// for each attachment; the path is the permission, so no token is sent. The
// bytes only ever go to the origin of the T3 server this program signed in
// to, which the locator has already checked is a loopback address.

/** The path T3 gives for an upload; anything else is not sent to. */
const UPLOAD_PATH = /^\/api\/attachments\/upload\/[\w.-]+$/

/** The longest one upload may take. */
const UPLOAD_LIMIT = Duration.seconds(30)

/**
 * How an upload ended: stored, or refused because its signed path expired, so
 * a new path must be asked for.
 *
 * @example
 * ```ts
 * import type { UploadOutcome } from './uploads.js'
 *
 * const outcome: UploadOutcome = 'uploaded'
 * ```
 */
export type UploadOutcome = 'uploaded' | 'expired'

/**
 * Builds the address an attachment is uploaded to from the signed-in
 * origin and the path T3 gave, refusing a path of another shape.
 *
 * @example
 * ```ts
 * import { uploadAddress } from './uploads.js'
 *
 * uploadAddress('http://127.0.0.1:3773', '/api/attachments/upload/abc.def') // => 'http://127.0.0.1:3773/api/attachments/upload/abc.def'
 * uploadAddress('http://127.0.0.1:3773', 'https://elsewhere.example/upload') // => undefined
 * ```
 * @param origin - The origin of the signed-in T3 server.
 * @param relativeUrl - The upload path T3 gave.
 * @returns The address, or undefined for a path this program does not send to.
 */
export function uploadAddress(origin: string, relativeUrl: string): string | undefined {
  return UPLOAD_PATH.test(relativeUrl) ? origin + relativeUrl : undefined
}

/**
 * Sends one attachment's bytes to its upload address with a POST, with no
 * token. T3 answers 204 once stored; 409 means it was stored already; 404
 * means the signed path expired. Anything else fails with one sentence.
 *
 * @example
 * ```ts
 * import { NodeHttpClient } from '@effect/platform-node'
 * import { Effect } from 'effect'
 * import { uploadBytes } from './uploads.js'
 *
 * const upload = uploadBytes('http://127.0.0.1:3773/api/attachments/upload/abc.def', new Uint8Array([1, 2, 3])).pipe(Effect.provide(NodeHttpClient.layer))
 * ```
 * @param address - The upload address from {@link uploadAddress}.
 * @param bytes - The attachment's bytes.
 * @returns Whether the bytes were stored or the address expired.
 */
export function uploadBytes(address: string, bytes: Uint8Array): Effect.Effect<UploadOutcome, McpCallFailed, HttpClient.HttpClient> {
  return Effect.gen(
    /**
     * Posts the bytes and reads the status.
     *
     * @returns The outcome.
     */
    function* () {
      const client = yield* HttpClient.HttpClient
      const response = yield* client.execute(HttpClientRequest.post(address).pipe(HttpClientRequest.bodyUint8Array(bytes, 'application/octet-stream')))
      if ((response.status >= 200 && response.status <= 299) || response.status === 409) return 'uploaded' as const
      if (response.status === 404) return 'expired' as const
      return yield* new McpCallFailed({ method: 'upload', message: 'T3 Code refused the attachment upload with status ' + String(response.status) + '.' })
    },
  ).pipe(
    Effect.catchTags({
      /**
       * Reports a server that did not answer.
       *
       * @param error - The transport failure.
       * @returns The failure shown to the user.
       */
      RequestError: (error) => new McpCallFailed({ method: 'upload', code: connectionCode(error.cause), message: 'T3 Code did not answer the attachment upload.' }),
      /**
       * Reports an answer that could not be read.
       *
       * @returns The failure shown to the user.
       */
      ResponseError: () => new McpCallFailed({ method: 'upload', message: 'The answer to the attachment upload could not be read.' }),
    }),
    Effect.timeoutFail({
      duration: UPLOAD_LIMIT,
      /**
       * Reports an upload that took too long.
       *
       * @returns The failure shown to the user.
       */
      onTimeout: () => new McpCallFailed({ method: 'upload', message: 'T3 Code did not take the attachment within ' + String(Duration.toSeconds(UPLOAD_LIMIT)) + ' seconds.' }),
    }),
  )
}
