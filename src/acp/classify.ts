/**
 * @file src/acp/classify.ts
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

/** The name of the MCP server the worker gives every real Linear session. */
const WORKBENCH_SERVER = 'linear_workbench'

/**
 * What a `session/new` request is for.
 *
 * - `session`: a real Linear session; the worker passes its `linear_workbench` MCP server.
 * - `sign-in-probe`: the worker's periodic check that the agent is signed in.
 *   It initialises with empty client capabilities and must not sign in to T3.
 * - `model-discovery`: the worker asking which models and efforts to offer.
 *
 * @example
 * ```ts
 * import type { SessionKind } from './classify.js'
 *
 * const kind: SessionKind = 'model-discovery'
 * ```
 */
export type SessionKind = 'session' | 'sign-in-probe' | 'model-discovery'

/**
 * Tells whether a value is a plain object.
 *
 * @param value - Any decoded JSON value.
 * @returns True for an object that is not an array or null.
 */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Tells whether the request passes the worker's workbench MCP server.
 *
 * @param params - The `session/new` parameters.
 * @returns True when `mcpServers` holds a server named `linear_workbench`.
 */
function hasWorkbench(params: unknown): boolean {
  if (!isRecord(params) || !Array.isArray(params['mcpServers'])) return false
  for (const server of params['mcpServers']) {
    if (isRecord(server) && server['name'] === WORKBENCH_SERVER) return true
  }
  return false
}

/**
 * Decides what a `session/new` request is for. Only a request carrying the
 * `linear_workbench` MCP server is a real session. Of the rest, the sign-in
 * probe is told apart by the empty client capabilities the worker sends on
 * `initialize` for it; model discovery sends a non-empty set.
 *
 * @example
 * ```ts
 * import { classifySessionNew } from './classify.js'
 *
 * classifySessionNew({}, { cwd: '/home/a', mcpServers: [] }) // => 'sign-in-probe'
 * classifySessionNew({ elicitation: { form: {} } }, { cwd: '/tmp/d', mcpServers: [] }) // => 'model-discovery'
 * ```
 * @param clientCapabilities - The client capabilities from `initialize`, if it was received.
 * @param params - The `session/new` parameters.
 * @returns The kind of request.
 */
export function classifySessionNew(clientCapabilities: unknown, params: unknown): SessionKind {
  if (hasWorkbench(params)) return 'session'
  if (clientCapabilities === undefined || clientCapabilities === null) return 'sign-in-probe'
  if (isRecord(clientCapabilities) && Object.keys(clientCapabilities).length === 0) return 'sign-in-probe'
  return 'model-discovery'
}

/**
 * Tells whether the worker takes form questions: it advertised
 * `elicitation.form` in its client capabilities on `initialize`. Only then are
 * T3's questions put to it with `elicitation/create`.
 *
 * @example
 * ```ts
 * import { takesForms } from './classify.js'
 *
 * takesForms({ elicitation: { form: {} } }) // => true
 * takesForms({}) // => false
 * ```
 * @param clientCapabilities - The client capabilities from `initialize`, if it was received.
 * @returns True when form questions may be sent.
 */
export function takesForms(clientCapabilities: unknown): boolean {
  if (!isRecord(clientCapabilities)) return false
  const elicitation = clientCapabilities['elicitation']
  return isRecord(elicitation) && isRecord(elicitation['form'])
}
