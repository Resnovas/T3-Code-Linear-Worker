/**
 * @file ai-docs/src/20_models/10_build-catalog.ts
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

/**
 * @title Build the picker from T3's capabilities
 *
 * Decode the tool answer with the `Capabilities` schema first, then build the
 * catalogue and the options the worker shows. The selection starts at the
 * first entry and changes through `applyConfigChange`, which returns the
 * reason as a sentence when a value is not offered.
 */
import { Either, Schema } from 'effect'
import { Capabilities } from '../../../src/capabilities.js'
import { applyConfigChange, buildCatalog, configOptions, initialSelection } from '../../../src/catalog.js'

// A synthetic answer: one provider, one favourite model with an effort option.
const answer: unknown = {
  providers: [{
    providerInstanceId: 'example',
    displayName: 'Example',
    models: [{
      id: 'example-model',
      favorite: true,
      options: [{ id: 'reasoningEffort', values: ['low', 'medium', 'high', 'ultra'], default: 'medium' }],
    }],
  }],
}

const catalog = buildCatalog(Schema.decodeUnknownSync(Capabilities)(answer), 'favorites')
const selection = initialSelection(catalog)

// `ultra` is not one of the worker's effort names, so it is not offered.
export const options = configOptions(catalog, selection)

// Changing the effort returns the new selection, or why it was refused.
export const changed = selection === undefined
  ? Either.left('T3 Code offers no models.')
  : applyConfigChange(catalog, selection, 'effort', 'high')
