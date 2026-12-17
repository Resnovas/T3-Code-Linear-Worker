/**
 * @file tests/support/fake-threads.ts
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

// The T3 project, thread, question and attachment tools for the fake T3
// server, answering with the shapes T3 sends. Every id, path and text is
// synthetic. A run follows a script: each `t3_thread_wait` on the thread's
// current run applies the next step to the thread's items and answers with
// the step's run status; a wait on an earlier run answers with how that run
// ended, as T3 does. A step may ask questions or an approval; the run then
// waits until they are answered, over MCP or, through the test, in T3
// itself. An answer to a message question starts a new run, queued behind
// the current run when one is going, and so does a message the test sends
// from T3 itself, as a user typing in T3 Code would. A queued run has no
// user message until it starts, as in T3.

/** A question request a step asks, as `t3_pending_request` reads it. */
export interface FakeQuestionRequest {
  readonly requestId: string
  readonly questions: ReadonlyArray<Record<string, unknown>>
  /** `live`: the run waits for the answer. `message`: the run ends, and the answer starts a new run. Live when absent. */
  readonly capability?: 'live' | 'message'
}

/** One item a step adds or rewrites, matched by its id. */
export interface ScriptItem {
  readonly itemId: string
  readonly type: string
  readonly status: string
  readonly text?: string | null
  readonly title?: string | null
  /** The run the item belongs to; the run being followed when absent. */
  readonly runId?: string
  /** Who wrote a user message, such as a person who steered the run from T3 Code. */
  readonly createdBy?: string
  /** Where a user message was written, such as `web`. */
  readonly creationSource?: string
}

/** One step of a run. */
export interface ScriptStep {
  readonly items?: ReadonlyArray<ScriptItem>
  /** The run status after the step. */
  readonly status: string
  /** Continue the run under this new id, as T3 does after a restart. */
  readonly restartAs?: string
  /** The thread status reads report from this step on, as when another run waits; the run status when absent. */
  readonly threadStatus?: string
  /** Question requests the step asks. */
  readonly questions?: ReadonlyArray<FakeQuestionRequest>
  /** Ask for an approval, which only the test can give, with `approve`. */
  readonly approval?: boolean
  /** Hold the run before this step, still going, while any question of the thread is unanswered. */
  readonly awaitAnswers?: boolean
}

/** A run's script; once the steps run out, the last status stays. */
export interface RunScript {
  readonly steps: ReadonlyArray<ScriptStep>
}

/** An item of a thread, as T3 projects it. */
export interface FakeItem {
  position: number
  itemId: string
  runId: string | null
  type: string
  status: string
  title: string | null
  text: string | null
  /** Set for user and assistant messages only. */
  messageId: string | null
  /** Who wrote the message; null without a message. */
  createdBy: string | null
  /** Where the message was written; null when T3 does not say. */
  creationSource: string | null
}

/** Where a user message came from. */
interface Origin {
  readonly messageId: (runId: string) => string
  readonly createdBy: string
  readonly creationSource: string
}

/** A message from T3 itself that starts a run, as `startForeignRun` takes it. */
export interface ForeignMessage {
  readonly text: string
  /** `user` when absent. */
  readonly createdBy?: string
  /** `web` when absent. */
  readonly creationSource?: string
  /** The run's script; a run that completes with "Done." when absent. */
  readonly script?: RunScript
}

/** A thread the fake knows. */
export interface FakeThread {
  readonly threadId: string
  readonly projectId: string
  title: string
  readonly worktreePath: string | null
  modelSelection: unknown
  readonly runtimeMode: string
  readonly items: Array<FakeItem>
  latestRunId: string | null
  runStatus: string
  /** When the thread was made, as an ISO time. */
  readonly createdAt: string
  /** The thread status reads report instead of the run status. */
  threadStatus?: string
  /** Whether the thread is archived. */
  archived?: boolean
  /** Whether the thread was settled. */
  settled?: boolean
  /** The thread's address, as T3 gives it. */
  link?: string
}

/** A question request of a thread and where it stands. */
export interface FakePending extends FakeQuestionRequest {
  status: 'pending' | 'resolved'
  answers?: unknown
}

/** An attachment prepared for upload. */
export interface FakeAttachment {
  readonly attachmentId: string
  readonly upload: { readonly type?: string; readonly name: string; readonly mimeType: string; readonly sizeBytes: number }
  readonly token: string
  bytes?: Buffer
}

/** A project the fake knows. */
export interface FakeProject {
  readonly id: string
  readonly title: string
  readonly workspaceRoot: string
  readonly archivedAt?: string | null
}

export interface FakeThreadsOptions {
  /** The projects listed; the default fixture pages are used when absent. */
  readonly projects?: ReadonlyArray<FakeProject>
  /** Threads that exist before the test. */
  readonly threads?: ReadonlyArray<Omit<FakeThread, 'items' | 'latestRunId' | 'runStatus' | 'createdAt'> & { readonly itemCount?: number; readonly latestRunId?: string | null; readonly createdAt?: string }>
  /** The script of each sent message, in order; a run that completes with "Done." when absent. */
  readonly runs?: ReadonlyArray<RunScript>
  /** Cut item text after this many characters in an activity read. */
  readonly textCap?: number
  /** Put at most this many items on one activity page. */
  readonly pageSize?: number
  /** How long a wait on a run that is not over takes, in milliseconds. */
  readonly waitMs?: number
  /** Refuse these tools with this T3 error code. */
  readonly refuseTools?: Readonly<Record<string, string>>
  /** On project create, register the project and still answer "already registered". */
  readonly createRegistersAndRefuses?: boolean
  /** Answer these tools only after this many milliseconds. */
  readonly delays?: Readonly<Record<string, number>>
  /** Answer the first this many uploads 404, as T3 does for an expired address. */
  readonly expireUploads?: number
  /** The address T3 gives each thread it launches; none when absent. */
  readonly linkFor?: (threadId: string) => string
  /** Queue a message sent while a run is going behind that run, as T3 does; when absent, the message starts its run at once, and a script's `queued` status stands in. */
  readonly queueSends?: boolean
  /**
   * Looks at each tool call before the fake answers it: a T3 error code to
   * refuse it with, a promise to wait on first, or undefined to answer it as
   * usual. Lets a test refuse or hold one particular call.
   */
  readonly intercept?: (name: string, args: Record<string, unknown>) => string | Promise<void> | undefined
}

/** A tool call the fake received. */
export interface ToolCallRecord {
  readonly name: string
  readonly args: Record<string, unknown>
}

/** The fake's thread state and its tool handler. */
export interface FakeThreads {
  readonly projects: Array<FakeProject>
  readonly threads: Map<string, FakeThread>
  readonly calls: Array<ToolCallRecord>
  /** The question requests of each thread. */
  readonly pending: Map<string, Array<FakePending>>
  /** The attachments prepared, by id. */
  readonly attachments: Map<string, FakeAttachment>
  /** Answers one tool call, or undefined when the tool is not a project or thread tool. */
  readonly handle: (name: string, args: Record<string, unknown>) => Promise<unknown> | undefined
  /** Stores the bytes posted to an upload address and gives the HTTP status T3 answers. */
  readonly receiveUpload: (token: string, bytes: Buffer) => number
  /** Answers a question request in T3 itself, as a user at T3 would. */
  readonly answerInT3: (threadId: string, requestId: string) => void
  /** Gives the approval the thread waits for, in T3 itself. */
  readonly approve: (threadId: string) => void
  /** Sends a message in T3 itself, as a user typing in T3 Code would, and gives the id of the run it starts, now or once the current run ends. */
  readonly startForeignRun: (threadId: string, message: ForeignMessage) => string
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'])

/** A tool failure in T3's format: the tagged error JSON as text. */
const toolError = (code: string, message: string) => ({
  isError: true,
  content: [{ type: 'text', text: JSON.stringify({ _tag: 'OrchestratorMcpFailure', code, message }) }],
})

/** Bad parameters, which T3 answers with a JSON-RPC error rather than a tool failure; the fake T3 server sends it as one. */
export interface RpcRefusal {
  readonly rpcError: { readonly code: number; readonly message: string }
}

/**
 * Refuses arguments the tool's schema does not name, as T3 does.
 *
 * @param name - The tool.
 * @param args - Its arguments.
 * @param allowed - The parameters the tool's schema declares.
 * @returns The refusal, or undefined when every argument is declared.
 */
const unknownArguments = (name: string, args: Record<string, unknown>, allowed: ReadonlyArray<string>): RpcRefusal | undefined => {
  const unknown = Object.keys(args).filter((key) => !allowed.includes(key))
  return unknown.length === 0 ? undefined : { rpcError: { code: -32602, message: "Invalid parameters for tool '" + name + "': Unknown arguments " + unknown.join(', ') } }
}

/** A tool success with its structured answer. */
const toolResult = (value: unknown) => ({ structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] })

const DEFAULT_RUN: RunScript = { steps: [{ items: [{ itemId: 'item-done', type: 'assistant_message', status: 'completed', text: 'Done.' }], status: 'completed' }] }

/** A message sent over MCP, as `t3_thread_send` records it. */
const SENT: Origin = { messageId: (runId) => 'msg-' + runId, createdBy: 'agent', creationSource: 'mcp' }

/** The message T3 makes of an answer to a message question. */
const answerOrigin = (requestId: string): Origin => ({ messageId: () => 'async-answer:' + requestId, createdBy: 'user', creationSource: 'server' })

/** A run waiting for the thread's current run to end. */
interface Queued {
  readonly text: string
  readonly origin: Origin
  /** The run's id and script, when known before it starts; the next sent message's when absent. */
  readonly fixed?: { readonly runId: string; readonly script: RunScript }
}

/** Makes the thread state and handler. */
export const makeFakeThreads = (options: FakeThreadsOptions): FakeThreads => {
  const projects: Array<FakeProject> = [...(options.projects ?? [])]
  const threads = new Map<string, FakeThread>()
  const calls: Array<ToolCallRecord> = []
  const progress = new Map<string, { script: RunScript; step: number; runId: string }>()
  /** How each run that is no longer a thread's current run ended. */
  const finished = new Map<string, string>()
  /** The new id of each run that went on under another id. */
  const renamed = new Map<string, string>()
  /** The messages of each thread waiting for its current run to end. */
  const queued = new Map<string, Array<Queued>>()
  const pending = new Map<string, Array<FakePending>>()
  const approvals = new Map<string, number>()
  const attachments = new Map<string, FakeAttachment>()
  let launched = 0
  let sends = 0
  let steers = 0
  let foreignRuns = 0
  let uploads = 0
  for (const thread of options.threads ?? []) {
    const items: FakeThread['items'] = []
    for (let index = 0; index < (thread.itemCount ?? 0); index += 1) {
      items.push({ position: index, itemId: thread.threadId + '-old-' + String(index), runId: 'run-old', type: 'assistant_message', status: 'completed', title: null, text: 'Earlier.', messageId: 'msg-old-' + String(index), createdBy: null, creationSource: 'provider' })
    }
    threads.set(thread.threadId, { ...thread, items, latestRunId: thread.latestRunId ?? null, runStatus: 'idle', createdAt: thread.createdAt ?? '2020-01-01T00:00:00.000Z' })
  }

  const openQuestions = (threadId: string) => (pending.get(threadId) ?? []).filter((request) => request.status === 'pending')

  const threadView = (thread: FakeThread) => ({
    threadId: thread.threadId,
    projectId: thread.projectId,
    title: thread.title,
    status: thread.threadStatus ?? thread.runStatus,
    activeRunId: TERMINAL.has(thread.runStatus) || thread.runStatus === 'idle' ? null : thread.latestRunId,
    latestRunId: thread.latestRunId,
    pendingRequestCount: openQuestions(thread.threadId).length + (approvals.get(thread.threadId) ?? 0),
    worktreePath: thread.worktreePath,
    itemCount: thread.items.length,
    archived: thread.archived === true,
    ...(thread.link === undefined ? {} : { link: thread.link }),
  })

  /** Starts a run on a thread: the next scripted one, as a sent message does, or a message's from T3 itself. */
  const startRun = (thread: FakeThread, text: string, origin: Origin, fixed?: Queued['fixed']) => {
    const script = fixed?.script ?? options.runs?.[sends] ?? DEFAULT_RUN
    if (fixed === undefined) sends += 1
    const runId = fixed?.runId ?? 'run-synthetic-' + String(sends)
    const previous = progress.get(thread.threadId)
    if (previous !== undefined) finished.set(previous.runId, thread.runStatus)
    thread.items.push({
      position: thread.items.length,
      itemId: 'user-' + runId,
      runId,
      type: 'user_message',
      status: 'completed',
      title: null,
      text,
      messageId: origin.messageId(runId),
      createdBy: origin.createdBy,
      creationSource: origin.creationSource,
    })
    thread.latestRunId = runId
    thread.runStatus = 'running'
    progress.set(thread.threadId, { script, step: 0, runId })
    return runId
  }

  /** Whether the run waits for something only an answer or approval ends. */
  const held = (threadId: string) =>
    (approvals.get(threadId) ?? 0) > 0 || openQuestions(threadId).some((request) => request.capability !== 'message')

  /** Whether the thread's current run is still going. */
  const going = (thread: FakeThread) => !TERMINAL.has(thread.runStatus) && thread.runStatus !== 'idle'

  /** Starts a run now, or once the thread's current run ends. */
  const enqueue = (thread: FakeThread, entry: Queued) => {
    if (going(thread)) queued.set(thread.threadId, [...(queued.get(thread.threadId) ?? []), entry])
    else startRun(thread, entry.text, entry.origin, entry.fixed)
  }

  /** Marks a request answered; an answer to a message question starts a new run, after the current one when one is going. */
  const resolve = (thread: FakeThread, request: FakePending, answers: unknown) => {
    request.status = 'resolved'
    request.answers = answers
    if (request.capability === 'message') enqueue(thread, { text: 'async-answer:' + request.requestId, origin: answerOrigin(request.requestId) })
    else if (!held(thread.threadId) && thread.runStatus === 'waiting') thread.runStatus = 'running'
  }

  const upsert = (thread: FakeThread, runId: string, item: ScriptItem) => {
    const existing = thread.items.find((candidate) => candidate.itemId === item.itemId)
    if (existing !== undefined) {
      existing.status = item.status
      existing.text = item.text ?? null
      existing.title = item.title ?? null
      return
    }
    const message = item.type === 'user_message' || item.type === 'assistant_message'
    thread.items.push({
      position: thread.items.length,
      itemId: item.itemId,
      runId: item.runId ?? runId,
      type: item.type,
      status: item.status,
      title: item.title ?? null,
      text: item.text ?? null,
      messageId: message ? 'msg-' + item.itemId : null,
      createdBy: message ? item.createdBy ?? (item.type === 'user_message' ? 'user' : null) : null,
      creationSource: message ? item.creationSource ?? (item.type === 'user_message' ? 'web' : 'provider') : null,
    })
  }

  /** Applies the next step of a thread's current run, and starts the next queued run once it is over. */
  const advance = (thread: FakeThread, run: { script: RunScript; step: number; runId: string }) => {
    const step = run.script.steps[run.step]
    const holding = step?.awaitAnswers === true && openQuestions(thread.threadId).length > 0
    if (!TERMINAL.has(thread.runStatus) && !held(thread.threadId) && !holding && step !== undefined) {
      run.step += 1
      if (step.restartAs !== undefined) {
        renamed.set(run.runId, step.restartAs)
        run.runId = step.restartAs
        thread.latestRunId = step.restartAs
      }
      for (const item of step.items ?? []) upsert(thread, run.runId, item)
      thread.runStatus = step.status
      if (step.threadStatus !== undefined) thread.threadStatus = step.threadStatus
      for (const request of step.questions ?? []) pending.set(thread.threadId, [...(pending.get(thread.threadId) ?? []), { ...request, status: 'pending' }])
      if (step.approval === true) approvals.set(thread.threadId, (approvals.get(thread.threadId) ?? 0) + 1)
    }
    const runId = run.runId
    const status = thread.runStatus
    const over = TERMINAL.has(status)
    const next = over ? queued.get(thread.threadId)?.shift() : undefined
    if (next !== undefined) startRun(thread, next.text, next.origin, next.fixed)
    return { runId, status, over }
  }

  const cut = (text: string | null, from: number) => {
    if (text === null) return { text: null, textTruncated: false, nextTextOffset: null }
    const rest = text.slice(from)
    const cap = options.textCap
    if (cap === undefined || rest.length <= cap) return { text: rest, textTruncated: false, nextTextOffset: null }
    return { text: rest.slice(0, cap), textTruncated: true, nextTextOffset: from + cap }
  }

  const handlers: Record<string, (args: Record<string, unknown>) => unknown | Promise<unknown>> = {
    t3_project_list: () => toolResult({ projects, nextCursor: null }),
    t3_project_create: (args) => {
      const project = { id: 'project-' + String(projects.length + 1), title: String(args['title']), workspaceRoot: String(args['workspaceRoot']) }
      projects.push(project)
      if (options.createRegistersAndRefuses === true) return toolError('invalid_request', 'The workspace is already registered to a project.')
      return toolResult({ ...project, defaultModelSelection: null, scripts: [], createdAt: '2030-01-01T00:00:00.000Z', updatedAt: '2030-01-01T00:00:00.000Z', deletedAt: null })
    },
    t3_thread_list: (args) => {
      const needle = String(args['titleContains'] ?? '').toLowerCase()
      const matching = [...threads.values()].filter((thread) => thread.projectId === args['projectId'] && thread.title.toLowerCase().includes(needle))
      const start = typeof args['cursor'] === 'number' ? args['cursor'] : 0
      const page = matching.slice(start, start + 1)
      return toolResult({
        projectId: args['projectId'],
        currentThreadId: null,
        total: matching.length,
        nextCursor: start + 1 < matching.length ? start + 1 : null,
        threads: page.map((thread) => ({ threadId: thread.threadId, projectId: thread.projectId, title: thread.title, status: thread.runStatus, latestRunId: thread.latestRunId, itemCount: thread.items.length, createdAt: thread.createdAt })),
      })
    },
    t3_thread_launch: (args) => {
      launched += 1
      const threadId = 'thr-synthetic-' + String(launched)
      const strategy = args['workspaceStrategy'] as { type: string; worktreePath?: string } | undefined
      threads.set(threadId, {
        threadId,
        projectId: String(args['projectId']),
        title: String(args['title']),
        worktreePath: strategy?.type === 'existing_worktree' ? strategy.worktreePath ?? null : null,
        modelSelection: args['modelSelection'],
        runtimeMode: String(args['runtimeMode']),
        items: [],
        latestRunId: null,
        runStatus: 'idle',
        createdAt: new Date().toISOString(),
        ...(options.linkFor === undefined ? {} : { link: options.linkFor(threadId) }),
      })
      return toolResult({ threadId, projectId: args['projectId'], modelSelection: args['modelSelection'], runId: null, status: null })
    },
    t3_thread_read: (args) => {
      const thread = threads.get(String(args['threadId']))
      if (thread === undefined) return toolError('thread_not_found', 'Thread ' + String(args['threadId']) + ' is no longer available.')
      if (typeof args['itemId'] === 'string') {
        const item = thread.items.find((candidate) => candidate.itemId === args['itemId'])
        const items = item === undefined ? [] : [{ ...item, ...cut(item.text, Number(args['textOffset'] ?? 0)) }]
        return toolResult({ thread: threadView(thread), items, nextPosition: null, hasMore: false })
      }
      if (typeof args['afterPosition'] !== 'number') {
        const newest = thread.items.slice(-Number(args['limit'] ?? 10)).map((item) => ({ ...item, ...cut(item.text, 0) }))
        return toolResult({ thread: threadView(thread), items: newest, nextPosition: newest.at(-1)?.position ?? null, hasMore: false })
      }
      const after = args['afterPosition']
      const later = thread.items.filter((item) => item.position > after)
      const page = later.slice(0, Math.min(Number(args['limit'] ?? 10), options.pageSize ?? 100)).map((item) => ({ ...item, ...cut(item.text, 0) }))
      return toolResult({ thread: threadView(thread), items: page, nextPosition: page.at(-1)?.position ?? null, hasMore: later.length > page.length })
    },
    t3_thread_send: (args) => {
      const thread = threads.get(String(args['threadId']))
      if (thread === undefined) return toolError('thread_not_found', 'Thread ' + String(args['threadId']) + ' was not found.')
      if (thread.archived === true) return toolError('thread_not_sendable', 'Thread ' + thread.threadId + ' is archived and cannot receive messages.')
      // Sent with mode `queue`: behind a run that is going, the message waits, and its run has no user message until it starts.
      if (options.queueSends === true && going(thread)) {
        const runId = 'run-synthetic-' + String(sends + 1)
        enqueue(thread, { text: String(args['message']), origin: SENT, fixed: { runId, script: options.runs?.[sends] ?? DEFAULT_RUN } })
        sends += 1
        return toolResult({ threadId: thread.threadId, messageId: 'msg-' + runId, runId, status: 'queued', delivery: 'queued' })
      }
      const runId = startRun(thread, String(args['message']), SENT)
      return toolResult({ threadId: thread.threadId, messageId: 'msg-' + runId, runId, status: 'running', delivery: 'started' })
    },
    t3_thread_send_attachments: (args) => {
      // Its schema declares these three and no send mode; T3 refuses any other argument.
      const refusal = unknownArguments('t3_thread_send_attachments', args, ['threadId', 'message', 'attachments'])
      if (refusal !== undefined) return refusal
      const thread = threads.get(String(args['threadId']))
      if (thread === undefined) return toolError('thread_not_found', 'Thread ' + String(args['threadId']) + ' was not found.')
      if (thread.archived === true) return toolError('invalid_request', 'Unarchive the target thread before sending attachments.')
      // T3 takes each attachment as an object described as it was prepared; a bare id fails its schema.
      const sent: ReadonlyArray<unknown> = Array.isArray(args['attachments']) ? args['attachments'] : []
      const described = sent.filter(
        (entry): entry is Record<string, unknown> =>
          typeof entry === 'object' && entry !== null && ['type', 'id', 'name', 'mimeType'].every((key) => typeof (entry as Record<string, unknown>)[key] === 'string') && typeof (entry as Record<string, unknown>)['sizeBytes'] === 'number',
      )
      if (described.length !== sent.length) return toolError('invalid_params', "Invalid parameters for tool 't3_thread_send_attachments'.")
      const known = described.map((entry) => attachments.get(String(entry['id'])))
      if (described.length === 0 || described.length > 8 || known.some((attachment) => attachment?.bytes === undefined)) {
        return toolError('invalid_request', 'Attachments must be pending uploads or already belong to the target thread.')
      }
      // T3 sends it in mode `auto`: into the run going now, when one is running, and answers with that run.
      const active = progress.get(thread.threadId)
      if (thread.runStatus === 'running' && active !== undefined) {
        steers += 1
        const messageId = 'msg-steer-' + String(steers)
        thread.items.push({ position: thread.items.length, itemId: 'steer-' + String(steers), runId: active.runId, type: 'user_message', status: 'completed', title: null, text: String(args['message'] ?? ''), messageId, createdBy: 'agent', creationSource: 'mcp' })
        return toolResult({ threadId: thread.threadId, messageId, runId: active.runId, status: thread.runStatus })
      }
      const runId = startRun(thread, String(args['message'] ?? ''), SENT)
      return toolResult({ threadId: thread.threadId, messageId: 'msg-' + runId, runId, status: 'running' })
    },
    t3_attachment_prepare_upload: (args) => {
      const upload = args['upload'] as FakeAttachment['upload']
      const limit = upload.type === 'file' ? 52428800 : 10485760
      if (!(upload.sizeBytes >= 1 && upload.sizeBytes <= limit)) return toolError('invalid_request', 'The upload size is out of range.')
      const attachmentId = 'att-synthetic-' + String(attachments.size + 1)
      const token = 'upload-' + String(attachments.size + 1) + '.sig'
      attachments.set(attachmentId, { attachmentId, upload, token })
      return toolResult({ attachmentId, relativeUrl: '/api/attachments/upload/' + token, expiresAt: 1893456000000 })
    },
    t3_pending_request: (args) => {
      const thread = threads.get(String(args['threadId']))
      if (thread === undefined) return toolError('thread_not_found', 'The thread was not found.')
      if (args['action'] === 'list') return toolResult({ requestIds: openQuestions(thread.threadId).map((request) => request.requestId) })
      const request = (pending.get(thread.threadId) ?? []).find((candidate) => candidate.requestId === args['requestId'])
      if (request === undefined) return toolError('invalid_request', 'The pending user-input request was not found.')
      if (args['action'] === 'read') return toolResult({ requestId: request.requestId, questions: request.questions })
      if (request.status !== 'pending') return toolError('invalid_request', 'The user-input request was already answered.')
      const answers = args['answers'] as Record<string, unknown> | undefined
      const known = new Set(request.questions.map((question) => question['id']))
      if (answers === undefined || Object.keys(answers).some((key) => !known.has(key))) return toolError('orchestration_error', 'Key each answer by a question id.')
      resolve(thread, request, answers)
      return toolResult({ sequence: 7 })
    },
    t3_thread_wait: async (args) => {
      const thread = threads.get(String(args['threadId']))
      if (thread === undefined) return toolError('thread_not_found', 'Thread ' + String(args['threadId']) + ' was not found.')
      const run = progress.get(thread.threadId)
      if (run === undefined) return toolResult({ threadId: thread.threadId, runId: null, status: 'idle', timedOut: false })
      // The run asked for, followed to the id it goes on under after a restart.
      let asked = typeof args['runId'] === 'string' ? args['runId'] : run.runId
      for (let next = renamed.get(asked); next !== undefined; next = renamed.get(asked)) asked = next
      if (asked !== run.runId && (queued.get(thread.threadId) ?? []).some((entry) => entry.fixed?.runId === asked)) {
        // A queued run waits while the current run goes on.
        advance(thread, run)
        if (asked !== progress.get(thread.threadId)?.runId) {
          await new Promise((resolve) => setTimeout(resolve, options.waitMs ?? 5))
          return toolResult({ threadId: thread.threadId, runId: asked, status: 'queued', timedOut: true })
        }
        const now = progress.get(thread.threadId) ?? run
        return toolResult({ threadId: thread.threadId, runId: now.runId, status: thread.runStatus, timedOut: false })
      }
      if (asked !== run.runId) {
        const ended = finished.get(asked)
        if (ended === undefined) return toolError('run_not_found', 'Run ' + asked + ' was not found.')
        return toolResult({ threadId: thread.threadId, runId: asked, status: ended, timedOut: false })
      }
      const { runId, status, over } = advance(thread, run)
      if (!over) await new Promise((resolve) => setTimeout(resolve, options.waitMs ?? 5))
      return toolResult({ threadId: thread.threadId, runId, status, timedOut: !over })
    },
    t3_thread_configure: (args) => {
      const thread = threads.get(String(args['threadId']))
      if (thread === undefined) return toolError('thread_not_found', 'The thread was not found.')
      if (args['modelSelection'] === undefined) {
        return toolResult({ threadId: thread.threadId, modelSelection: thread.modelSelection, runtimeMode: thread.runtimeMode, interactionMode: 'default' })
      }
      thread.modelSelection = args['modelSelection']
      return toolResult({ sequence: 42 })
    },
    t3_thread_update: (args) => {
      const thread = threads.get(String(args['threadId']))
      if (thread === undefined) return toolError('thread_not_found', 'The thread was not found.')
      thread.title = String(args['title'])
      return toolResult({ threadId: thread.threadId, action: 'rename', title: thread.title })
    },
    t3_thread_organize: (args) => {
      const thread = threads.get(String(args['threadId']))
      if (thread === undefined) return toolError('thread_not_found', 'The thread was not found.')
      if (args['action'] === 'settle') thread.settled = true
      return toolResult({ sequence: 43 })
    },
    t3_thread_interrupt: (args) => {
      const thread = threads.get(String(args['threadId']))
      if (thread === undefined) return toolError('thread_not_found', 'Thread ' + String(args['threadId']) + ' was not found.')
      thread.runStatus = 'interrupted'
      return toolResult({ threadId: thread.threadId, runId: args['runId'] ?? null, status: 'interrupt_requested' })
    },
  }

  const handlerTable = new Map(Object.entries(handlers))

  const handle = (name: string, args: Record<string, unknown>) => {
    // An own-key Map lookup checked to be a function, so a tool name such as
    // `toString` never reaches an inherited method.
    const handler = handlerTable.get(name)
    if (typeof handler !== 'function') return undefined
    if (name === 't3_project_list' && options.projects === undefined) return undefined
    calls.push({ name, args })
    const refusal = options.refuseTools?.[name]
    if (refusal !== undefined) return Promise.resolve(toolError(refusal, 'T3 refused the synthetic ' + name + ' call.'))
    const intercepted = options.intercept?.(name, args)
    if (typeof intercepted === 'string') return Promise.resolve(toolError(intercepted, 'T3 refused the synthetic ' + name + ' call.'))
    if (intercepted !== undefined) return intercepted.then(() => (typeof handler === 'function' ? handler(args) : undefined))
    const delay = options.delays?.[name]
    if (delay === undefined) return Promise.resolve(handler(args))
    // The check is repeated inside the callback, where the earlier one no longer narrows.
    return new Promise((resolve) => setTimeout(resolve, delay)).then(() => (typeof handler === 'function' ? handler(args) : undefined))
  }

  const receiveUpload = (token: string, bytes: Buffer) => {
    uploads += 1
    if (uploads <= (options.expireUploads ?? 0)) return 404
    const attachment = [...attachments.values()].find((candidate) => candidate.token === token)
    if (attachment === undefined) return 404
    if (attachment.bytes !== undefined) return 409
    if (bytes.length !== attachment.upload.sizeBytes) return 400
    attachment.bytes = bytes
    return 204
  }

  const answerInT3 = (threadId: string, requestId: string) => {
    const thread = threads.get(threadId)
    const request = (pending.get(threadId) ?? []).find((candidate) => candidate.requestId === requestId)
    if (thread !== undefined && request !== undefined && request.status === 'pending') resolve(thread, request, { answeredIn: 't3' })
  }

  const approve = (threadId: string) => {
    approvals.set(threadId, 0)
    const thread = threads.get(threadId)
    if (thread !== undefined && !held(threadId) && thread.runStatus === 'waiting') thread.runStatus = 'running'
  }

  const startForeignRun = (threadId: string, message: ForeignMessage) => {
    const thread = threads.get(threadId)
    if (thread === undefined) throw new Error('No thread ' + threadId + ' to send a message to.')
    foreignRuns += 1
    const runId = 'run-foreign-' + String(foreignRuns)
    const origin: Origin = { messageId: () => 'msg-' + runId, createdBy: message.createdBy ?? 'user', creationSource: message.creationSource ?? 'web' }
    enqueue(thread, { text: message.text, origin, fixed: { runId, script: message.script ?? DEFAULT_RUN } })
    return runId
  }

  return { projects, threads, calls, pending, attachments, handle, receiveUpload, answerInT3, approve, startForeignRun }
}
