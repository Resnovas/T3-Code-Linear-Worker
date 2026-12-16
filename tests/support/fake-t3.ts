/**
 * @file tests/support/fake-t3.ts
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

import { ConfigProvider, Effect, type Scope } from 'effect'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type FakeThreads, type FakeThreadsOptions, makeFakeThreads } from './fake-threads.js'
import { capabilities as defaultCapabilities, projectPages } from './fixtures.js'

// An in-process stand-in for T3 Code: the four OAuth endpoints and the MCP
// endpoint, answering with the shapes the real server sent in the recorded
// sign-in, plus a T3 home folder with a runtime file and a fake `t3` command.
// Everything is synthetic. The project list comes from the fixtures, but each
// project's folder is moved under the fake's own temporary folder and made
// there, so code that looks at a project's folder finds a real one.

export const PAIRING_CODE = 'synthetic-pairing-code'

/**
 * The file name the product looks for in each folder: `t3` on Linux and
 * macOS, and on Windows a `t3.cmd` launcher, the first name it can start
 * there without an extension-less shebang script.
 */
export const T3_LAUNCHER = process.platform === 'win32' ? 't3.cmd' : 't3'

/**
 * Writes a command that runs a Node script and returns its path. On Linux and
 * macOS it is an executable `<name>` with a shebang line. Windows cannot start
 * such a file, so there the script is `<name>.js` beside a `<name>.cmd`
 * launcher that runs it with this Node, the way npm's shims do; the launcher's
 * exit code is the script's.
 */
export const writeNodeCommand = (folder: string, name: string, source: string): string => {
  if (process.platform !== 'win32') {
    const path = join(folder, name)
    writeFileSync(path, '#!/usr/bin/env node\n' + source)
    chmodSync(path, 0o755)
    return path
  }
  writeFileSync(join(folder, name + '.js'), source)
  const path = join(folder, name + '.cmd')
  writeFileSync(path, '@"' + process.execPath + '" "%~dp0' + name + '.js" %*\r\n')
  return path
}

/** A promise the test settles by hand, for `tokenGate`. */
export interface Gate {
  readonly promise: Promise<void>
  readonly open: () => void
}

/** Makes a closed gate. */
export const makeGate = (): Gate => {
  let open: () => void = () => undefined
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

/** One request the fake received. */
export interface RecordedRequest {
  readonly method: string
  readonly path: string
  readonly headers: IncomingHttpHeaders
  readonly body: string
  /** When the request arrived, in milliseconds since the epoch. */
  readonly at: number
}

type OAuthStep = 'register' | 'decision' | 'token' | 'revoke'

export interface FakeT3Options {
  /** Answer this status on the named OAuth step instead of succeeding. */
  readonly refuse?: { readonly step: 'register' | 'decision' | 'token'; readonly status: number }
  /** The capabilities answer; defaults to the synthetic fixture. */
  readonly capabilities?: unknown
  /** Delay every MCP answer by this many milliseconds. */
  readonly mcpDelayMs?: number
  /** Answer MCP calls as server-sent events rather than plain JSON. */
  readonly eventStream?: boolean
  /** Make the fake `t3` command fail with this exit code. */
  readonly t3ExitCode?: number
  /** Do not create the fake `t3` command at all. */
  readonly withoutBinary?: boolean
  /** Make the fake `t3` command print this instead of the pairing JSON. */
  readonly t3Output?: string
  /** Never answer these OAuth steps. */
  readonly hang?: ReadonlyArray<OAuthStep>
  /** Answer this OAuth step with 200 and a body of the wrong shape. */
  readonly malformed?: 'register' | 'decision' | 'token'
  /** Answer the decision step with a redirect address that has no code. */
  readonly decisionWithoutCode?: boolean
  /** Cut the connection half way through every MCP answer body. */
  readonly brokenMcpBody?: boolean
  /** Issue the token at once but answer the token step only once this promise settles. */
  readonly tokenGate?: Promise<void>
  /**
   * Make these project folders without a `.git` folder, so they are not Git
   * checkouts. Each is given relative to `projects`, with forward slashes,
   * such as `elsewhere/project-two`.
   */
  readonly notCheckouts?: ReadonlyArray<string>
  /** The projects, threads and run scripts behind the project and thread tools. */
  readonly threads?: FakeThreadsOptions
  /** Carry out a tool call, then break the connection instead of answering, when this says so. */
  readonly dropAnswer?: (name: string, args: Record<string, unknown>) => boolean
  /** Break the connection of the first this many attachment uploads, storing nothing, and restart on another port. */
  readonly restartOnUpload?: number
}

/** How the fake starts again. */
export interface RestartOptions {
  /** Leave another program on the old port, which records what it is sent and answers nothing. */
  readonly squatOldPort?: boolean
}

export interface FakeT3 {
  /** Where the fake answers now; a restart moves it to another port. */
  origin: string
  /** The T3 home folder (T3CODE_HOME). */
  readonly t3Home: string
  /** A home folder for the user (HOME and USERPROFILE), empty unless a test writes to it. */
  readonly home: string
  /**
   * The folder that holds the T3 projects' folders, laid out as in the
   * fixtures: `src/project-one`, `elsewhere/project-two` and
   * `src/project-three`, each a Git checkout with a `.git` folder unless
   * `notCheckouts` names it.
   */
  readonly projects: string
  /** A folder under `projects`, given with forward slashes, as a full path on this platform. */
  readonly projectFolder: (relative: string) => string
  /** The fake `t3` command in `<T3 home>/bin`, as the product should find it on this platform. */
  readonly binary: string
  readonly requests: Array<RecordedRequest>
  /** Tokens issued and not yet revoked. */
  readonly liveTokens: Set<string>
  /** Every token ever issued. */
  readonly issuedTokens: Array<string>
  /** Point the environment at this fake. */
  readonly config: ConfigProvider.ConfigProvider
  /** The projects, threads and tool calls behind the project and thread tools. */
  readonly t3: FakeThreads
  /**
   * Stops the server and starts it again on another port, rewriting the
   * runtime file. Tokens and threads survive, as T3 keeps them on disc; MCP
   * conversations do not, as T3 keeps them in memory.
   */
  readonly restart: (options?: RestartOptions) => Promise<void>
  /** Forgets every MCP conversation without breaking a connection, as T3 restarting on the same port does. */
  readonly forgetConversations: () => void
  /** What the program on the old port was sent after a restart that left one there. */
  readonly squatted: Array<RecordedRequest>
  /** Stops the server for good and removes the runtime file, as a clean T3 shutdown does. */
  readonly stop: () => Promise<void>
}

const t3Script = (exitCode: number, output: string | undefined) => `const args = process.argv.slice(2).join(' ')
if (${exitCode} !== 0) { process.stderr.write('synthetic failure\\n'); process.exit(${exitCode}) }
if (!args.startsWith('auth pairing create --json --ttl 5m')) { process.stderr.write('unexpected arguments: ' + args + '\\n'); process.exit(2) }
const output = ${JSON.stringify(output ?? null)}
process.stdout.write((output ?? JSON.stringify({ id: 'pairing-1', credential: '${PAIRING_CODE}', scopes: ['full-access'], expiresAt: '2030-01-01T00:00:00.000Z' })) + '\\n')
`

const readBody = (request: IncomingMessage): Promise<Buffer> =>
  new Promise((resolve) => {
    const chunks: Array<Buffer> = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => resolve(Buffer.concat(chunks)))
  })

/** Starts a server on a loopback port, a free one unless given, and gives its port. */
const listen = (server: Server, port = 0): Promise<number> =>
  new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

/** Stops a server, dropping open connections. */
const shut = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })

/** Where the fixtures' made-up project folders start. */
const SYNTHETIC_ROOT = '/synthetic/'

/**
 * Makes the fixtures' project folders under `projects` and gives the project
 * list pages with each `workspaceRoot` pointing there. Every folder is a Git
 * checkout unless `notCheckouts` names it.
 */
const makeProjectFolders = (projectFolder: (relative: string) => string, notCheckouts: ReadonlyArray<string>) =>
  projectPages.map((page) => ({
    ...page,
    projects: page.projects.map((project) => {
      const relative = project.workspaceRoot.slice(SYNTHETIC_ROOT.length)
      const folder = projectFolder(relative)
      mkdirSync(folder, { recursive: true })
      if (!notCheckouts.includes(relative)) mkdirSync(join(folder, '.git'))
      return { ...project, workspaceRoot: folder }
    }),
  }))

/**
 * Points the environment at a T3 home and a user home. Both home variables are
 * set, as on a Windows machine with a Unix-style shell, so the product finds
 * the same folder whichever one its platform prefers.
 */
const homesConfig = (t3Home: string, home: string): ConfigProvider.ConfigProvider =>
  ConfigProvider.fromMap(new Map([['T3CODE_HOME', t3Home], ['HOME', home], ['USERPROFILE', home]]))

/** Starts the fake and removes it, with its folders, when the scope closes. */
export const makeFakeT3 = (options: FakeT3Options = {}): Effect.Effect<FakeT3, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const root = mkdtempSync(join(tmpdir(), 'fake-t3-'))
      const t3Home = join(root, 't3-home')
      const home = join(root, 'user-home')
      mkdirSync(join(t3Home, 'userdata'), { recursive: true })
      mkdirSync(join(t3Home, 'bin'), { recursive: true })
      mkdirSync(home, { recursive: true })
      const projects = join(root, 'projects')
      const projectFolder = (relative: string) => resolve(projects, ...relative.split('/'))
      const pages = makeProjectFolders(projectFolder, options.notCheckouts ?? [])
      const binary = options.withoutBinary === true
        ? join(t3Home, 'bin', T3_LAUNCHER)
        : writeNodeCommand(join(t3Home, 'bin'), 't3', t3Script(options.t3ExitCode ?? 0, options.t3Output))

      const requests: Array<RecordedRequest> = []
      const liveTokens = new Set<string>()
      const issuedTokens: Array<string> = []
      const challenges = new Map<string, string>()
      let mcpSession = 0
      /** The MCP conversations this run of the server knows. */
      const mcpSessions = new Set<string>()
      const squatted: Array<RecordedRequest> = []
      let uploadRestarts = options.restartOnUpload ?? 0
      let restartLater: () => void = () => undefined
      const t3 = makeFakeThreads(options.threads ?? {})

      const listener: RequestListener = async (request: IncomingMessage, response: ServerResponse) => {
        const raw = await readBody(request)
        const body = raw.toString('utf8')
        const path = request.url ?? '/'
        requests.push({ method: request.method ?? 'GET', path, headers: request.headers, body, at: Date.now() })
        const json = (status: number, value: unknown, headers: Record<string, string> = {}) => {
          response.writeHead(status, { 'content-type': 'application/json', ...headers })
          response.end(JSON.stringify(value))
        }
        const refused = (step: string) => options.refuse?.step === step ? options.refuse.status : undefined
        const step = path.startsWith('/oauth/mcp/') ? path.slice('/oauth/mcp/'.length) : undefined
        // A hung step never answers; the connection is dropped when the fake closes.
        if (step !== undefined && options.hang?.includes(step as OAuthStep) === true) return
        if (step !== undefined && options.malformed === step) return json(200, { unexpected: true })

        if (path.startsWith('/api/attachments/upload/') && request.method === 'POST') {
          if (uploadRestarts > 0) {
            uploadRestarts -= 1
            request.socket.destroy()
            return restartLater()
          }
          response.writeHead(t3.receiveUpload(path.slice('/api/attachments/upload/'.length), raw))
          return response.end()
        }
        if (path === '/oauth/mcp/register') {
          const status = refused('register')
          if (status !== undefined) return json(status, { error: 'refused' })
          return json(201, { client_id: 'client-1', client_name: JSON.parse(body).client_name })
        }
        if (path === '/oauth/mcp/decision') {
          const status = refused('decision')
          if (status !== undefined) return json(status, { error: 'refused' })
          const parsed = JSON.parse(body)
          if (parsed.decision?.code !== PAIRING_CODE || parsed.authorization?.code_challenge_method !== 'S256') return json(400, { error: 'bad decision' })
          challenges.set('auth-code-1', parsed.authorization.code_challenge)
          if (options.decisionWithoutCode === true) return json(200, { redirectTo: `${parsed.authorization.redirect_uri}?error=access_denied` })
          return json(200, { redirectTo: `${parsed.authorization.redirect_uri}?code=auth-code-1&state=${parsed.authorization.state}` })
        }
        if (path === '/oauth/mcp/token') {
          const status = refused('token')
          if (status !== undefined) return json(status, { error: 'refused' })
          const form = new URLSearchParams(body)
          const challenge = challenges.get(form.get('code') ?? '')
          const derived = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')
          if (challenge === undefined || challenge !== derived) return json(400, { error: 'invalid_grant' })
          const token = `synthetic-token-${issuedTokens.length + 1}`
          issuedTokens.push(token)
          liveTokens.add(token)
          if (options.tokenGate !== undefined) await options.tokenGate
          return json(200, { access_token: token, token_type: 'Bearer', expires_in: 2592000, scope: 'full-access' })
        }
        if (path === '/oauth/mcp/revoke') {
          liveTokens.delete(new URLSearchParams(body).get('token') ?? '')
          response.writeHead(200)
          return response.end()
        }
        if (path === '/mcp') {
          const token = (request.headers.authorization ?? '').replace(/^Bearer /, '')
          if (!liveTokens.has(token)) return json(401, { error: 'invalid_token' })
          const conversation = request.headers['mcp-session-id']
          if (typeof conversation === 'string' && !mcpSessions.has(conversation)) {
            return json(404, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unknown or expired MCP-Session-Id; send initialize without an MCP-Session-Id header to start a new session' } })
          }
          if (options.mcpDelayMs !== undefined) await new Promise((resolve) => setTimeout(resolve, options.mcpDelayMs))
          const message = JSON.parse(body)
          if (message.id === undefined) {
            response.writeHead(202)
            return response.end()
          }
          let result: unknown = {}
          const threadAnswer = message.method === 'tools/call' ? t3.handle(message.params.name, message.params.arguments ?? {}) : undefined
          if (threadAnswer !== undefined) {
            result = await threadAnswer
            if (options.dropAnswer?.(message.params.name, message.params.arguments ?? {}) === true) return request.socket.destroy()
            // Bad parameters come back as a JSON-RPC error, as T3's MCP server sends them.
            const refusal = (result as { rpcError?: unknown } | null)?.rpcError
            if (refusal !== undefined) return json(200, { jsonrpc: '2.0', id: message.id, error: refusal })
          } else if (message.method === 'initialize') {
            mcpSession += 1
            mcpSessions.add(`mcp-session-${mcpSession}`)
            response.setHeader('mcp-session-id', `mcp-session-${mcpSession}`)
            result = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-t3', version: '0' } }
          } else if (message.method === 'tools/call' && message.params.name === 'orchestrator_capabilities') {
            result = { content: [], structuredContent: options.capabilities ?? defaultCapabilities }
          } else if (message.method === 'tools/call' && message.params.name === 't3_project_list') {
            const page = message.params.arguments.cursor === 'page-2' ? pages[1] : pages[0]
            result = { content: [{ type: 'text', text: JSON.stringify(page) }] }
          } else if (message.method === 'tools/call' && message.params.name === 'synthetic_failing_tool') {
            result = { content: [{ type: 'text', text: 'synthetic failure' }], isError: true }
          } else if (message.method === 'tools/call' && message.params.name === 'synthetic_empty_tool') {
            result = { content: [] }
          } else if (message.method === 'tools/call' && message.params.name === 'synthetic_odd_tool') {
            result = 'not an object'
          } else {
            return json(200, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'no such method' } })
          }
          const answer = { jsonrpc: '2.0', id: message.id, result }
          if (options.brokenMcpBody === true) {
            const text = JSON.stringify(answer)
            response.writeHead(200, { 'content-type': 'application/json', 'content-length': String(text.length * 2) })
            response.write(text)
            return setTimeout(() => response.destroy(), 20)
          }
          if (options.eventStream === true) {
            response.writeHead(200, { 'content-type': 'text/event-stream' })
            return response.end(`event: message\ndata: ${JSON.stringify(answer)}\n\n`)
          }
          return json(200, answer)
        }
        json(404, { error: 'not found' })
      }
      const runtimeFile = join(t3Home, 'userdata', 'server-runtime.json')
      const start = () => {
        const server = createServer(listener)
        return listen(server).then((port) => {
          const origin = `http://127.0.0.1:${port}`
          writeFileSync(runtimeFile, JSON.stringify({ version: 1, pid: process.pid, port, host: '127.0.0.1', origin, startedAt: new Date().toISOString() }))
          return { server, origin }
        })
      }
      let running: Server | undefined
      let squatter: Server | undefined
      const first = await start()
      running = first.server
      const fake = {
        origin: first.origin,
        t3Home,
        home,
        projects,
        projectFolder,
        binary,
        requests,
        liveTokens,
        issuedTokens,
        config: homesConfig(t3Home, home),
        t3,
        root,
        squatted,
        forgetConversations: () => mcpSessions.clear(),
        restart: (restart: RestartOptions = {}) => {
          const oldPort = Number(new URL(fake.origin).port)
          const squat = (): Promise<unknown> => {
            if (restart.squatOldPort !== true) return Promise.resolve()
            squatter = createServer((request, response) => {
              void readBody(request).then((raw) => {
                squatted.push({ method: request.method ?? 'GET', path: request.url ?? '/', headers: request.headers, body: raw.toString('utf8'), at: Date.now() })
                response.destroy()
              })
            })
            return listen(squatter, oldPort)
          }
          return (running === undefined ? Promise.resolve() : shut(running))
            .then(() => {
              mcpSessions.clear()
              return squat()
            })
            .then(start)
            .then((next) => {
              running = next.server
              fake.origin = next.origin
            })
        },
        stop: () => {
          rmSync(runtimeFile, { force: true })
          const servers = [running, squatter].filter((server): server is Server => server !== undefined)
          running = undefined
          squatter = undefined
          return Promise.all(servers.map(shut)).then(() => undefined)
        },
      }
      restartLater = () => void fake.restart()
      return fake
    }),
    (fake) => Effect.promise(() => fake.stop()).pipe(Effect.andThen(Effect.sync(() => rmSync(fake.root, { recursive: true, force: true })))),
  )

/** Makes an empty T3 home and user home with no running server. */
export const makeEmptyHomes = (): Effect.Effect<{ readonly t3Home: string; readonly home: string; readonly config: ConfigProvider.ConfigProvider }, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const root = mkdtempSync(join(tmpdir(), 'no-t3-'))
      const t3Home = join(root, 't3-home')
      const home = join(root, 'user-home')
      mkdirSync(join(t3Home, 'userdata'), { recursive: true })
      mkdirSync(home, { recursive: true })
      return { root, t3Home, home, config: homesConfig(t3Home, home) }
    }),
    ({ root }) => Effect.sync(() => rmSync(root, { recursive: true, force: true })),
  )
