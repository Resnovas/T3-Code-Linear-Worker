/**
 * @file src/acp/session.ts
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

import type { CommandExecutor } from '@effect/platform/CommandExecutor'
import { Clock, Deferred, Duration, Effect, Either, Exit, Fiber, FiberSet, Option, Ref, Scope } from 'effect'
import { randomUUID } from 'node:crypto'
import { type Catalog, initialSelection, type Selection, selectionForThreadModel, threadModelFor } from '../catalog.js'
import { instructionsMode, runtimeMode } from '../environment.js'
import { type McpCallFailed, SessionFailed } from '../errors.js'
import type { McpConnection, T3Project } from '../mcp.js'
import { T3Client } from '../t3-client.js'
import {
  configureThread,
  createProject,
  interruptRun,
  launchThread,
  listThreads,
  readActivity,
  readItemText,
  readThread,
  readThreadModel,
  renameThread,
  sendMessage,
  TERMINAL_RUN_STATUSES,
  type Timeline,
  type TimelineItem,
  type ToolCall,
  waitForRun,
  type WorkspaceStrategy,
} from '../threads.js'
import { projectTitle, realPath, resolveWorkspace, samePath, type Workspace, workspaceStrategy } from '../workspace.js'
import { buildMessage, type InstructionsMode, PLACEHOLDER_TITLE } from './prompt.js'
import { advanceCursor, closeOpenTools, emptyRelay, isFinished, needsWholeText, type RelayState, relayItem, sentence, type SessionUpdate } from './relay.js'

// A real Linear session is one T3 thread. Opening it finds or makes the T3
// project for the folder and an empty thread in it; each prompt sends one
// message to the thread and relays the run's activity until the run ends.

/** How long one `t3_thread_wait` call waits for the run, in milliseconds. */
const WAIT_MS = 1000

/**
 * How many waits in a row may find the run blocked on an answer in T3 before
 * the turn ends: the run itself waiting, or the run queued behind a run that
 * is waiting.
 */
const WAITING_POLLS = 10

/** Run statuses of a run that has not started yet. */
const NOT_STARTED: ReadonlySet<string> = new Set(['preparing', 'queued'])

/** The most activity pages one pass reads, a bound against a page that never ends. */
const MAX_PAGES = 100

/** The most extra reads that fetch the rest of one cut item. */
const MAX_TEXT_READS = 50

/** The most thread list pages searched for an empty thread to reuse. */
const MAX_THREAD_PAGES = 20

/**
 * How old an empty placeholder thread must be before another session may
 * reuse it. A session sends its first message within seconds of opening, so
 * a younger one may still belong to a session another process just opened.
 */
const REUSE_AFTER = Duration.minutes(1)

/** The longest a cancelled run's interruption may take before the prompt is answered. */
const INTERRUPT_LIMIT = Duration.seconds(2)

/** The sentence for a run waiting on an approval or an answer that only T3 can give. */
const WAITING_SENTENCE = 'T3 Code is waiting for an approval or an answer in the T3 thread; answer it in T3 Code, then send another message here.'

/** The sentence for a message queued behind a run that waits on an approval or an answer in T3. */
const QUEUED_SENTENCE = 'The message is queued in T3 Code behind a run that is waiting for an approval or an answer; answer it in T3 Code, and the message runs after it there.'

/**
 * T3 Code signed in, with the MCP conversation and the model list it offers.
 *
 * @example
 * ```ts
 * import type { LoadedT3 } from './session.js'
 *
 * const models = (loaded: LoadedT3) => loaded.catalog.entries.length
 * ```
 */
export interface LoadedT3 {
  /** The MCP conversation, signed in for as long as the session scope stays open. */
  readonly connection: McpConnection
  /** The models the worker is offered. */
  readonly catalog: Catalog
}

/**
 * A T3 thread found or made for a session, with the state the session starts in.
 *
 * @example
 * ```ts
 * import type { OpenedThread } from './session.js'
 *
 * const opened: OpenedThread = { threadId: 't1', selection: { model: 'codex/a', effort: undefined }, dirty: false, instructions: 'forward', placeholder: true }
 * ```
 */
export interface OpenedThread {
  /** The T3 thread. */
  readonly threadId: string
  /** The model and effort shown to the worker. */
  readonly selection: Selection
  /** Whether the thread still has to be switched to the selection before the next message. */
  readonly dirty: boolean
  /** What to do with the worker's instructions block on the first prompt. */
  readonly instructions: InstructionsMode
  /** Whether the thread still has the placeholder title. */
  readonly placeholder: boolean
}

/**
 * An open Linear session backed by a T3 thread. Its scope holds the T3 sign-in
 * and the fiber of the prompt being answered; closing it stops the prompt and
 * revokes the sign-in.
 *
 * @example
 * ```ts
 * import type { ThreadSession } from './session.js'
 *
 * const threadOf = (session: ThreadSession) => session.threadId
 * ```
 */
export interface ThreadSession {
  /** Tells this session apart from a probe or a model discovery. */
  readonly _tag: 'thread'
  /** The session's scope. */
  readonly scope: Scope.CloseableScope
  /** The MCP conversation. */
  readonly connection: McpConnection
  /** The models the worker is offered. */
  readonly catalog: Catalog
  /** The T3 thread. */
  readonly threadId: string
  /** The model and effort chosen in Linear. */
  readonly selection: Ref.Ref<Selection | undefined>
  /** Whether the selection changed since the thread was last switched to it. */
  readonly dirty: Ref.Ref<boolean>
  /** What to do with the instructions block of the next prompt. */
  readonly instructions: Ref.Ref<InstructionsMode>
  /** Whether the thread still has the placeholder title. */
  readonly placeholder: Ref.Ref<boolean>
  /** Lets one prompt run at a time. */
  readonly lock: Effect.Semaphore
  /** The cancel signals of the prompts started and not yet answered, completed by `session/cancel`. */
  readonly cancels: Ref.Ref<ReadonlyArray<Deferred.Deferred<void>>>
  /** The prompt fibers, stopped when the scope closes. */
  readonly prompts: FiberSet.FiberSet<void, never>
}

/**
 * Why a prompt turn ended, as the worker reads it.
 *
 * @example
 * ```ts
 * import type { StopReason } from './session.js'
 *
 * const reason: StopReason = 'end_turn'
 * ```
 */
export type StopReason = 'end_turn' | 'cancelled'

/**
 * Sends one `session/update` to the worker.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import type { Emit } from './session.js'
 *
 * const ignore: Emit = () => Effect.void
 * ```
 */
export type Emit = (update: SessionUpdate) => Effect.Effect<void>

/**
 * Sends one tool call with the T3 client.
 *
 * @template A - The decoded answer.
 * @param connection - The MCP conversation.
 * @param call - The tool call.
 * @returns The decoded answer.
 */
function t3Call<A>(connection: McpConnection, call: ToolCall<A>): Effect.Effect<A, McpCallFailed, T3Client> {
  return Effect.flatMap(
    T3Client,
    /**
     * Sends the call.
     *
     * @param t3 - The T3 client.
     * @returns The decoded answer.
     */
    (t3) => t3.call(connection, call),
  )
}

/**
 * Finds the project whose folder is the given real path. A project whose
 * folder no longer exists is skipped; an archived project is used only when
 * no other matches.
 *
 * @param projects - The T3 projects.
 * @param root - The project root, a real path.
 * @returns The project, or undefined.
 */
function findProject(projects: ReadonlyArray<T3Project>, root: string): Effect.Effect<T3Project | undefined> {
  return Effect.gen(
    /**
     * Resolves each project folder and compares it with the root.
     *
     * @returns The project, or undefined.
     */
    function* () {
      let archived: T3Project | undefined
      for (const project of projects) {
        const resolved = yield* Effect.option(realPath(project.workspaceRoot))
        if (Option.isNone(resolved) || !samePath(resolved.value, root, process.platform)) continue
        if (!project.archived) return project
        archived ??= project
      }
      return archived
    },
  )
}

/**
 * Finds the T3 project for a folder, or makes one named after it. When T3
 * says the folder is already registered, which happens when it stores the
 * folder in another form, the projects are listed and matched again.
 *
 * @param connection - The MCP conversation.
 * @param root - The project root, a real path.
 * @returns The matching or new T3 project.
 */
function ensureProject(connection: McpConnection, root: string): Effect.Effect<T3Project, McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Lists, matches and, when nothing matches, creates.
     *
     * @returns The project.
     */
    function* () {
      const t3 = yield* T3Client
      const existing = yield* findProject(yield* t3.projects(connection), root)
      if (existing !== undefined) return existing
      const created = yield* Effect.either(t3.call(connection, createProject(projectTitle(root), root)))
      if (Either.isRight(created)) return created.right
      if (created.left.code === 'invalid_request') {
        const again = yield* findProject(yield* t3.projects(connection), root)
        if (again !== undefined) return again
      }
      return yield* created.left
    },
  )
}

/**
 * Tells whether an empty thread works in the session's folder: a root thread
 * has no worktree of its own, and a worktree thread has the same worktree.
 *
 * @param connection - The MCP conversation.
 * @param threadId - The T3 thread to check.
 * @param strategy - Where the session works.
 * @param workspace - The session's folders.
 * @returns True when the thread is still empty and works in the same place.
 */
function fitsWorkspace(connection: McpConnection, threadId: string, strategy: WorkspaceStrategy, workspace: Workspace): Effect.Effect<boolean, never, T3Client> {
  return Effect.gen(
    /**
     * Reads the thread's worktree and compares it.
     *
     * @returns Whether the thread fits.
     */
    function* () {
      const read = yield* Effect.either(t3Call(connection, readThread(threadId)))
      if (Either.isLeft(read) || read.right.thread.itemCount !== 0) return false
      const stored = read.right.thread.worktreePath ?? null
      if (stored === null) return strategy.type === 'root'
      const resolved = yield* Effect.option(realPath(stored))
      const path = Option.isSome(resolved) ? resolved.value : stored
      const wanted = strategy.type === 'root' ? workspace.projectRoot : strategy.worktreePath
      return samePath(path, wanted, process.platform)
    },
  )
}

/**
 * Tells whether a placeholder thread is old enough to be left behind by its
 * session, so another session may take it.
 *
 * @param createdAt - When T3 made the thread, as an ISO time, if it says.
 * @param now - The time now, in milliseconds since the epoch.
 * @returns True when the thread is at least {@link REUSE_AFTER} old.
 */
function oldEnough(createdAt: string | undefined, now: number): boolean {
  const made = createdAt === undefined ? Number.NaN : Date.parse(createdAt)
  return !Number.isNaN(made) && now - made >= Duration.toMillis(REUSE_AFTER)
}

/**
 * Finds an empty thread this bridge made earlier in the same place, so that a
 * session the worker opened and dropped before its first message is reused
 * rather than left behind. A thread a session of this process holds, or one
 * made too recently to tell from a session another process just opened, is
 * not taken.
 *
 * @param connection - The MCP conversation.
 * @param projectId - The T3 project to search.
 * @param strategy - Where the session works.
 * @param workspace - The session's folders.
 * @param held - The threads of the sessions this process has open.
 * @returns The thread id, or undefined.
 */
function findEmptyThread(connection: McpConnection, projectId: string, strategy: WorkspaceStrategy, workspace: Workspace, held: ReadonlySet<string>): Effect.Effect<string | undefined, McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Pages through the threads with the placeholder title.
     *
     * @returns The thread id, or undefined.
     */
    function* () {
      const now = yield* Clock.currentTimeMillis
      let cursor: number | undefined
      for (let page = 0; page < MAX_THREAD_PAGES; page += 1) {
        const listed = yield* t3Call(connection, listThreads(projectId, PLACEHOLDER_TITLE, cursor))
        for (const thread of listed.threads) {
          if (thread.title !== PLACEHOLDER_TITLE || thread.itemCount !== 0 || (thread.latestRunId ?? null) !== null) continue
          if (held.has(thread.threadId) || !oldEnough(thread.createdAt, now)) continue
          if (yield* fitsWorkspace(connection, thread.threadId, strategy, workspace)) return thread.threadId
        }
        if (listed.nextCursor === undefined || listed.nextCursor === null) return undefined
        cursor = listed.nextCursor
      }
      return undefined
    },
  )
}

/**
 * Opens the T3 thread for a new Linear session: resolves the folder, finds or
 * makes its T3 project, and reuses an empty thread left earlier in the same
 * place or launches a new idle one with the initial model.
 *
 * @example
 * ```ts
 * import { openThread, type LoadedT3 } from './session.js'
 *
 * const open = (loaded: LoadedT3) => openThread(loaded, '/home/example/demo', new Set())
 * ```
 * @param loaded - T3 signed in, with its models.
 * @param cwd - The folder the worker gave the session.
 * @param held - The threads of the sessions this process has open, which are never reused.
 * @returns The thread and the state the session starts in.
 */
export function openThread(loaded: LoadedT3, cwd: string, held: ReadonlySet<string>): Effect.Effect<OpenedThread, SessionFailed | McpCallFailed, T3Client | CommandExecutor> {
  return Effect.gen(
    /**
     * Resolves the place, then finds or launches the thread.
     *
     * @returns The opened thread.
     */
    function* () {
      const selection = initialSelection(loaded.catalog)
      const model = selection === undefined ? undefined : threadModelFor(loaded.catalog, selection)
      if (selection === undefined || model === undefined) return yield* new SessionFailed({ message: 'T3 Code offers no models to start a thread with.' })
      const mode = yield* runtimeMode
      const instructions = yield* instructionsMode
      const workspace = yield* resolveWorkspace(cwd)
      const project = yield* ensureProject(loaded.connection, workspace.projectRoot)
      const strategy = workspaceStrategy(workspace, process.platform)
      const reused = yield* findEmptyThread(loaded.connection, project.id, strategy, workspace, held)
      if (reused !== undefined) return { threadId: reused, selection, dirty: true, instructions, placeholder: true }
      const launched = yield* t3Call(loaded.connection, launchThread({
        projectId: project.id,
        title: PLACEHOLDER_TITLE,
        runtimeMode: mode,
        modelSelection: model,
        workspaceStrategy: strategy,
        clientRequestId: randomUUID(),
      }))
      return { threadId: launched.threadId, selection, dirty: false, instructions, placeholder: true }
    },
  )
}

/**
 * Opens an existing T3 thread for a resumed Linear session. The selection is
 * the thread's own model when the list offers it, else the initial one; the
 * thread is left on its model until the worker changes the selection.
 *
 * @example
 * ```ts
 * import { resumeThread, type LoadedT3 } from './session.js'
 *
 * const resume = (loaded: LoadedT3) => resumeThread(loaded, 'thr_example_1')
 * ```
 * @param loaded - T3 signed in, with its models.
 * @param threadId - The thread the session id names.
 * @returns The thread and the state the session starts in; a missing thread fails with T3's `thread_not_found` code.
 */
export function resumeThread(loaded: LoadedT3, threadId: string): Effect.Effect<OpenedThread, SessionFailed | McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Reads the thread and its model.
     *
     * @returns The opened thread.
     */
    function* () {
      const read = yield* t3Call(loaded.connection, readThread(threadId))
      const current = yield* t3Call(loaded.connection, readThreadModel(threadId))
      const own = current.modelSelection === undefined || current.modelSelection === null ? undefined : selectionForThreadModel(loaded.catalog, current.modelSelection)
      const selection = own ?? initialSelection(loaded.catalog)
      if (selection === undefined) return yield* new SessionFailed({ message: 'T3 Code offers no models to run this session with.' })
      return { threadId, selection, dirty: false, instructions: 'absent', placeholder: read.thread.title === PLACEHOLDER_TITLE }
    },
  )
}

/**
 * Builds the session state for an opened thread. The prompt fibers live in
 * the session scope, so closing it stops them.
 *
 * @example
 * ```ts
 * import type { Scope } from 'effect'
 * import { makeThreadSession, type LoadedT3, type OpenedThread } from './session.js'
 *
 * const make = (scope: Scope.CloseableScope, loaded: LoadedT3, opened: OpenedThread) => makeThreadSession(scope, loaded, opened)
 * ```
 * @param scope - The session scope, which holds the sign-in.
 * @param loaded - T3 signed in, with its models.
 * @param opened - The thread and its starting state.
 * @returns The session, ready for prompts.
 */
export function makeThreadSession(scope: Scope.CloseableScope, loaded: LoadedT3, opened: OpenedThread): Effect.Effect<ThreadSession> {
  return Effect.gen(
    /**
     * Creates the session's references, lock and fiber set.
     *
     * @returns The session.
     */
    function* () {
      return {
        _tag: 'thread' as const,
        scope,
        connection: loaded.connection,
        catalog: loaded.catalog,
        threadId: opened.threadId,
        selection: yield* Ref.make<Selection | undefined>(opened.selection),
        dirty: yield* Ref.make(opened.dirty),
        instructions: yield* Ref.make<InstructionsMode>(opened.instructions),
        placeholder: yield* Ref.make(opened.placeholder),
        lock: yield* Effect.makeSemaphore(1),
        cancels: yield* Ref.make<ReadonlyArray<Deferred.Deferred<void>>>([]),
        prompts: yield* Scope.extend(FiberSet.make<void, never>(), scope),
      }
    },
  )
}

/**
 * Makes the cancel signal of a prompt about to start, and records it at once,
 * before the prompt's fiber runs, so a `session/cancel` that arrives right
 * after the prompt is not lost.
 *
 * @example
 * ```ts
 * import { admitPrompt, type ThreadSession } from './session.js'
 *
 * const admit = (session: ThreadSession) => admitPrompt(session)
 * ```
 * @param session - The open thread session.
 * @returns The prompt's cancel signal, to pass to {@link runPrompt}.
 */
export function admitPrompt(session: ThreadSession): Effect.Effect<Deferred.Deferred<void>> {
  return Effect.gen(
    /**
     * Makes and records the signal.
     *
     * @returns The signal.
     */
    function* () {
      const cancel = yield* Deferred.make<void>()
      yield* Ref.update(
        session.cancels,
        /**
         * Adds the signal.
         *
         * @param cancels - The signals recorded so far.
         * @returns The signals with this one added.
         */
        (cancels) => [...cancels, cancel],
      )
      return cancel
    },
  )
}

/**
 * Asks the prompts of a session to stop: the one in progress and any waiting
 * for it. A cancel with no prompt started does nothing.
 *
 * @example
 * ```ts
 * import { requestCancel, type ThreadSession } from './session.js'
 *
 * const stop = (session: ThreadSession) => requestCancel(session)
 * ```
 * @param session - The open thread session.
 * @returns An effect that completes at once.
 */
export function requestCancel(session: ThreadSession): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Completes every recorded cancel signal.
     *
     * @returns Nothing.
     */
    function* () {
      for (const cancel of yield* Ref.get(session.cancels)) yield* Deferred.succeed(cancel, undefined)
    },
  )
}

/** One prompt in progress: the session, the way out to the worker and what has been relayed. */
interface Turn {
  /** The session. */
  readonly session: ThreadSession
  /** Sends one update. */
  readonly emit: Emit
  /** What has been relayed so far. */
  readonly relay: Ref.Ref<RelayState>
  /** The run being relayed, once the message is sent. */
  readonly run: Ref.Ref<string | undefined>
  /** Whether the message has gone to T3, so a run may exist even before its id is known. */
  readonly sending: Ref.Ref<boolean>
  /** Completed once the send has ended, either way, and any run id is recorded. */
  readonly sent: Deferred.Deferred<void>
}

/** How a turn ended, before its tool steps are closed and the prompt answered. */
interface TurnEnd {
  /** The status that closes tool steps still open. */
  readonly close: 'completed' | 'failed'
  /** A last sentence for the worker, if the turn needs one. */
  readonly sentence: string | undefined
}

/**
 * Relays one item and sends its updates, as one step that an interruption
 * does not split.
 *
 * @param turn - The prompt in progress.
 * @param item - The item, with its whole text.
 * @returns An effect that completes once the updates are sent.
 */
function relayOne(turn: Turn, item: TimelineItem): Effect.Effect<void> {
  return Effect.uninterruptible(Effect.gen(
    /**
     * Advances the relay state and sends the updates.
     *
     * @returns Nothing.
     */
    function* () {
      const step = relayItem(yield* Ref.get(turn.relay), item)
      yield* Ref.set(turn.relay, step.state)
      for (const update of step.updates) yield* turn.emit(update)
    },
  ))
}

/**
 * Closes the tool steps still open, so the worker sees each one end before
 * the prompt is answered.
 *
 * @param turn - The prompt in progress.
 * @param status - The status to close them with.
 * @returns An effect that completes once the updates are sent.
 */
function closeTools(turn: Turn, status: 'completed' | 'failed'): Effect.Effect<void> {
  return Effect.uninterruptible(Effect.gen(
    /**
     * Closes the open steps.
     *
     * @returns Nothing.
     */
    function* () {
      const step = closeOpenTools(yield* Ref.get(turn.relay), status)
      yield* Ref.set(turn.relay, step.state)
      for (const update of step.updates) yield* turn.emit(update)
    },
  ))
}

/**
 * Sends one sentence from the bridge, joined to the reply when there is one,
 * else as a message of its own.
 *
 * @param turn - The prompt in progress.
 * @param text - The sentence.
 * @returns An effect that completes once it is sent.
 */
function say(turn: Turn, text: string): Effect.Effect<void> {
  return Effect.uninterruptible(Effect.gen(
    /**
     * Adds the sentence to the relay state and sends it.
     *
     * @returns Nothing.
     */
    function* () {
      const step = sentence(yield* Ref.get(turn.relay), 't3-linear-' + randomUUID(), text)
      yield* Ref.set(turn.relay, step.state)
      for (const update of step.updates) yield* turn.emit(update)
    },
  ))
}

/**
 * Ends a sentence with a full stop when it has no closing mark.
 *
 * @param text - Words that may lack a closing mark.
 * @returns The words, ending with a full stop, question mark or exclamation mark.
 */
function sentenceOf(text: string): string {
  const trimmed = text.trim()
  return /[.!?]$/.test(trimmed) ? trimmed : trimmed + '.'
}

/**
 * Reads the rest of an item whose text T3 cut, so that it is relayed whole.
 *
 * @param turn - The prompt in progress.
 * @param item - The cut item.
 * @returns The item with its whole text.
 */
function wholeItem(turn: Turn, item: TimelineItem): Effect.Effect<TimelineItem, McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Follows the text offsets until the text is complete.
     *
     * @returns The whole item.
     */
    function* () {
      let text = item.text ?? ''
      let offset = item.textTruncated === true ? item.nextTextOffset ?? null : null
      for (let reads = 0; offset !== null && reads < MAX_TEXT_READS; reads += 1) {
        const page = yield* t3Call(turn.session.connection, readItemText(turn.session.threadId, item.itemId, offset))
        const piece = page.items.find(
          /**
           * Picks the item asked for.
           *
           * @param candidate - An item of the page.
           * @returns True for the item asked for.
           */
          (candidate) => candidate.itemId === item.itemId,
        )
        if (piece === undefined) break
        text += piece.text ?? ''
        offset = piece.textTruncated === true ? piece.nextTextOffset ?? null : null
      }
      return { ...item, text, textTruncated: false, nextTextOffset: null }
    },
  )
}

/** Where a relay pass ended: the next cursor and the thread as T3 last described it. */
interface PassEnd {
  /** The position the next pass starts after. */
  readonly cursor: number
  /** The thread, from the last page read. */
  readonly thread: Timeline['thread']
}

/**
 * Tells whether an item belongs to one of the relayed runs.
 *
 * @param item - The activity item.
 * @param runs - The runs being relayed.
 * @returns True for an item of a relayed run.
 */
function ofRuns(item: TimelineItem, runs: ReadonlySet<string>): boolean {
  return item.runId !== undefined && item.runId !== null && runs.has(item.runId)
}

/**
 * Relays one item read from T3, reading the rest of its text first when the
 * relay needs it whole. A to-do list still open is kept in `watched`, to be
 * read again by its id, since it does not hold the cursor back.
 *
 * @param turn - The prompt in progress.
 * @param item - The item as T3 last read it.
 * @param watched - The open to-do lists of the relayed runs, by item id.
 * @returns An effect that completes once the item is relayed.
 */
function relayRead(turn: Turn, item: TimelineItem, watched: Set<string>): Effect.Effect<void, McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Completes the text when needed and relays the item.
     *
     * @returns Nothing.
     */
    function* () {
      if (item.type === 'todo_list' && isFinished(item)) watched.delete(item.itemId)
      else if (item.type === 'todo_list') watched.add(item.itemId)
      yield* relayOne(turn, needsWholeText(yield* Ref.get(turn.relay), item) ? yield* wholeItem(turn, item) : item)
    },
  )
}

/**
 * Reads the activity after the cursor, page by page, and relays the items of
 * the tracked runs; then reads again, by id, each open to-do list the pages
 * passed over.
 *
 * @param turn - The prompt in progress.
 * @param cursor - The position the read starts after.
 * @param runs - The runs being relayed.
 * @param watched - The open to-do lists of the relayed runs, by item id.
 * @returns The next cursor and the thread.
 */
function relayPass(turn: Turn, cursor: number, runs: ReadonlySet<string>, watched: Set<string>): Effect.Effect<PassEnd, McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Reads the pages and relays each item of a tracked run.
     *
     * @returns The next cursor and the thread.
     */
    function* () {
      const seen: Array<TimelineItem> = []
      let from = cursor
      let thread: Timeline['thread'] | undefined
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const timeline = yield* t3Call(turn.session.connection, readActivity(turn.session.threadId, from))
        thread = timeline.thread
        for (const item of timeline.items) {
          seen.push(item)
          if (ofRuns(item, runs)) yield* relayRead(turn, item, watched)
        }
        const last = timeline.items.at(-1)
        if (timeline.hasMore !== true || last === undefined) break
        const next = timeline.nextPosition ?? last.position
        if (next <= from) break
        from = next
      }
      const read = new Set(seen.map(
        /**
         * Takes an item's id.
         *
         * @param item - An item read.
         * @returns Its id.
         */
        (item) => item.itemId,
      ))
      for (const itemId of [...watched]) {
        if (read.has(itemId)) continue
        const again = yield* t3Call(turn.session.connection, readItemText(turn.session.threadId, itemId, 0))
        thread = again.thread
        const item = again.items.find(
          /**
           * Picks the item asked for.
           *
           * @param candidate - An item of the page.
           * @returns True for the item asked for.
           */
          (candidate) => candidate.itemId === itemId,
        )
        if (item === undefined) watched.delete(itemId)
        else yield* relayRead(turn, item, watched)
      }
      // A pass always reads at least one page, so the thread is known.
      return { cursor: advanceCursor(cursor, seen, runs), thread: thread as Timeline['thread'] }
    },
  )
}

/**
 * Describes how a finished run ended.
 *
 * @param status - The run's final status.
 * @param errors - The text of the run's error items.
 * @returns How the turn ends.
 */
function runEnd(status: string, errors: ReadonlyArray<string>): TurnEnd {
  if (status === 'completed' || status === 'idle') return { close: 'completed', sentence: undefined }
  if (status === 'failed') {
    const reason = errors.at(-1)
    return { close: 'failed', sentence: reason === undefined ? 'The T3 run failed without giving a reason.' : 'The T3 run failed: ' + sentenceOf(reason) }
  }
  return { close: 'failed', sentence: 'The T3 run was stopped in T3 Code before it finished.' }
}

/**
 * Tells whether a run is blocked on something only T3 can give: the run waits
 * for an approval or an answer, or it has not started and the thread's
 * current run waits for one, so it would sit in the queue until someone
 * answers in T3.
 *
 * @param status - The relayed run's status from the last wait.
 * @param thread - The thread as last read.
 * @returns Why the run is blocked, or undefined when it is not.
 */
function blockedBy(status: string, thread: Timeline['thread']): 'waiting' | 'queued' | undefined {
  if (status === 'waiting') return 'waiting'
  const threadWaits = thread.status === 'waiting' || (thread.pendingRequestCount ?? 0) > 0
  return NOT_STARTED.has(status) && threadWaits ? 'queued' : undefined
}

/**
 * Relays a run until it ends: reads the new activity, waits up to a second
 * for the run, and repeats. A restarted run is followed under its new id. A
 * run that keeps waiting for an answer only T3 can give, or keeps waiting in
 * the queue behind a run that does, ends the turn with a sentence.
 *
 * @param turn - The prompt in progress.
 * @param runId - The run the message started or joined.
 * @param start - The position the first read starts after.
 * @returns How the turn ends.
 */
function followRun(turn: Turn, runId: string, start: number): Effect.Effect<TurnEnd, McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Alternates reads and waits until the run is over.
     *
     * @returns How the turn ends.
     */
    function* () {
      const runs = new Set([runId])
      const watched = new Set<string>()
      let current = runId
      let cursor = start
      let blocked = 0
      for (;;) {
        const pass = yield* relayPass(turn, cursor, runs, watched)
        cursor = pass.cursor
        const waited = yield* t3Call(turn.session.connection, waitForRun(turn.session.threadId, current, WAIT_MS))
        if (waited.runId !== null && waited.runId !== current) {
          runs.add(waited.runId)
          current = waited.runId
          yield* Ref.set(turn.run, current)
        }
        if (TERMINAL_RUN_STATUSES.has(waited.status) || waited.status === 'idle') {
          yield* relayPass(turn, cursor, runs, watched)
          return runEnd(waited.status, (yield* Ref.get(turn.relay)).errors)
        }
        const reason = blockedBy(waited.status, pass.thread)
        blocked = reason === undefined ? 0 : blocked + 1
        if (reason !== undefined && blocked >= WAITING_POLLS) {
          yield* relayPass(turn, cursor, runs, watched)
          return { close: 'failed', sentence: reason === 'waiting' ? WAITING_SENTENCE : QUEUED_SENTENCE }
        }
      }
    },
  )
}

/**
 * Switches the thread to the selection when it changed. A refusal is given
 * back as the sentence that ends the turn, and the switch is tried again
 * before the next message.
 *
 * @param session - The open thread session.
 * @returns A sentence when T3 refused, else undefined.
 */
function applySelection(session: ThreadSession): Effect.Effect<string | undefined, never, T3Client> {
  return Effect.gen(
    /**
     * Configures the thread when the selection is dirty.
     *
     * @returns The refusal sentence, or undefined.
     */
    function* () {
      // Cleared before the selection is read, so a change made while T3
      // switches the thread marks it again and is applied next time.
      if (!(yield* Ref.getAndSet(session.dirty, false))) return undefined
      const selection = yield* Ref.get(session.selection)
      const model = selection === undefined ? undefined : threadModelFor(session.catalog, selection)
      if (model === undefined) return undefined
      const configured = yield* Effect.either(t3Call(session.connection, configureThread(session.threadId, model)))
      if (Either.isRight(configured)) return undefined
      yield* Ref.set(session.dirty, true)
      return 'The message was not sent, because T3 Code did not switch the thread to the chosen model. ' + configured.left.message
    },
  )
}

/**
 * Renames a thread that still has the placeholder title after the issue the
 * first message is about. A failed rename is ignored.
 *
 * @param session - The open thread session.
 * @param title - The new title, if the message gave one.
 * @returns An effect that completes once the rename was tried.
 */
function renamePlaceholder(session: ThreadSession, title: string | undefined): Effect.Effect<void, never, T3Client> {
  return Effect.gen(
    /**
     * Renames once.
     *
     * @returns Nothing.
     */
    function* () {
      if (title === undefined || !(yield* Ref.get(session.placeholder))) return
      yield* Ref.set(session.placeholder, false)
      yield* Effect.ignore(t3Call(session.connection, renameThread(session.threadId, title)))
    },
  )
}

/**
 * Sends the message and records its run, as one step a cancel cannot split:
 * T3 may start the run as soon as it has the message, so its id must be known
 * to stop it. When the prompt is stopped mid-send, the send carries on in the
 * background and {@link interruptTurn} waits for it.
 *
 * @param turn - The prompt in progress.
 * @param message - The text to send.
 * @returns The run the message started or joined.
 */
function sendOnce(turn: Turn, message: string): Effect.Effect<{ readonly runId: string | null }, McpCallFailed, T3Client> {
  return Effect.disconnect(Effect.uninterruptible(Effect.gen(
    /**
     * Marks the send, sends, and records the run.
     *
     * @returns The send's answer.
     */
    function* () {
      yield* Ref.set(turn.sending, true)
      const sent = yield* t3Call(turn.session.connection, sendMessage(turn.session.threadId, message, randomUUID()))
      if (sent.runId !== null) yield* Ref.set(turn.run, sent.runId)
      return sent
    },
  ).pipe(Effect.ensuring(Deferred.succeed(turn.sent, undefined)))))
}

/**
 * Runs one prompt turn: builds the message, applies the selection, renames a
 * placeholder thread, sends the message and relays the run.
 *
 * @param turn - The prompt in progress.
 * @param blocks - The prompt's content blocks.
 * @returns How the turn ends.
 */
function promptTurn(turn: Turn, blocks: ReadonlyArray<unknown>): Effect.Effect<TurnEnd, McpCallFailed | SessionFailed, T3Client> {
  return Effect.gen(
    /**
     * Sends the message and follows its run.
     *
     * @returns How the turn ends.
     */
    function* () {
      const { session } = turn
      const built = buildMessage(blocks, yield* Ref.getAndSet(session.instructions, 'absent'))
      if (built.message.trim() === '') return { close: 'completed', sentence: 'The message was empty, so nothing was sent to T3 Code.' }
      const refused = yield* applySelection(session)
      if (refused !== undefined) return { close: 'completed', sentence: refused }
      yield* renamePlaceholder(session, built.title)
      const before = yield* t3Call(session.connection, readThread(session.threadId))
      const sent = yield* sendOnce(turn, built.message)
      if (sent.runId === null) return yield* new SessionFailed({ message: 'T3 Code took the message but did not start a run for it.' })
      return yield* followRun(turn, sent.runId, before.thread.itemCount - 1)
    },
  )
}

/**
 * Stops the run of a cancelled prompt in T3, without stopping the thread.
 * When the message was still being sent, the send is let finish first, so
 * its run is known. This waits at most {@link INTERRUPT_LIMIT}, so the prompt
 * is answered in time; what is left carries on in the session's background
 * until the session closes. A failure is ignored.
 *
 * @param turn - The prompt in progress.
 * @returns An effect that completes within {@link INTERRUPT_LIMIT}.
 */
function interruptTurn(turn: Turn): Effect.Effect<void, never, T3Client> {
  return Effect.gen(
    /**
     * Interrupts the run, if one was started.
     *
     * @returns Nothing.
     */
    function* () {
      if (!(yield* Ref.get(turn.sending))) return
      const stop = Effect.gen(
        /**
         * Waits for the send, then interrupts its run.
         *
         * @returns Nothing.
         */
        function* () {
          yield* Effect.asVoid(Deferred.await(turn.sent))
          const runId = yield* Ref.get(turn.run)
          if (runId !== undefined) yield* Effect.ignore(t3Call(turn.session.connection, interruptRun(turn.session.threadId, runId)))
        },
      )
      const fiber = yield* FiberSet.run(turn.session.prompts, stop)
      yield* Fiber.await(fiber).pipe(Effect.timeout(INTERRUPT_LIMIT), Effect.ignore)
    },
  )
}

/**
 * Runs the turn against the cancel signal and finishes it: on a cancel the
 * run is interrupted; in every case the open tool steps are closed and any
 * last sentence is sent, all before the answer.
 *
 * @param turn - The prompt in progress.
 * @param blocks - The prompt's content blocks.
 * @param cancel - Completed by `session/cancel`.
 * @returns Why the turn ended.
 */
function finishTurn(turn: Turn, blocks: ReadonlyArray<unknown>, cancel: Deferred.Deferred<void>): Effect.Effect<StopReason, never, T3Client> {
  return Effect.gen(
    /**
     * Races the turn with the cancel signal.
     *
     * @returns The stop reason.
     */
    function* () {
      const ended = yield* Effect.raceFirst(Effect.map(Effect.either(promptTurn(turn, blocks)), Option.some), Effect.as(Deferred.await(cancel), Option.none()))
      if (Option.isNone(ended)) {
        yield* interruptTurn(turn)
        yield* closeTools(turn, 'failed')
        return 'cancelled'
      }
      if (Either.isLeft(ended.value)) {
        yield* closeTools(turn, 'failed')
        yield* say(turn, 'T3 Code could not run this message. ' + sentenceOf(ended.value.left.message))
        return 'end_turn'
      }
      yield* closeTools(turn, ended.value.right.close)
      if (ended.value.right.sentence !== undefined) yield* say(turn, ended.value.right.sentence)
      return 'end_turn'
    },
  )
}

/**
 * Answers one `session/prompt`: sends the message to the thread and relays
 * the run as session updates until it ends, then gives the stop reason. A
 * failure becomes one sentence and `end_turn`; `session/cancel` interrupts the
 * run and gives `cancelled`. Every update is sent before this completes, and
 * every tool step is closed, also when the prompt is stopped or fails
 * unexpectedly. Prompts of one session run one at a time; one cancelled
 * while it waited for another ends at once.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { admitPrompt, runPrompt, type ThreadSession } from './session.js'
 *
 * const answer = (session: ThreadSession) =>
 *   Effect.flatMap(admitPrompt(session), (cancel) => runPrompt(session, [{ type: 'text', text: 'Fix the login bug.' }], () => Effect.void, cancel))
 * ```
 * @param session - The open thread session.
 * @param blocks - The prompt's content blocks.
 * @param emit - Sends one session update to the worker.
 * @param cancel - The prompt's cancel signal, from {@link admitPrompt}.
 * @returns Why the turn ended.
 */
export function runPrompt(session: ThreadSession, blocks: ReadonlyArray<unknown>, emit: Emit, cancel: Deferred.Deferred<void>): Effect.Effect<StopReason, never, T3Client> {
  return session.lock.withPermits(1)(Effect.gen(
    /**
     * Sets up the turn and runs it.
     *
     * @returns The stop reason.
     */
    function* () {
      if (yield* Deferred.isDone(cancel)) return 'cancelled' as const
      const turn: Turn = {
        session,
        emit,
        relay: yield* Ref.make(emptyRelay),
        run: yield* Ref.make<string | undefined>(undefined),
        sending: yield* Ref.make(false),
        sent: yield* Deferred.make<void>(),
      }
      return yield* finishTurn(turn, blocks, cancel).pipe(Effect.onExit(
        /**
         * Closes the open tool steps when the turn did not finish: the
         * session closed mid-turn, or something failed unexpectedly.
         *
         * @param exit - How the turn ended.
         * @returns An effect that sends the closing updates.
         */
        (exit) => Exit.isSuccess(exit) ? Effect.void : closeTools(turn, 'failed'),
      ))
    },
  )).pipe(Effect.ensuring(Ref.update(
    session.cancels,
    /**
     * Forgets this prompt's cancel signal.
     *
     * @param cancels - The signals recorded.
     * @returns The signals without this one.
     */
    (cancels) => cancels.filter(
      /**
       * Keeps the other prompts' signals.
       *
       * @param other - A recorded signal.
       * @returns True for a signal of another prompt.
       */
      (other) => other !== cancel,
    ),
  )))
}
