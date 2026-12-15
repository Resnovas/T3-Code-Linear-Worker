/**
 * @file src/sign-in.ts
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

import { FileSystem, HttpClient, HttpClientRequest, HttpClientResponse } from '@effect/platform'
import type { CommandExecutor } from '@effect/platform/CommandExecutor'
import { Duration, Effect, Redacted, Schema, type Scope } from 'effect'
import { createHash, randomBytes } from 'node:crypto'
import { SignInRefused, T3NotRunning, type T3Unavailable } from './errors.js'
import type { T3Server } from './locator.js'
import { findT3Binary, runT3 } from './t3-binary.js'
import { CLIENT_NAME } from './version.js'

/**
 * The longest a revocation may take. Revocation runs while a scope closes, so
 * it bounds how long closing a signed-in scope can take.
 *
 * @example
 * ```ts
 * import { Duration } from 'effect'
 * import { REVOKE_LIMIT } from './sign-in.js'
 *
 * Duration.toSeconds(REVOKE_LIMIT) // => 3
 * ```
 */
export const REVOKE_LIMIT: Duration.Duration = Duration.seconds(3)

/** The redirect address the authorisation code is issued to. Nothing listens there: the code is read from T3's answer. */
const REDIRECT_URI = 'http://127.0.0.1/callback'

/** The `t3` arguments that mint a one-time pairing code, valid for five minutes. */
const PAIRING_ARGS: ReadonlyArray<string> = ['auth', 'pairing', 'create', '--json', '--ttl', '5m', '--label', CLIENT_NAME]

/**
 * A signed-in connection to T3 Code. The token lives only in memory, wrapped
 * so that it is never printed, and is revoked when the session's scope closes.
 *
 * @example
 * ```ts
 * import { Redacted } from 'effect'
 * import type { T3Session } from './sign-in.js'
 *
 * const session: T3Session = { origin: 'http://127.0.0.1:3773', token: Redacted.make('synthetic') }
 * ```
 */
export interface T3Session {
  /** The loopback origin of the T3 server. */
  readonly origin: string
  /** The bearer token for `{origin}/mcp`. */
  readonly token: Redacted.Redacted<string>
}

const Registration = Schema.Struct({ client_id: Schema.NonEmptyString })
const Pairing = Schema.parseJson(Schema.Struct({ credential: Schema.NonEmptyString }))
const Decision = Schema.Struct({ redirectTo: Schema.String })
const TokenGrant = Schema.Struct({ access_token: Schema.NonEmptyString })

/**
 * A PKCE verifier and its S256 challenge.
 *
 * @returns A fresh random verifier and the challenge derived from it.
 */
function makePkce(): { readonly verifier: string; readonly challenge: string } {
  const verifier = randomBytes(48).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

/**
 * Sends one sign-in request and decodes its JSON answer. A connection failure
 * means T3 is not running; any other failure is a refusal at that step. Error
 * messages carry the HTTP status only, never a body that could hold a secret.
 *
 * @template A - The decoded answer type.
 * @template I - The answer's JSON shape before decoding.
 * @param step - The sign-in step, used in the error message.
 * @param request - The prepared request.
 * @param schema - The expected shape of the answer.
 * @returns The decoded answer.
 */
function exchange<A, I>(
  step: string,
  request: HttpClientRequest.HttpClientRequest,
  schema: Schema.Schema<A, I>,
): Effect.Effect<A, SignInRefused | T3NotRunning, HttpClient.HttpClient> {
  return Effect.gen(
    /**
     * Executes the request, checks the status and decodes the body.
     *
     * @returns The decoded answer.
     */
    function* () {
      const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
      const response = yield* client.execute(request)
      return yield* HttpClientResponse.schemaBodyJson(schema)(response)
    },
  ).pipe(
    Effect.timeoutFail({
      duration: '10 seconds',
      /**
       * Reports a step that took too long.
       *
       * @returns The failure shown to the user.
       */
      onTimeout: () => new T3NotRunning({ message: 'T3 Code did not answer the ' + step + ' step within 10 seconds.' }),
    }),
    Effect.catchTags({
      /**
       * Reports a server that did not answer.
       *
       * @returns The failure shown to the user.
       */
      RequestError: () => new T3NotRunning({ message: 'T3 Code did not answer at ' + request.url + '.' }),
      /**
       * Reports a refusal with its status.
       *
       * @param error - The response failure.
       * @returns The failure shown to the user.
       */
      ResponseError: (error) =>
        new SignInRefused({ step, message: 'T3 Code refused the sign-in at the ' + step + ' step (status ' + String(error.response.status) + ').' }),
      /**
       * Reports an answer of the wrong shape.
       *
       * @returns The failure shown to the user.
       */
      ParseError: () => new SignInRefused({ step, message: 'T3 Code gave an unexpected answer at the ' + step + ' step.' }),
    }),
  )
}

/**
 * Builds a JSON POST request with the headers T3's OAuth endpoints expect.
 *
 * @param url - The OAuth endpoint on the T3 origin.
 * @param body - The value sent as the JSON request body.
 * @returns The request.
 */
function jsonPost(url: string, body: unknown): HttpClientRequest.HttpClientRequest {
  return HttpClientRequest.post(url).pipe(HttpClientRequest.acceptJson, HttpClientRequest.bodyUnsafeJson(body))
}

/**
 * Builds a form-encoded POST request, as T3's token and revoke endpoints expect.
 *
 * @param url - The OAuth endpoint on the T3 origin.
 * @param fields - The values sent as `application/x-www-form-urlencoded` fields.
 * @returns The request.
 */
function formPost(url: string, fields: Readonly<Record<string, string>>): HttpClientRequest.HttpClientRequest {
  return HttpClientRequest.post(url).pipe(HttpClientRequest.acceptJson, HttpClientRequest.bodyUrlParams(fields))
}

/**
 * Mints a one-time pairing code with the `t3` command.
 *
 * @returns The pairing code, redacted.
 */
const createPairingCode: Effect.Effect<Redacted.Redacted<string>, T3Unavailable, FileSystem.FileSystem | CommandExecutor> = Effect.gen(
  /**
   * Finds `t3`, runs it and decodes the pairing JSON.
   *
   * @returns The pairing code.
   */
  function* () {
    const binary = yield* findT3Binary
    const output = yield* runT3(binary, PAIRING_ARGS)
    const pairing = yield* Schema.decodeUnknown(Pairing)(output.trim()).pipe(
      Effect.mapError(
        /**
         * Reports output that is not the expected pairing JSON. The output is
         * not quoted, because it can contain the code.
         *
         * @returns The failure shown to the user.
         */
        () => new SignInRefused({ step: 'pairing', message: 'The t3 command did not print a pairing code.' }),
      ),
    )
    return Redacted.make(pairing.credential)
  },
)

/**
 * Reads the authorisation code from the redirect address T3 answers with.
 *
 * @param redirectTo - The address from the decision step.
 * @returns The code, or undefined when the address has none.
 */
function authorisationCode(redirectTo: string): string | undefined {
  return URL.parse(redirectTo)?.searchParams.get('code') ?? undefined
}

/**
 * Signs in without a browser: registers a client, mints a pairing code with
 * `t3`, approves the client with it (PKCE S256), then exchanges the
 * authorisation code for a bearer token.
 *
 * @param server - The trusted T3 server.
 * @returns The bearer token, redacted.
 */
function acquireToken(server: T3Server): Effect.Effect<Redacted.Redacted<string>, T3Unavailable, HttpClient.HttpClient | FileSystem.FileSystem | CommandExecutor> {
  return Effect.gen(
    /**
     * Runs the four sign-in steps in order.
     *
     * @returns The bearer token.
     */
    function* () {
      const registration = yield* exchange(
        'register',
        jsonPost(server.origin + '/oauth/mcp/register', { client_name: CLIENT_NAME, redirect_uris: [REDIRECT_URI] }),
        Registration,
      )
      const code = yield* createPairingCode
      const pkce = makePkce()
      const decision = yield* exchange(
        'decision',
        jsonPost(server.origin + '/oauth/mcp/decision', {
          authorization: {
            response_type: 'code',
            client_id: registration.client_id,
            redirect_uri: REDIRECT_URI,
            code_challenge: pkce.challenge,
            code_challenge_method: 'S256',
            state: randomBytes(8).toString('hex'),
          },
          decision: { _tag: 'pairing-code', access: 'full-access', code: Redacted.value(code) },
        }),
        Decision,
      )
      const authorisation = authorisationCode(decision.redirectTo)
      if (authorisation === undefined) {
        return yield* new SignInRefused({ step: 'decision', message: 'T3 Code did not issue an authorisation code.' })
      }
      const grant = yield* exchange(
        'token',
        formPost(server.origin + '/oauth/mcp/token', {
          grant_type: 'authorization_code',
          code: authorisation,
          redirect_uri: REDIRECT_URI,
          client_id: registration.client_id,
          code_verifier: pkce.verifier,
        }),
        TokenGrant,
      )
      return Redacted.make(grant.access_token)
    },
  )
}

/**
 * Revokes a token. Failures are swallowed: the scope is closing, and there is
 * nothing more this program can do with the token either way. A scope's
 * finaliser cannot be interrupted, so the request itself is made
 * interruptible: that is what lets the time limit stop a T3 that never
 * answers, instead of holding the scope open until it does.
 *
 * @example
 * ```ts
 * import { Effect, Redacted } from 'effect'
 * import { revokeToken } from './sign-in.js'
 *
 * const revoke = revokeToken({ origin: 'http://127.0.0.1:3773', token: Redacted.make('synthetic') })
 * ```
 * @param session - The session whose token to revoke.
 * @returns An effect that completes once T3 has answered, the request failed or {@link REVOKE_LIMIT} passed.
 */
export function revokeToken(session: T3Session): Effect.Effect<void, never, HttpClient.HttpClient> {
  return Effect.gen(
    /**
     * Posts the revoke request and checks for a success status.
     *
     * @returns Nothing.
     */
    function* () {
      const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
      yield* client.execute(formPost(session.origin + '/oauth/mcp/revoke', { token: Redacted.value(session.token), token_type_hint: 'access_token' }))
    },
  ).pipe(Effect.interruptible, Effect.timeout(REVOKE_LIMIT), Effect.ignore)
}

/**
 * Signs in to a trusted T3 server as a scoped resource: the token is revoked
 * when the scope closes, whether the work succeeded, failed or was interrupted.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { locateT3 } from './locator.js'
 * import { signIn } from './sign-in.js'
 *
 * const signedIn = Effect.scoped(Effect.flatMap(locateT3, signIn))
 * ```
 * @param server - The trusted T3 server.
 * @returns The signed-in session, valid until the scope closes.
 */
export function signIn(
  server: T3Server,
): Effect.Effect<T3Session, T3Unavailable, Scope.Scope | HttpClient.HttpClient | FileSystem.FileSystem | CommandExecutor> {
  // The sign-in steps stay interruptible so a caller's time limit can stop
  // them; once a token exists, its revocation is registered before anything
  // else can interrupt.
  return Effect.acquireRelease(
    Effect.map(
      Effect.interruptible(acquireToken(server)),
      /**
       * Pairs the token with the origin it is valid for.
       *
       * @param token - The bearer token.
       * @returns The session.
       */
      (token): T3Session => ({ origin: server.origin, token }),
    ),
    revokeToken,
  )
}
