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

// The T3 project and thread tools for the fake T3 server, answering with the
// shapes T3 0.1.15 sends. Every id, path and text is synthetic. A run follows
// a script: each `t3_thread_wait` applies the next step to the thread's items
// and answers with the step's run status.

/** One item a step adds or rewrites, matched by its id. */
export interface ScriptItem {
  readonly itemId: string
  readonly type: string
  readonly status: string
  readonly text?: string | null
  readonly title?: string | null
  /** The run the item belongs to; the run being followed when absent. */
  readonly runId?: string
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
}

/** A run's script; once the steps run out, the last status stays. */
export interface RunScript {
  readonly steps: ReadonlyArray<ScriptStep>
}

/** A thread the fake knows. */
export interface FakeThread {
  readonly threadId: string
  readonly projectId: string
  title: string
  readonly worktreePath: string | null
  modelSelection: unknown
  readonly runtimeMode: string
  readonly items: Array<{ position: number; itemId: string; runId: string | null; type: string; status: string; title: string | null; text: string | null }>
  latestRunId: string | null
  runStatus: string
  /** When the thread was made, as an ISO time. */
  readonly createdAt: string
  /** The thread status reads report instead of the run status. */
  threadStatus?: string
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
  /** Answers one tool call, or undefined when the tool is not a project or thread tool. */
  readonly handle: (name: string, args: Record<string, unknown>) => Promise<unknown> | undefined
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'])

/** A tool failure in T3's format: the tagged error JSON as text. */
const toolError = (code: string, message: string) => ({
  isError: true,
  content: [{ type: 'text', text: JSON.stringify({ _tag: 'OrchestratorMcpFailure', code, message }) }],
})

/** A tool success with its structured answer. */
const toolResult = (value: unknown) => ({ structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] })

const DEFAULT_RUN: RunScript = { steps: [{ items: [{ itemId: 'item-done', type: 'assistant_message', status: 'completed', text: 'Done.' }], status: 'completed' }] }

/** Makes the thread state and handler. */
export const makeFakeThreads = (options: FakeThreadsOptions): FakeThreads => {
  const projects: Array<FakeProject> = [...(options.projects ?? [])]
  const threads = new Map<string, FakeThread>()
  const calls: Array<ToolCallRecord> = []
  const progress = new Map<string, { script: RunScript; step: number; runId: string }>()
  let launched = 0
  let sends = 0
  for (const thread of options.threads ?? []) {
    const items: FakeThread['items'] = []
    for (let index = 0; index < (thread.itemCount ?? 0); index += 1) {
      items.push({ position: index, itemId: thread.threadId + '-old-' + String(index), runId: 'run-old', type: 'assistant_message', status: 'completed', title: null, text: 'Earlier.' })
    }
    threads.set(thread.threadId, { ...thread, items, latestRunId: thread.latestRunId ?? null, runStatus: 'idle', createdAt: thread.createdAt ?? '2020-01-01T00:00:00.000Z' })
  }

  const threadView = (thread: FakeThread) => ({
    threadId: thread.threadId,
    projectId: thread.projectId,
    title: thread.title,
    status: thread.threadStatus ?? thread.runStatus,
    activeRunId: TERMINAL.has(thread.runStatus) || thread.runStatus === 'idle' ? null : thread.latestRunId,
    pendingRequestCount: 0,
    worktreePath: thread.worktreePath,
    itemCount: thread.items.length,
    archived: false,
  })

  const upsert = (thread: FakeThread, runId: string, item: ScriptItem) => {
    const existing = thread.items.find((candidate) => candidate.itemId === item.itemId)
    if (existing !== undefined) {
      existing.status = item.status
      existing.text = item.text ?? null
      existing.title = item.title ?? null
      return
    }
    thread.items.push({ position: thread.items.length, itemId: item.itemId, runId: item.runId ?? runId, type: item.type, status: item.status, title: item.title ?? null, text: item.text ?? null })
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
      const script = options.runs?.[sends] ?? DEFAULT_RUN
      sends += 1
      const runId = 'run-synthetic-' + String(sends)
      thread.items.push({ position: thread.items.length, itemId: 'user-' + runId, runId, type: 'user_message', status: 'completed', title: null, text: String(args['message']) })
      thread.latestRunId = runId
      thread.runStatus = 'running'
      progress.set(thread.threadId, { script, step: 0, runId })
      return toolResult({ threadId: thread.threadId, messageId: 'msg-' + runId, runId, status: 'running', delivery: 'started' })
    },
    t3_thread_wait: async (args) => {
      const thread = threads.get(String(args['threadId']))
      if (thread === undefined) return toolError('thread_not_found', 'Thread ' + String(args['threadId']) + ' was not found.')
      const run = progress.get(thread.threadId)
      if (run === undefined) return toolResult({ threadId: thread.threadId, runId: null, status: 'idle', timedOut: false })
      if (!TERMINAL.has(thread.runStatus)) {
        const step = run.script.steps[run.step]
        if (step !== undefined) {
          run.step += 1
          if (step.restartAs !== undefined) {
            run.runId = step.restartAs
            thread.latestRunId = step.restartAs
          }
          for (const item of step.items ?? []) upsert(thread, run.runId, item)
          thread.runStatus = step.status
          if (step.threadStatus !== undefined) thread.threadStatus = step.threadStatus
        }
      }
      const over = TERMINAL.has(thread.runStatus)
      if (!over) await new Promise((resolve) => setTimeout(resolve, options.waitMs ?? 5))
      return toolResult({ threadId: thread.threadId, runId: run.runId, status: thread.runStatus, timedOut: !over })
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
    const delay = options.delays?.[name]
    if (delay === undefined) return Promise.resolve(handler(args))
    // The check is repeated inside the callback, where the earlier one no longer narrows.
    return new Promise((resolve) => setTimeout(resolve, delay)).then(() => (typeof handler === 'function' ? handler(args) : undefined))
  }

  return { projects, threads, calls, handle }
}
