/**
 * @file src/threads.ts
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

import type { HttpClient } from '@effect/platform'
import { Effect, Schema } from 'effect'
import type { RuntimeMode } from './environment.js'
import { McpCallFailed } from './errors.js'
import { callTool, type McpConnection, ProjectRecord, type T3Project, toProject } from './mcp.js'

// The T3 tools a Linear session uses, each described as a tool call: its name,
// its arguments and the schema its answer is decoded with. Only the fields
// this program reads are named; T3 sends more, which Schema ignores.

/**
 * One call to a T3 tool with the decoder for its answer. Building the call is
 * pure; {@link callT3} sends it, and `T3Client.call` sends it with the live
 * platform services.
 *
 * @example
 * ```ts
 * import { renameThread, type ToolCall } from './threads.js'
 *
 * const call: ToolCall<unknown> = renameThread('t1', 'Fix the login bug')
 * call.name // => 't3_thread_update'
 * ```
 * @template A - The decoded answer.
 */
export interface ToolCall<A> {
  /** The T3 tool name. */
  readonly name: string
  /** The tool arguments. */
  readonly args: Readonly<Record<string, unknown>>
  /** Decodes the tool's structured answer. */
  readonly decode: (raw: unknown) => Effect.Effect<A, McpCallFailed>
  /**
   * Set for a call T3 must not get twice, such as sending a message: after a
   * connection that broke mid-call it is not sent again, because T3 may
   * already have acted on it.
   */
  readonly once?: boolean
}

/**
 * Builds a tool call whose answer is decoded with a schema. An answer of
 * another shape fails with one plain sentence.
 *
 * @template A - The decoded answer.
 * @template I - The answer's JSON shape before decoding.
 * @param name - The T3 tool name.
 * @param args - The tool arguments.
 * @param schema - The expected shape of the answer.
 * @returns The tool call.
 */
function decoded<A, I>(name: string, args: Readonly<Record<string, unknown>>, schema: Schema.Schema<A, I>): ToolCall<A> {
  return {
    name,
    args,
    /**
     * Decodes the answer, reporting a shape this program does not understand.
     *
     * @param raw - The tool's structured answer.
     * @returns The decoded answer.
     */
    decode: (raw) => Schema.decodeUnknown(schema)(raw).pipe(Effect.orElseFail(
      /**
       * Reports an answer of the wrong shape.
       *
       * @returns The failure shown to the user.
       */
      () => new McpCallFailed({ method: name, message: 'T3 Code answered the tool ' + name + ' in a shape this program does not understand.' }),
    )),
  }
}

/**
 * Sends a tool call and decodes its answer.
 *
 * @example
 * ```ts
 * import type { McpConnection } from './mcp.js'
 * import { callT3, renameThread } from './threads.js'
 *
 * const rename = (connection: McpConnection) => callT3(connection, renameThread('t1', 'Fix the login bug'))
 * ```
 * @template A - The decoded answer.
 * @param connection - The MCP conversation.
 * @param call - The tool call.
 * @returns The decoded answer.
 */
export function callT3<A>(connection: McpConnection, call: ToolCall<A>): Effect.Effect<A, McpCallFailed, HttpClient.HttpClient> {
  return Effect.flatMap(callTool(connection, call.name, call.args), call.decode)
}

/**
 * The run statuses after which a T3 run does nothing more.
 *
 * @example
 * ```ts
 * import { TERMINAL_RUN_STATUSES } from './threads.js'
 *
 * TERMINAL_RUN_STATUSES.has('waiting') // => false
 * ```
 */
export const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'])

/** A model option value: an effort name or a toggle. */
const OptionValue = Schema.Union(Schema.String, Schema.Boolean, Schema.Number)

/**
 * A thread's model as T3 reads it back: the provider instance, the model and
 * its options, in T3's array form or the older record form.
 *
 * @example
 * ```ts
 * import { Schema } from 'effect'
 * import { ModelSelection } from './threads.js'
 *
 * Schema.decodeUnknownSync(ModelSelection)({ instanceId: 'codex', model: 'm' }).model // => 'm'
 * ```
 */
export const ModelSelection = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optional(Schema.NullOr(Schema.Union(
    Schema.Array(Schema.Struct({ id: Schema.String, value: OptionValue })),
    Schema.Record({ key: Schema.String, value: OptionValue }),
  ))),
})

/**
 * A decoded {@link ModelSelection}.
 *
 * @example
 * ```ts
 * import type { ModelSelection } from './threads.js'
 *
 * const selection: ModelSelection = { instanceId: 'codex', model: 'm', options: [{ id: 'effort', value: 'high' }] }
 * ```
 */
export type ModelSelection = typeof ModelSelection.Type

/**
 * Where a new thread works: the project's own folder, or one of its existing
 * git worktrees.
 *
 * @example
 * ```ts
 * import type { WorkspaceStrategy } from './threads.js'
 *
 * const strategy: WorkspaceStrategy = { type: 'existing_worktree', worktreePath: '/h/src/example-wt' }
 * ```
 */
export type WorkspaceStrategy = { readonly type: 'root' } | { readonly type: 'existing_worktree'; readonly worktreePath: string }

/**
 * Creates a T3 project for a folder through `t3_project_create`, with no scripts.
 *
 * @example
 * ```ts
 * import { createProject } from './threads.js'
 *
 * createProject('Linear: example', '/h/src/example').name // => 't3_project_create'
 * ```
 * @param title - The name T3 shows for the project.
 * @param workspaceRoot - The folder the project works in.
 * @returns The tool call, answered with the new project.
 */
export function createProject(title: string, workspaceRoot: string): ToolCall<T3Project> {
  const call = decoded('t3_project_create', { title, workspaceRoot }, ProjectRecord)
  return {
    ...call,
    /**
     * Decodes the new project.
     *
     * @param raw - The tool's structured answer.
     * @returns The project.
     */
    decode: (raw) => Effect.map(call.decode(raw), toProject),
  }
}

const ThreadSummary = Schema.Struct({
  threadId: Schema.String,
  title: Schema.String,
  itemCount: Schema.Number,
  latestRunId: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.optional(Schema.String),
})

const ThreadPage = Schema.Struct({
  threads: Schema.Array(ThreadSummary),
  nextCursor: Schema.optional(Schema.NullOr(Schema.Number)),
})

/**
 * One page of a project's threads, as `t3_thread_list` gives it.
 *
 * @example
 * ```ts
 * import type { ThreadPage } from './threads.js'
 *
 * const page: ThreadPage = { threads: [{ threadId: 't1', title: 'Example', itemCount: 0, latestRunId: null }], nextCursor: null }
 * ```
 */
export type ThreadPage = typeof ThreadPage.Type

/**
 * Lists one page of a project's threads whose title contains a text, through
 * `t3_thread_list`.
 *
 * @example
 * ```ts
 * import { listThreads } from './threads.js'
 *
 * listThreads('p1', 'linear session', undefined).args // => { projectId: 'p1', titleContains: 'linear session', limit: 100 }
 * ```
 * @param projectId - The T3 project to list.
 * @param titleContains - Text the title must contain, compared in lower case.
 * @param cursor - The page cursor from the previous page, if any.
 * @returns The tool call, answered with the page.
 */
export function listThreads(projectId: string, titleContains: string, cursor: number | undefined): ToolCall<ThreadPage> {
  const args = cursor === undefined ? { projectId, titleContains, limit: 100 } : { projectId, titleContains, limit: 100, cursor }
  return decoded('t3_thread_list', args, ThreadPage)
}

/**
 * What a new idle thread is launched with.
 *
 * @example
 * ```ts
 * import type { LaunchRequest } from './threads.js'
 *
 * const launch: LaunchRequest = {
 *   projectId: 'p1',
 *   title: 'Waiting',
 *   runtimeMode: 'full-access',
 *   modelSelection: { instanceId: 'codex', model: 'm', options: [] },
 *   workspaceStrategy: { type: 'root' },
 *   clientRequestId: 'r1',
 * }
 * ```
 */
export interface LaunchRequest {
  /** The project the thread belongs to. */
  readonly projectId: string
  /** The thread title. */
  readonly title: string
  /** The runtime mode. */
  readonly runtimeMode: RuntimeMode
  /** The model, with its options as an array. */
  readonly modelSelection: ModelSelection
  /** The folder the thread works in. */
  readonly workspaceStrategy: WorkspaceStrategy
  /** Makes a repeated launch return the same thread. */
  readonly clientRequestId: string
}

const Launched = Schema.Struct({ threadId: Schema.String })

/**
 * Launches an idle thread, with no message, through `t3_thread_launch`.
 *
 * @example
 * ```ts
 * import { launchThread } from './threads.js'
 *
 * launchThread({
 *   projectId: 'p1',
 *   title: 'Waiting',
 *   runtimeMode: 'full-access',
 *   modelSelection: { instanceId: 'codex', model: 'm', options: [] },
 *   workspaceStrategy: { type: 'root' },
 *   clientRequestId: 'r1',
 * }).name // => 't3_thread_launch'
 * ```
 * @param launch - What the thread is launched with.
 * @returns The tool call, answered with the new thread's id.
 */
export function launchThread(launch: LaunchRequest): ToolCall<typeof Launched.Type> {
  return decoded('t3_thread_launch', { ...launch }, Launched)
}

const TimelineItem = Schema.Struct({
  position: Schema.Number,
  itemId: Schema.String,
  runId: Schema.optional(Schema.NullOr(Schema.String)),
  type: Schema.String,
  status: Schema.String,
  title: Schema.optional(Schema.NullOr(Schema.String)),
  text: Schema.optional(Schema.NullOr(Schema.String)),
  textTruncated: Schema.optional(Schema.Boolean),
  nextTextOffset: Schema.optional(Schema.NullOr(Schema.Number)),
  // Set only on user and assistant messages: the message's id, who wrote it
  // (user, agent or system) and where it came from (web, mobile, mcp,
  // provider or server).
  messageId: Schema.optional(Schema.NullOr(Schema.String)),
  createdBy: Schema.optional(Schema.NullOr(Schema.String)),
  creationSource: Schema.optional(Schema.NullOr(Schema.String)),
})

/**
 * One item of a thread's activity: a message, a tool step, a plan or a notice.
 *
 * @example
 * ```ts
 * import type { TimelineItem } from './threads.js'
 *
 * const item: TimelineItem = { position: 3, itemId: 'i3', runId: 'r1', type: 'assistant_message', status: 'running', title: null, text: 'Hello' }
 * ```
 */
export type TimelineItem = typeof TimelineItem.Type

const Timeline = Schema.Struct({
  thread: Schema.Struct({
    threadId: Schema.String,
    projectId: Schema.optional(Schema.String),
    title: Schema.String,
    status: Schema.String,
    worktreePath: Schema.optional(Schema.NullOr(Schema.String)),
    itemCount: Schema.Number,
    pendingRequestCount: Schema.optional(Schema.Number),
    latestRunId: Schema.optional(Schema.NullOr(Schema.String)),
    activeRunId: Schema.optional(Schema.NullOr(Schema.String)),
    archived: Schema.optional(Schema.Boolean),
    link: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  items: Schema.Array(TimelineItem),
  nextPosition: Schema.optional(Schema.NullOr(Schema.Number)),
  hasMore: Schema.optional(Schema.Boolean),
})

/**
 * One page of a thread's activity, with the thread it belongs to.
 *
 * @example
 * ```ts
 * import type { Timeline } from './threads.js'
 *
 * const page: Timeline = { thread: { threadId: 't1', title: 'Example', status: 'idle', worktreePath: null, itemCount: 0 }, items: [], hasMore: false }
 * ```
 */
export type Timeline = typeof Timeline.Type

/**
 * Reads the thread itself and nothing of its activity, which is the cheapest
 * read: its title, status, worktree and item count.
 *
 * @example
 * ```ts
 * import { readThread } from './threads.js'
 *
 * readThread('t1').args // => { threadId: 't1', view: 'activity', limit: 1, runLimit: 1, maxCharsPerItem: 1 }
 * ```
 * @param threadId - The T3 thread to read.
 * @returns The tool call, answered with a page whose thread part is what matters.
 */
export function readThread(threadId: string): ToolCall<Timeline> {
  return decoded('t3_thread_read', { threadId, view: 'activity', limit: 1, runLimit: 1, maxCharsPerItem: 1 }, Timeline)
}

/** The most characters of one item's text a read returns; T3's own maximum. */
const ITEM_CHARACTERS = 20_000

/**
 * Reads the activity after a position, oldest first, up to 100 items or about
 * 30 KB, whichever comes first.
 *
 * @example
 * ```ts
 * import { readActivity } from './threads.js'
 *
 * readActivity('t1', 4).args // => { threadId: 't1', view: 'activity', afterPosition: 4, limit: 100, maxCharsPerItem: 20000 }
 * ```
 * @param threadId - The T3 thread to read.
 * @param afterPosition - Items after this position are returned; -1 reads from the start.
 * @returns The tool call, answered with the page.
 */
export function readActivity(threadId: string, afterPosition: number): ToolCall<Timeline> {
  return decoded('t3_thread_read', { threadId, view: 'activity', afterPosition, limit: 100, maxCharsPerItem: ITEM_CHARACTERS }, Timeline)
}

/**
 * Reads the rest of one item's text, from an offset T3 gave with a cut item.
 *
 * @example
 * ```ts
 * import { readItemText } from './threads.js'
 *
 * readItemText('t1', 'i3', 20000).args // => { threadId: 't1', itemId: 'i3', textOffset: 20000, view: 'activity', maxCharsPerItem: 20000 }
 * ```
 * @param threadId - The T3 thread to read.
 * @param itemId - The item whose text was cut.
 * @param textOffset - Where the next part of the text starts.
 * @returns The tool call, answered with a page holding that item.
 */
export function readItemText(threadId: string, itemId: string, textOffset: number): ToolCall<Timeline> {
  return decoded('t3_thread_read', { threadId, itemId, textOffset, view: 'activity', maxCharsPerItem: ITEM_CHARACTERS }, Timeline)
}

// The message's id comes back too, so the relay can tell the message apart
// when T3 puts it into a run that is already going.
const Sent = Schema.Struct({ runId: Schema.NullOr(Schema.String), messageId: Schema.optional(Schema.String) })

/**
 * Sends a message through `t3_thread_send` in queue mode: when the thread is
 * busy, the message waits for the current run.
 *
 * @example
 * ```ts
 * import { sendMessage } from './threads.js'
 *
 * sendMessage('t1', 'Fix the login bug.', 'r1').args // => { threadId: 't1', message: 'Fix the login bug.', mode: 'queue', clientRequestId: 'r1' }
 * ```
 * @param threadId - The T3 thread to send to.
 * @param message - The text to send.
 * @param clientRequestId - Makes a repeated send deliver the message once.
 * @returns The tool call, answered with the run the message started or joined; it is never sent twice.
 */
export function sendMessage(threadId: string, message: string, clientRequestId: string): ToolCall<typeof Sent.Type> {
  // T3 matches the retry key only within one sign-in, and a new sign-in follows a broken connection.
  return { ...decoded('t3_thread_send', { threadId, message, mode: 'queue', clientRequestId }, Sent), once: true }
}

const Waited = Schema.Struct({ runId: Schema.NullOr(Schema.String), status: Schema.String, timedOut: Schema.optional(Schema.Boolean) })

/**
 * The state of a run after a wait.
 *
 * @example
 * ```ts
 * import type { Waited } from './threads.js'
 *
 * const waited: Waited = { runId: 'r1', status: 'running', timedOut: true }
 * ```
 */
export type Waited = typeof Waited.Type

/**
 * Waits up to a time for a run to end, through `t3_thread_wait`. T3 answers at
 * once when the run has ended; the run id it gives can differ from the one
 * passed when the run was restarted.
 *
 * @example
 * ```ts
 * import { waitForRun } from './threads.js'
 *
 * waitForRun('t1', 'r1', 1000).args // => { threadId: 't1', runId: 'r1', timeoutMs: 1000 }
 * ```
 * @param threadId - The T3 thread the run belongs to.
 * @param runId - The run to wait for.
 * @param timeoutMs - The longest to wait, in milliseconds.
 * @returns The tool call, answered with the run's status.
 */
export function waitForRun(threadId: string, runId: string, timeoutMs: number): ToolCall<Waited> {
  return decoded('t3_thread_wait', { threadId, runId, timeoutMs }, Waited)
}

const ConfigureRead = Schema.Struct({ modelSelection: Schema.optional(Schema.NullOr(ModelSelection)) })

/**
 * Reads a thread's model through `t3_thread_configure` without changing it.
 *
 * @example
 * ```ts
 * import { readThreadModel } from './threads.js'
 *
 * readThreadModel('t1').args // => { threadId: 't1' }
 * ```
 * @param threadId - The T3 thread to read.
 * @returns The tool call, answered with the thread's model, when it has one.
 */
export function readThreadModel(threadId: string): ToolCall<typeof ConfigureRead.Type> {
  return decoded('t3_thread_configure', { threadId }, ConfigureRead)
}

/**
 * Changes a thread's model through `t3_thread_configure`. Another provider
 * instance makes T3 hand the thread over to that provider.
 *
 * @example
 * ```ts
 * import { configureThread } from './threads.js'
 *
 * configureThread('t1', { instanceId: 'codex', model: 'm', options: [] }).name // => 't3_thread_configure'
 * ```
 * @param threadId - The T3 thread to change.
 * @param modelSelection - The model, with its options as an array.
 * @returns The tool call; its answer is not read.
 */
export function configureThread(threadId: string, modelSelection: ModelSelection): ToolCall<unknown> {
  return decoded('t3_thread_configure', { threadId, modelSelection }, Schema.Unknown)
}

/**
 * Renames a thread through `t3_thread_update`.
 *
 * @example
 * ```ts
 * import { renameThread } from './threads.js'
 *
 * renameThread('t1', 'Fix the login bug').args // => { threadId: 't1', action: 'rename', title: 'Fix the login bug' }
 * ```
 * @param threadId - The T3 thread to rename.
 * @param title - The new title.
 * @returns The tool call; its answer is not read.
 */
export function renameThread(threadId: string, title: string): ToolCall<unknown> {
  return decoded('t3_thread_update', { threadId, action: 'rename', title }, Schema.Unknown)
}

/**
 * Settles a thread through `t3_thread_organize`, the same as Settle in T3: the
 * thread leaves the active list but keeps its history.
 *
 * @example
 * ```ts
 * import { settleThread } from './threads.js'
 *
 * settleThread('t1').args // => { threadId: 't1', action: 'settle' }
 * ```
 * @param threadId - The T3 thread to settle.
 * @returns The tool call; its answer is not read.
 */
export function settleThread(threadId: string): ToolCall<unknown> {
  return decoded('t3_thread_organize', { threadId, action: 'settle' }, Schema.Unknown)
}

const InterruptAnswer = Schema.Struct({ status: Schema.String })

/**
 * Asks T3 to interrupt one run through `t3_thread_interrupt`. Only that run is
 * interrupted: the thread itself is not stopped.
 *
 * @example
 * ```ts
 * import { interruptRun } from './threads.js'
 *
 * interruptRun('t1', 'r1').args // => { threadId: 't1', runId: 'r1', reason: 'Stopped from Linear.' }
 * ```
 * @param threadId - The T3 thread the run belongs to.
 * @param runId - The run to interrupt.
 * @returns The tool call, answered with what T3 did.
 */
export function interruptRun(threadId: string, runId: string): ToolCall<typeof InterruptAnswer.Type> {
  return decoded('t3_thread_interrupt', { threadId, runId, reason: 'Stopped from Linear.' }, InterruptAnswer)
}

const PendingList = Schema.Struct({ requestIds: Schema.Array(Schema.String) })

/**
 * Lists the questions a thread waits on, through `t3_pending_request`. T3
 * lists only questions still pending, never approvals.
 *
 * @example
 * ```ts
 * import { listPendingRequests } from './threads.js'
 *
 * listPendingRequests('t1').args // => { action: 'list', threadId: 't1' }
 * ```
 * @param threadId - The T3 thread.
 * @returns The tool call, answered with the ids of the pending questions.
 */
export function listPendingRequests(threadId: string): ToolCall<typeof PendingList.Type> {
  return decoded('t3_pending_request', { action: 'list', threadId }, PendingList)
}

const QuestionOption = Schema.Struct({
  label: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  value: Schema.optional(Schema.NullOr(Schema.String)),
})

/**
 * The choices of a question T3 sends without any.
 *
 * @returns An empty list.
 */
function noOptions(): ReadonlyArray<typeof QuestionOption.Type> {
  return []
}

/**
 * One question of a pending request, as T3 describes it: its id, a short
 * header, the question, the choices and how it may be answered.
 *
 * @example
 * ```ts
 * import { Schema } from 'effect'
 * import { Question } from './threads.js'
 *
 * Schema.decodeUnknownSync(Question)({ id: 'q1', header: 'Database', question: 'Which one?', options: [] }).id // => 'q1'
 * ```
 */
export const Question = Schema.Struct({
  id: Schema.String,
  header: Schema.optional(Schema.NullOr(Schema.String)),
  question: Schema.String,
  options: Schema.optionalWith(Schema.Array(QuestionOption), { default: noOptions }),
  multiSelect: Schema.optional(Schema.NullOr(Schema.Boolean)),
  allowCustomAnswer: Schema.optional(Schema.NullOr(Schema.Boolean)),
  required: Schema.optional(Schema.NullOr(Schema.Boolean)),
})

/**
 * A decoded {@link Question}.
 *
 * @example
 * ```ts
 * import type { Question } from './threads.js'
 *
 * const question: Question = { id: 'q1', header: 'Database', question: 'Which one?', options: [{ label: 'Postgres', value: 'postgres' }] }
 * ```
 */
export type Question = typeof Question.Type

const PendingRequest = Schema.Struct({ requestId: Schema.String, questions: Schema.Array(Question) })

/**
 * Reads one pending question request through `t3_pending_request`.
 *
 * @example
 * ```ts
 * import { readPendingRequest } from './threads.js'
 *
 * readPendingRequest('t1', 'req-1').args // => { action: 'read', threadId: 't1', requestId: 'req-1' }
 * ```
 * @param threadId - The T3 thread.
 * @param requestId - The request to read.
 * @returns The tool call, answered with the request's questions.
 */
export function readPendingRequest(threadId: string, requestId: string): ToolCall<typeof PendingRequest.Type> {
  return decoded('t3_pending_request', { action: 'read', threadId, requestId }, PendingRequest)
}

/**
 * Answers a pending question request through `t3_pending_request`. Each
 * answer is keyed by its question id. T3 offers no way to decline a question
 * over MCP.
 *
 * @example
 * ```ts
 * import { respondPendingRequest } from './threads.js'
 *
 * respondPendingRequest('t1', 'req-1', { q1: 'postgres' }).args
 * // => { action: 'respond', threadId: 't1', requestId: 'req-1', answers: { q1: 'postgres' } }
 * ```
 * @param threadId - The T3 thread.
 * @param requestId - The request to answer.
 * @param answers - The answers by question id.
 * @returns The tool call; its answer is not read.
 */
export function respondPendingRequest(threadId: string, requestId: string, answers: Readonly<Record<string, string | ReadonlyArray<string>>>): ToolCall<unknown> {
  return decoded('t3_pending_request', { action: 'respond', threadId, requestId, answers }, Schema.Unknown)
}

/**
 * A file to upload to T3: an image, or any other file.
 *
 * @example
 * ```ts
 * import type { UploadRequest } from './threads.js'
 *
 * const upload: UploadRequest = { type: 'image', name: 'image-1.png', mimeType: 'image/png', sizeBytes: 68 }
 * ```
 */
export interface UploadRequest {
  /** Whether T3 treats it as an image or a plain file. */
  readonly type: 'image' | 'file'
  /** The file name T3 shows. */
  readonly name: string
  /** The media type. */
  readonly mimeType: string
  /** The exact size in bytes. */
  readonly sizeBytes: number
}

/**
 * An attachment T3 has the bytes of, described for
 * `t3_thread_send_attachments`: T3 takes each one as an object with the
 * details it was prepared with, not as a bare id.
 *
 * @example
 * ```ts
 * import type { UploadedAttachment } from './threads.js'
 *
 * const image: UploadedAttachment = { type: 'image', id: 'att-1', name: 'image-1.png', mimeType: 'image/png', sizeBytes: 68 }
 * ```
 */
export interface UploadedAttachment extends UploadRequest {
  /** The attachment id `t3_attachment_prepare_upload` gave. */
  readonly id: string
}

const PreparedUpload = Schema.Struct({ attachmentId: Schema.String, relativeUrl: Schema.String })

/**
 * Asks T3 for a place to upload one attachment, through
 * `t3_attachment_prepare_upload`. The upload address is valid for ten minutes.
 *
 * @example
 * ```ts
 * import { prepareUpload } from './threads.js'
 *
 * prepareUpload({ type: 'image', name: 'image-1.png', mimeType: 'image/png', sizeBytes: 68 }).name // => 't3_attachment_prepare_upload'
 * ```
 * @param upload - What will be uploaded.
 * @returns The tool call, answered with the attachment id and its upload path.
 */
export function prepareUpload(upload: UploadRequest): ToolCall<typeof PreparedUpload.Type> {
  return decoded('t3_attachment_prepare_upload', { upload: { ...upload } }, PreparedUpload)
}

/**
 * Sends a message with uploaded attachments through
 * `t3_thread_send_attachments`. T3 refuses it for an archived thread. The
 * tool takes no send mode: T3 puts the message into the run going at the
 * time, if any, and answers with that run's id.
 *
 * @example
 * ```ts
 * import { sendAttachments } from './threads.js'
 *
 * const image = { type: 'image', id: 'att-1', name: 'image-1.png', mimeType: 'image/png', sizeBytes: 68 } as const
 * sendAttachments('t1', 'See the screenshot.', [image]).args.attachments // => [image]
 * ```
 * @param threadId - The T3 thread to send to.
 * @param message - The text sent with the attachments; left out when empty.
 * @param attachments - The uploaded attachments, one to eight, each described as it was prepared.
 * @returns The tool call, answered with the run the message started or joined; it is never sent twice.
 */
export function sendAttachments(threadId: string, message: string, attachments: ReadonlyArray<UploadedAttachment>): ToolCall<typeof Sent.Type> {
  const described = attachments.map(
    /**
     * Copies one attachment into the shape T3 takes.
     *
     * @param attachment - An uploaded attachment.
     * @returns Its description.
     */
    (attachment) => ({ type: attachment.type, id: attachment.id, name: attachment.name, mimeType: attachment.mimeType, sizeBytes: attachment.sizeBytes }),
  )
  const args = message === '' ? { threadId, attachments: described } : { threadId, message, attachments: described }
  return { ...decoded('t3_thread_send_attachments', args, Sent), once: true }
}
