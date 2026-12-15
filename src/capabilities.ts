/**
 * @file src/capabilities.ts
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

import { Schema } from 'effect'

// The parts of T3's `orchestrator_capabilities` answer that the model list
// needs. T3 sends more fields; Schema ignores the ones not named here.

/** A value a model option can take: effort names are strings, toggles are booleans. */
const OptionValue = Schema.Union(Schema.String, Schema.Boolean, Schema.Number)

/** One option of a model, such as its reasoning effort or a fast mode toggle. */
const ModelOption = Schema.Struct({
  id: Schema.String,
  values: Schema.optional(Schema.Array(OptionValue)),
  default: Schema.optional(OptionValue),
})

/** One model a provider offers. */
const Model = Schema.Struct({
  id: Schema.String,
  label: Schema.optional(Schema.String),
  options: Schema.optional(Schema.Array(ModelOption)),
  favorite: Schema.optional(Schema.Boolean),
})

/**
 * One provider instance configured in T3, such as Codex or Claude. T3 sends
 * `displayName: null` for an instance that has no display name.
 */
const Provider = Schema.Struct({
  providerInstanceId: Schema.String,
  displayName: Schema.optional(Schema.NullOr(Schema.String)),
  models: Schema.Array(Model),
  constraints: Schema.optional(Schema.Array(Schema.String)),
})

/**
 * The decoded `orchestrator_capabilities` answer: every provider instance with
 * its models. A provider with any constraint, such as being disabled, cannot
 * run work.
 *
 * @example
 * ```ts
 * import { Schema } from 'effect'
 * import { Capabilities } from './capabilities.js'
 *
 * Schema.decodeUnknownSync(Capabilities)({ providers: [] }).providers.length // => 0
 * ```
 */
export const Capabilities = Schema.Struct({ providers: Schema.Array(Provider) })

/**
 * The decoded capabilities, as {@link Capabilities} describes them.
 *
 * @example
 * ```ts
 * import type { Capabilities } from './capabilities.js'
 *
 * const empty: Capabilities = { providers: [] }
 * ```
 */
export type Capabilities = typeof Capabilities.Type

/**
 * One provider instance from the capabilities.
 *
 * @example
 * ```ts
 * import type { CapabilityProvider } from './capabilities.js'
 *
 * const provider: CapabilityProvider = { providerInstanceId: 'codex', displayName: 'Codex', models: [] }
 * ```
 */
export type CapabilityProvider = typeof Provider.Type

/**
 * One model from the capabilities.
 *
 * @example
 * ```ts
 * import type { CapabilityModel } from './capabilities.js'
 *
 * const model: CapabilityModel = { id: 'model-a', label: 'Model A', favorite: true }
 * ```
 */
export type CapabilityModel = typeof Model.Type

/**
 * One model option from the capabilities.
 *
 * @example
 * ```ts
 * import type { CapabilityOption } from './capabilities.js'
 *
 * const toggle: CapabilityOption = { id: 'fastMode', values: [false, true] }
 * ```
 */
export type CapabilityOption = typeof ModelOption.Type
