/**
 * @file src/t3-client.ts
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


import { FileSystem, HttpClient } from '@effect/platform'
import { CommandExecutor } from '@effect/platform/CommandExecutor'
import { Context, Effect, Layer, type Scope } from 'effect'
import type { Capabilities } from './capabilities.js'
import type { McpCallFailed, T3BinaryNotFound, T3NotRunning, T3OriginRefused, T3Unavailable } from './errors.js'
import { locateT3, type T3Server } from './locator.js'
import { connectMcp, listProjects, type McpConnection, readCapabilities, type T3Project } from './mcp.js'
import { revokeToken, signIn, type T3Session } from './sign-in.js'
import { findT3Binary } from './t3-binary.js'
import { callT3, type ToolCall } from './threads.js'
import { uploadBytes, type UploadOutcome } from './uploads.js'

/**
 * Everything this program asks of T3 Code, as one service. The agent and
 * `doctor` depend on this tag rather than on HTTP, files and processes, so a
 * test can replace T3 with a layer of its own.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { T3Client } from './t3-client.js'
 *
 * const running = Effect.flatMap(T3Client, (t3) => t3.locate)
 * ```
 */
export interface T3ClientShape {
  /** Finds the running T3 server through its runtime file and checks it can be trusted. */
  readonly locate: Effect.Effect<T3Server, T3NotRunning | T3OriginRefused>
  /** Finds the `t3` command. */
  readonly findBinary: Effect.Effect<string, T3BinaryNotFound>
  /** Signs in for as long as the scope stays open; closing the scope revokes the token. */
  readonly signIn: (server: T3Server) => Effect.Effect<T3Session, T3Unavailable, Scope.Scope>
  /** Opens an MCP conversation with a signed-in session. */
  readonly connect: (session: T3Session) => Effect.Effect<McpConnection, McpCallFailed>
  /** Reads T3's providers and models. */
  readonly capabilities: (connection: McpConnection) => Effect.Effect<Capabilities, McpCallFailed>
  /** Lists T3's projects. */
  readonly projects: (connection: McpConnection) => Effect.Effect<ReadonlyArray<T3Project>, McpCallFailed>
  /** Calls one T3 tool, such as sending a message to a thread, and decodes its answer. */
  readonly call: <A>(connection: McpConnection, call: ToolCall<A>) => Effect.Effect<A, McpCallFailed>
  /** Sends an attachment's bytes to the upload address T3 gave for it. */
  readonly upload: (address: string, bytes: Uint8Array) => Effect.Effect<UploadOutcome, McpCallFailed>
  /** Revokes a token, at an origin that may differ from the one it was issued at; a failure is ignored. */
  readonly revoke: (session: T3Session) => Effect.Effect<void>
}

/** The platform services the live T3 client is built from. */
type Platform = HttpClient.HttpClient | FileSystem.FileSystem | CommandExecutor

/**
 * The T3 Code service tag. {@link T3Client.layer} is the live client, built on
 * the HTTP client, the file system and the process runner.
 *
 * @example
 * ```ts
 * import { NodeContext, NodeHttpClient } from '@effect/platform-node'
 * import { Effect, Layer } from 'effect'
 * import { T3Client } from './t3-client.js'
 *
 * const live = T3Client.layer.pipe(Layer.provide(Layer.merge(NodeContext.layer, NodeHttpClient.layer)))
 * const running = Effect.flatMap(T3Client, (t3) => t3.locate).pipe(Effect.provide(live))
 * ```
 */
export class T3Client extends Context.Tag('@resnovas/t3-code-linear-worker/T3Client')<T3Client, T3ClientShape>() {
  /** The live client, talking to the T3 server and `t3` command on this computer. */
  static readonly layer: Layer.Layer<T3Client, never, Platform> = Layer.effect(
    T3Client,
    Effect.map(
      // Only these three services are kept: the context a layer is built in
      // can also hold a scope, which must never replace the caller's.
      Effect.map(Effect.context<Platform>(), Context.pick(HttpClient.HttpClient, FileSystem.FileSystem, CommandExecutor)),
      /**
       * Binds each operation to the platform services it runs with.
       *
       * @param platform - The HTTP client, file system and process runner.
       * @returns The client.
       */
      (platform): T3ClientShape => ({
        locate: Effect.provide(locateT3, platform),
        findBinary: Effect.provide(findT3Binary, platform),
        /**
         * Signs in to a trusted server.
         *
         * @param server - The trusted T3 server.
         * @returns The session, valid until the scope closes.
         */
        signIn: (server) => Effect.provide(signIn(server), platform),
        /**
         * Opens an MCP conversation.
         *
         * @param session - The signed-in session.
         * @returns The conversation.
         */
        connect: (session) => Effect.provide(connectMcp(session), platform),
        /**
         * Reads the capabilities.
         *
         * @param connection - The MCP conversation.
         * @returns T3's providers and their models.
         */
        capabilities: (connection) => Effect.provide(readCapabilities(connection), platform),
        /**
         * Lists the projects.
         *
         * @param connection - The MCP conversation.
         * @returns Every T3 project, in T3 order.
         */
        projects: (connection) => Effect.provide(listProjects(connection), platform),
        /**
         * Calls a tool.
         *
         * @param connection - The MCP conversation.
         * @param toolCall - The tool, its arguments and the decoder for its answer.
         * @returns The decoded answer.
         */
        call: (connection, toolCall) => Effect.provide(callT3(connection, toolCall), platform),
        /**
         * Uploads an attachment.
         *
         * @param address - The signed upload address at T3's origin.
         * @param bytes - The attachment's bytes.
         * @returns Whether the bytes were stored or the address expired.
         */
        upload: (address, bytes) => Effect.provide(uploadBytes(address, bytes), platform),
        /**
         * Revokes a token.
         *
         * @param session - The origin to ask and the token to revoke.
         * @returns Nothing; a failure is ignored.
         */
        revoke: (session) => Effect.provide(revokeToken(session), platform),
      }),
    ),
  )
}
