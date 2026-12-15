#!/usr/bin/env node
/**
 * @file src/bin.ts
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

import { NodeContext, NodeHttpClient, NodeRuntime } from '@effect/platform-node'
import { Cause, Effect, Layer, Logger } from 'effect'
import { cli } from './cli.js'
import { T3Client } from './t3-client.js'

// Standard output carries ACP messages, so logs and failures go to standard error.
const platform = Layer.merge(NodeContext.layer, NodeHttpClient.layer)
const services = Layer.mergeAll(
  T3Client.layer.pipe(Layer.provideMerge(platform)),
  Logger.replace(Logger.defaultLogger, Logger.withConsoleError(Logger.logfmtLogger)),
)

cli(process.argv).pipe(
  Effect.tapErrorCause(
    /**
     * Reports a failure on standard error.
     *
     * @param cause - The failure.
     * @returns An effect that prints it.
     */
    (cause) => Effect.sync(
      /**
       * Prints the failure.
       *
       * @returns Nothing.
       */
      () => {
        process.stderr.write(Cause.pretty(cause) + '\n')
      },
    ),
  ),
  Effect.provide(services),
  NodeRuntime.runMain({ disableErrorReporting: true }),
)
