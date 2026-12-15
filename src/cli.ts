/**
 * @file src/cli.ts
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

import { Command, Options } from '@effect/cli'
import { FileSystem } from '@effect/platform'
import { NodeStream } from '@effect/platform-node'
import { Console, Effect, Stream } from 'effect'
import { runAgent } from './acp/agent.js'
import { doctorReport } from './doctor.js'
import { VERSION } from './version.js'

/**
 * Writes one ACP message line to standard output, which belongs to the worker.
 * Nothing else is ever written there while the agent runs.
 *
 * @param line - One line of JSON, without its newline.
 * @returns An effect that writes the line.
 */
function writeLine(line: string): Effect.Effect<void> {
  return Effect.sync(
    /**
     * Appends the newline and writes the line.
     *
     * @returns Nothing.
     */
    () => {
      process.stdout.write(line + '\n')
    },
  )
}

/** The ACP agent on standard input and output, which is what the worker starts. */
const agentOnStdio = runAgent(Stream.decodeText(NodeStream.stdin), writeLine)

/**
 * Prints the `t3` target entry for the worker's settings, using this Node and
 * the absolute path of the running script.
 *
 * @returns An effect that prints the JSON.
 */
const printTarget = Effect.gen(
  /**
   * Resolves the script path and prints the entry.
   *
   * @returns Nothing.
   */
  function* () {
    const fs = yield* FileSystem.FileSystem
    const script = yield* fs.realPath(process.argv[1] ?? '')
    const target = { t3: { enabled: true, backend: 'acp', executable: process.execPath, args: [script] } }
    yield* Console.log(JSON.stringify(target, null, 2))
  },
)

/**
 * Runs every doctor check and prints the report. A failed check sets a
 * non-zero exit code; nothing is changed on the computer.
 *
 * @returns An effect that prints the report.
 */
const printDoctor = Effect.gen(
  /**
   * Builds the report and prints it line by line.
   *
   * @returns Nothing.
   */
  function* () {
    const report = yield* doctorReport
    for (const line of report.lines) yield* Console.log(line)
    if (report.failures > 0) {
      yield* Effect.sync(
        /**
         * Marks the run as failed without cutting the output short.
         *
         * @returns Nothing.
         */
        () => {
          process.exitCode = 1
        },
      )
    }
  },
)

const doctor = Command.make(
  'doctor',
  { printTarget: Options.boolean('print-target').pipe(Options.withDescription('Print the t3 target entry for the worker settings and stop.')) },
  /**
   * Runs the checks, or prints the target entry when asked.
   *
   * @param options - The parsed options.
   * @param options.printTarget - Whether to print the target entry instead of checking.
   * @returns The command's effect.
   */
  ({ printTarget: onlyTarget }) => (onlyTarget ? printTarget : printDoctor),
).pipe(Command.withDescription('Check T3 Code, the sign-in, the model list and the worker settings. Changes nothing.'))

const root = Command.make(
  't3-linear-worker',
  {},
  /**
   * Runs the ACP agent when no subcommand is given, as the worker starts it.
   *
   * @returns The agent's effect.
   */
  () => agentOnStdio,
).pipe(
  Command.withDescription('Run Linear agent sessions in T3 Code. With no arguments, speaks ACP on standard input and output.'),
  Command.withSubcommands([doctor]),
)

/**
 * The command-line program: the ACP agent with no arguments, or `doctor`.
 *
 * @example
 * ```ts
 * import { NodeContext, NodeHttpClient, NodeRuntime } from '@effect/platform-node'
 * import { Effect, Layer } from 'effect'
 * import { cli } from './cli.js'
 * import { T3Client } from './t3-client.js'
 *
 * const services = T3Client.layer.pipe(Layer.provideMerge(Layer.merge(NodeContext.layer, NodeHttpClient.layer)))
 * cli(['node', 't3-linear-worker', 'doctor']).pipe(Effect.provide(services), NodeRuntime.runMain)
 * ```
 */
export const cli = Command.run(root, { name: 'T3 Code Linear Worker', version: VERSION })
