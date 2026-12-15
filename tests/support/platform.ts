/**
 * @file tests/support/platform.ts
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

import { NodeContext, NodeHttpClient } from '@effect/platform-node'
import { Layer } from 'effect'
import { T3Client } from '../../src/t3-client.js'

/** The Node services the program runs with: files, commands, HTTP and the live T3 client on top. */
export const platform = T3Client.layer.pipe(Layer.provideMerge(Layer.merge(NodeContext.layer, NodeHttpClient.layer)))
