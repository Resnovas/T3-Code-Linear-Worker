/**
 * @file src/doctor.ts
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

import type { FileSystem } from '@effect/platform'
import { Effect, Either, Option } from 'effect'
import { buildCatalog, type Catalog, type CatalogEntry, effortUnion } from './catalog.js'
import { homeDirectory, modelsMode } from './environment.js'
import type { T3Project } from './mcp.js'
import { T3Client } from './t3-client.js'
import { activeWorktreeRules, readCleanupSettings } from './t3-settings.js'
import { gitFolders, missingCheckouts, readWorkerSettings, usesAbsolutePaths } from './worker-settings.js'

/**
 * The services `doctor` needs: the T3 Code client, and the file system for the
 * worker's and T3's settings files.
 *
 * @example
 * ```ts
 * import type { DoctorServices } from './doctor.js'
 *
 * type Needs = DoctorServices
 * ```
 */
export type DoctorServices = T3Client | FileSystem.FileSystem

/**
 * What `doctor` found: the lines to print and how many checks failed.
 *
 * @example
 * ```ts
 * import type { DoctorReport } from './doctor.js'
 *
 * const report: DoctorReport = { lines: ['OK      T3 Code is running.'], failures: 0 }
 * ```
 */
export interface DoctorReport {
  /** The report, one line per entry, each starting with OK, WARNING, FAIL or INFO. */
  readonly lines: ReadonlyArray<string>
  /** How many lines start with FAIL. */
  readonly failures: number
}

/** The status words, padded so the messages line up. */
const LABELS = { ok: 'OK      ', warning: 'WARNING ', fail: 'FAIL    ', info: 'INFO    ' } as const

/** Indentation for the detail lines under a check. */
const DETAIL = '          '

/**
 * Collects report lines in order.
 */
class Report {
  /** The lines so far. */
  readonly lines: Array<string> = []

  /**
   * Adds a line with a status word.
   *
   * @param status - Which status word starts the line.
   * @param text - The sentence after it.
   */
  add(status: keyof typeof LABELS, text: string): void {
    this.lines.push(LABELS[status] + text)
  }

  /**
   * Adds an indented detail line under the previous check.
   *
   * @param text - The folder, model or rule shown under the check.
   */
  detail(text: string): void {
    this.lines.push(DETAIL + text)
  }
}

/**
 * Describes one model entry the way Linear would offer it, with its effort
 * choices when it has any.
 *
 * @param entry - The model entry.
 * @returns One line of text.
 */
function describeEntry(entry: CatalogEntry): string {
  const base = entry.name + ' [' + entry.value + ']'
  if (entry.effort === undefined) return base
  const names: Array<string> = []
  for (const choice of entry.effort.choices) names.push(choice.name)
  return base + '; effort ' + names.join(', ') + ' (starts at ' + entry.effort.current + ')'
}

/**
 * Adds the model list to the report.
 *
 * @param report - The report being built.
 * @param catalog - The model list.
 * @param mode - The list mode in use.
 */
function reportCatalog(report: Report, catalog: Catalog, mode: string): void {
  if (catalog.entries.length === 0) {
    report.add('warning', 'T3 Code offers no models that Linear could use (T3_LINEAR_MODELS=' + mode + ').')
  } else {
    report.add('ok', 'Linear would be offered ' + String(catalog.entries.length) + ' model entries (T3_LINEAR_MODELS=' + mode + '):')
    for (const entry of catalog.entries) report.detail(describeEntry(entry))
    const efforts: Array<string> = []
    for (const choice of effortUnion(catalog)) efforts.push(choice.name)
    if (efforts.length > 0) {
      report.add('info', 'Linear shows one effort list for every model: ' + efforts.join(', ') + '. It is approximate, because a model can be offered an effort it does not have.')
    }
  }
  if (catalog.dropped.length > 0) {
    report.add('warning', String(catalog.dropped.length) + ' model entries were left out:')
    for (const dropped of catalog.dropped) report.detail(dropped.name + ' [' + dropped.value + ']: ' + dropped.reason)
  }
  report.add('info', 'The worker reads this list again when its settings change or when it restarts.')
}

/**
 * Checks the worker's settings: the `t3` target and which T3 project folders
 * it cannot use.
 *
 * @param report - The report being built.
 * @param projects - T3's projects, when they could be listed.
 * @returns An effect that adds the lines.
 */
function reportWorkerSettings(report: Report, projects: Option.Option<ReadonlyArray<T3Project>>): Effect.Effect<void, never, FileSystem.FileSystem> {
  return Effect.gen(
    /**
     * Reads the settings and adds one line per check.
     *
     * @returns Nothing.
     */
    function* () {
      const read = yield* Effect.either(readWorkerSettings)
      if (Either.isLeft(read)) return report.add('warning', read.left.message)
      if (Option.isNone(read.right)) return report.add('warning', 'Linear\'s local coding worker has no settings file yet.')
      const settings = read.right.value
      const target = settings.t3Target
      if (target === undefined) {
        report.add('warning', 'The worker settings in ' + settings.path + ' have no t3 target yet; `t3-linear-worker doctor --print-target` prints one.')
      } else {
        report.add('ok', 'The worker settings have a t3 target' + (target.enabled === false ? ', which is turned off.' : '.'))
        if (usesAbsolutePaths(target)) report.add('ok', 'The t3 target starts this program by absolute paths.')
        else report.add('fail', 'The t3 target must give absolute paths for both the executable and the script.')
      }
      if (Option.isNone(projects)) return report.add('info', 'T3 project folders were not checked against vcs.knownCheckouts, because T3 Code could not be asked.')
      const folders: Array<string> = []
      for (const project of projects.value) folders.push(project.workspaceRoot)
      const split = yield* gitFolders(folders)
      if (split.others.length > 0) report.add('info', String(split.others.length) + ' T3 project folders are not Git checkouts, so they do not belong in vcs.knownCheckouts.')
      const missing = missingCheckouts(split.checkouts, settings.knownCheckouts, yield* homeDirectory)
      if (missing.length === 0) return report.add('ok', 'Every T3 project folder that is a Git checkout is covered by vcs.knownCheckouts.')
      report.add('warning', String(missing.length) + ' T3 project folders are not in vcs.knownCheckouts, so the worker cannot start sessions in them:')
      for (const folder of missing) report.detail(folder)
    },
  )
}

/**
 * Names a project for the report by its title, falling back to its id.
 *
 * @param projectId - The project id from T3's settings.
 * @param projects - T3's projects, when they could be listed.
 * @returns The title, or the id when the title is not known.
 */
function projectName(projectId: string, projects: Option.Option<ReadonlyArray<T3Project>>): string {
  for (const project of Option.getOrElse(projects, emptyProjects)) {
    if (project.id === projectId && project.title !== undefined) return project.title
  }
  return projectId
}

/**
 * An empty project list.
 *
 * @returns No projects.
 */
function emptyProjects(): ReadonlyArray<T3Project> {
  return []
}

/**
 * Checks T3's storage cleanup rules and warns when T3 may remove worktrees
 * the worker creates. Keeping the rules on stays the user's choice.
 *
 * @param report - The report being built.
 * @param projects - T3's projects, used to name per-project rules.
 * @returns An effect that adds the lines.
 */
function reportCleanup(report: Report, projects: Option.Option<ReadonlyArray<T3Project>>): Effect.Effect<void, never, FileSystem.FileSystem> {
  return Effect.gen(
    /**
     * Reads the cleanup settings and adds a warning for every rule that is on.
     *
     * @returns Nothing.
     */
    function* () {
      const read = yield* Effect.either(readCleanupSettings)
      if (Either.isLeft(read)) return report.add('warning', read.left.message)
      if (Option.isNone(read.right)) return report.add('info', 'T3 Code has no settings file, so its default storage cleanup applies.')
      const settings = read.right.value
      let warned = false
      if (settings.global === undefined) {
        report.add('info', 'T3 Code\'s settings do not set storage cleanup, so its defaults apply; check them in T3 Code\'s storage settings.')
      } else {
        const rules = activeWorktreeRules(settings.global)
        if (rules.length === 0) report.add('ok', 'T3 Code\'s global storage cleanup leaves worktrees alone.')
        else {
          warned = true
          report.add('warning', 'T3 Code may remove worktrees that the worker creates for Linear sessions. Global rules that are on:')
          for (const rule of rules) report.detail(rule)
        }
      }
      for (const project of settings.projects) {
        const name = projectName(project.projectId, projects)
        if (project.mode === 'off') {
          report.add('info', 'Project ' + name + ' turns worktree cleanup off.')
          continue
        }
        const rules = project.rules === undefined ? [] : activeWorktreeRules(project.rules)
        if (rules.length === 0) continue
        warned = true
        report.add('warning', 'Project ' + name + ' has its own worktree cleanup rules that are on:')
        for (const rule of rules) report.detail(rule)
      }
      if (warned) {
        report.add('info', 'Keeping these rules on is your choice. Turn them off in T3 Code\'s storage settings if Linear sessions should keep their worktrees.')
      }
    },
  )
}

/**
 * Checks this computer's setup without changing anything: T3 is running on a
 * loopback origin, `t3` can be found, a sign-in round trip works and its token
 * is revoked, the model list Linear would get, the worker's settings and T3's
 * worktree cleanup rules. No token is ever printed.
 *
 * @example
 * ```ts
 * import { NodeContext, NodeHttpClient } from '@effect/platform-node'
 * import { Effect, Layer } from 'effect'
 * import { doctorReport } from './doctor.js'
 * import { T3Client } from './t3-client.js'
 *
 * const services = T3Client.layer.pipe(Layer.provideMerge(Layer.merge(NodeContext.layer, NodeHttpClient.layer)))
 * const report = Effect.runPromise(doctorReport.pipe(Effect.provide(services)))
 * ```
 */
export const doctorReport: Effect.Effect<DoctorReport, never, DoctorServices> = Effect.gen(
  /**
   * Runs each check in order; a failed check skips only what depends on it.
   *
   * @returns The report.
   */
  function* () {
    const report = new Report()
    const t3 = yield* T3Client
    const server = yield* Effect.either(t3.locate)
    if (Either.isRight(server)) {
      report.add('ok', 'T3 Code is running (process ' + String(server.right.pid) + ').')
      report.add('ok', 'Its origin ' + server.right.origin + ' is a loopback address.')
    } else report.add('fail', server.left.message)
    const binary = yield* Effect.either(t3.findBinary)
    if (Either.isRight(binary)) report.add('ok', 'The t3 command is at ' + binary.right + '.')
    else report.add('fail', binary.left.message)

    let projects = Option.none<ReadonlyArray<T3Project>>()
    if (Either.isRight(server) && Either.isRight(binary)) {
      const mode = yield* modelsMode
      const signedIn = yield* Effect.either(Effect.scoped(Effect.gen(
        /**
         * Signs in, reads the models and projects, then lets the scope revoke the token.
         *
         * @returns The session, the model list and the projects.
         */
        function* () {
          const session = yield* t3.signIn(server.right)
          const connection = yield* t3.connect(session)
          const catalog = buildCatalog(yield* t3.capabilities(connection), mode)
          const listed = yield* Effect.option(t3.projects(connection))
          return { session, catalog, listed }
        },
      )))
      if (Either.isRight(signedIn)) {
        report.add('ok', 'Signed in to T3 Code with a one-time pairing code.')
        const stillAccepted = yield* Effect.isSuccess(t3.connect(signedIn.right.session))
        if (stillAccepted) report.add('fail', 'T3 Code still accepts the sign-in token after it was revoked.')
        else report.add('ok', 'The sign-in token was revoked; T3 Code now refuses it.')
        reportCatalog(report, signedIn.right.catalog, mode)
        projects = signedIn.right.listed
      } else report.add('fail', signedIn.left.message)
    }

    yield* reportWorkerSettings(report, projects)
    yield* reportCleanup(report, projects)
    let failures = 0
    for (const line of report.lines) if (line.startsWith(LABELS.fail)) failures += 1
    return { lines: report.lines, failures }
  },
)

/**
 * T3's storage cleanup lines, exactly as `doctor` prints them. `setup` shows
 * them before it asks, and never changes T3's settings.
 *
 * @example
 * ```ts
 * import { NodeContext } from '@effect/platform-node'
 * import { Effect } from 'effect'
 * import { cleanupReport } from './doctor.js'
 *
 * const lines = Effect.runPromise(cleanupReport([]).pipe(Effect.provide(NodeContext.layer)))
 * ```
 * @param projects - T3's projects, used to name per-project rules.
 * @returns An effect that gives the lines, each starting with a status word.
 */
export function cleanupReport(projects: ReadonlyArray<T3Project>): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem> {
  return Effect.suspend(
    /**
     * Starts an empty report for each run, so running the effect twice does not repeat lines.
     *
     * @returns An effect that fills the report and gives its lines.
     */
    () => {
      const report = new Report()
      return Effect.as(reportCleanup(report, Option.some(projects)), report.lines)
    },
  )
}
