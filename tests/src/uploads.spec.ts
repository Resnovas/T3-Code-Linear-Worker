/**
 * @file tests/src/uploads.spec.ts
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

import { NodeHttpClient } from '@effect/platform-node'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { UNREACHABLE } from '../../src/mcp.js'
import { uploadAddress, uploadBytes } from '../../src/uploads.js'

// Uploading attachment bytes to T3's signed address, against a synthetic server.

/** Starts a server that answers every upload with the given status and records the bodies. */
const uploadServer = (status: number) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const bodies: Array<{ readonly body: Buffer; readonly authorization: string | undefined }> = []
      const server = createServer((request, response) => {
        const chunks: Array<Buffer> = []
        request.on('data', (chunk: Buffer) => chunks.push(chunk))
        request.on('end', () => {
          bodies.push({ body: Buffer.concat(chunks), authorization: request.headers.authorization })
          response.writeHead(status)
          response.end()
        })
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      return { server, bodies, origin: 'http://127.0.0.1:' + String((server.address() as AddressInfo).port) }
    }),
    ({ server }) => Effect.promise(() => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })),
  )

describe('uploadAddress', () => {
  it('joins the origin and an upload path, and refuses any other path', () => {
    expect(uploadAddress('http://127.0.0.1:1', '/api/attachments/upload/abc.def-1_2')).toBe('http://127.0.0.1:1/api/attachments/upload/abc.def-1_2')
    expect(uploadAddress('http://127.0.0.1:1', '/api/attachments/upload/../x')).toBeUndefined()
    expect(uploadAddress('http://127.0.0.1:1', 'https://elsewhere.example/api/attachments/upload/a')).toBeUndefined()
  })
})

describe('uploadBytes', () => {
  it.scopedLive('posts the exact bytes without a token and reads stored, already stored and expired', () =>
    Effect.gen(function* () {
      const bytes = new Uint8Array([9, 8, 7])
      for (const [status, outcome] of [[204, 'uploaded'], [409, 'uploaded'], [404, 'expired']] as const) {
        const server = yield* uploadServer(status)
        expect(yield* uploadBytes(server.origin + '/api/attachments/upload/a.b', bytes)).toBe(outcome)
        expect(server.bodies).toStrictEqual([{ body: Buffer.from(bytes), authorization: undefined }])
      }
    }).pipe(Effect.provide(NodeHttpClient.layer)))

  it.scopedLive('fails with a sentence on another status, and as unreachable when nothing answers', () =>
    Effect.gen(function* () {
      const server = yield* uploadServer(500)
      const refused = yield* Effect.flip(uploadBytes(server.origin + '/api/attachments/upload/a.b', new Uint8Array([1])))
      expect(refused.message).toBe('T3 Code refused the attachment upload with status 500.')
      const unreachable = yield* Effect.flip(uploadBytes('http://127.0.0.1:9/api/attachments/upload/a.b', new Uint8Array([1])))
      expect(unreachable.code).toBe(UNREACHABLE)
    }).pipe(Effect.provide(NodeHttpClient.layer)))
})
