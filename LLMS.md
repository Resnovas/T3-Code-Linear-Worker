<!--
  Generated from ai-docs/src by tools/ai-docs/docgen.mjs. Do not edit by hand:
  edit the sources and run `node tools/ai-docs/docgen.mjs`.
-->

# @resnovas/t3-code-linear-worker for agents

Guidance for an AI agent working on or with this repository, assembled into one
file so it can be read in a single pass. Each example is a real file under
`ai-docs/src`, kept compiling by the repository type check. The people-facing
documentation covers the same ground in plain words; see the README.

---

## House standards

Use `AGENTS.md` for authority, tool routing and handoff requirements, `AI_POLICY.md` for contribution policy, and the applicable `.agents/skills/` source for engineering decisions. Do not copy those rules into feature documentation.

The funnel is code examples, corrective static checks, executable verification, minimal agent guidance, then human decisions. The adoption contract and commands are in `docs/house-funnel.md`. Preserve existing repository checks when adding shared tooling; a parser or lint pass is not semantic proof.

Read package scripts and CI before reporting verification. Pre-commit runs only `verify:static` then staged `test:affected`; full `verify`, smoke and evidence collection run in PR and main-push CI. `check` alone need not include either gate. Feature guides remain canonical Markdown; executable examples and registry entries must agree with reached public paths. Record only affected-feature evidence using synthetic data, the existing artifact audience and seven-day retention.

For an existing native hook, declare its exact package `script` and comment `marker` in local `.agents/surfaces.jsonc` `preCommit`; setup preserves matching bytes and refuses other hooks. Follow the complete example in `docs/house-funnel.md#retain-a-repository-owned-hook`. The native runner owns static/affected execution, alternate-index isolation and snapshot/failure proof; registration does not certify those semantics.

Sections numbered from 10 describe this repository's features and compiling examples. Update the corresponding people guide alongside them, and regenerate `LLMS.md` with `node tools/ai-docs/docgen.mjs`.

---

## T3 Code Linear Worker

A command-line program, `t3-linear-worker`, that Linear's local coding worker starts as a custom agent. It speaks the Agent Client Protocol (ACP) on standard input and output, and drives T3 Code through T3's MCP server on a loopback address. TypeScript, Effect 3, Node 24 or later, ESM, pnpm.

What this build does:

- `t3-linear-worker` with no arguments answers ACP. `initialize` advertises `mcpCapabilities.http` and session close and resume, and no prompt capabilities. A `session/new` is a real session only when its `mcpServers` contain `linear_workbench`. The worker's sign-in probe (empty `clientCapabilities`) is answered from T3's runtime file alone and never signs in. Model discovery signs in, returns the session id and the full `configOptions`, and revokes the token on `session/close` before answering, or when standard input ends, even mid-discovery: input is read in its own fiber, so its end stops a discovery at once, except that a token request already sent is awaited for up to 3 seconds so its token can be revoked. The discovery answer's effort option lists every effort any model has, because the worker copies that one list to every model; `session/set_config_option` answers with the selected model's own efforts. A probe answers within 15 seconds: 9 for sign-in and models, up to 3 to finish a token step already sent, 3 for revocation.
- A real session signs in, reads the models, resolves the folder (real path, then git's common folder and top level), finds or creates the T3 project for the main checkout (`Linear: <folder>`), and reuses an empty placeholder thread there or launches one with no message. The session id is the T3 thread id, base64url encoded. `session/resume` reopens that thread; a missing thread answers `-32002`. `session/prompt` sends the message and relays the run's activity as `session/update` until the run ends; `session/cancel` interrupts it. See the Sessions section.
- `t3-linear-worker doctor` checks the setup and changes nothing; `doctor --print-target` prints the worker's `t3` target entry.
- `t3-linear-worker setup` writes that entry and the missing `vcs.knownCheckouts` to the worker's settings file after one confirmation (`--yes`, `--dry-run`, `--remove`, `--name`); see the setup section. It never changes T3's settings.

Code map, all under `src/`:

| Module | Role |
| --- | --- |
| `locator.ts` | Reads `<T3 home>/userdata/server-runtime.json` (`T3CODE_HOME`, else `~/.t3`, with home found as `os.homedir()` does: `USERPROFILE` first on Windows, `HOME` elsewhere). Trusts it only when the process is alive and this user's (`EPERM` counts as gone), did not start after the file was written (Linux `/proc`), and the origin is `127.0.0.1`, `[::1]` or `localhost`. `localhost` is pinned to `127.0.0.1`. |
| `t3-binary.ts` | Finds `t3`: `T3_LINEAR_T3_BIN`, `<T3 home>/bin`, `~/.local/bin`, then `PATH`; on Windows `t3.exe`, `t3.cmd`, `t3.bat` only. A `.exe` starts directly; a `.cmd` or `.bat` runs through `cmd.exe` as one fully quoted command line, refused if a word holds `%`, a quote or a line break. Retries once with jitter. |
| `sign-in.ts` | Register, pairing code from `t3 auth pairing create`, decision with PKCE S256, form-encoded token, revoke. The session is a scoped resource whose finaliser revokes the token, held as `Redacted` in memory only. The revoke request is made interruptible, because finalisers are not, so `REVOKE_LIMIT` (3 s) really bounds it. The token request is never cut off from outside once sent, as T3 may already have issued the token: it runs in a daemon fiber bounded by its own 10 s step limit. A sign-in stopped meanwhile waits up to `GRANT_LIMIT` (3 s) for the answer and revokes the token; a later answer is revoked in the background. |
| `mcp.ts` | A minimal MCP client over HTTP: `initialize`, `tools/call`, JSON or server-sent event answers, no `Origin` header. A refused tool keeps T3's error `code`; an unreachable T3 or a 401 gets `bridge_unreachable` or `bridge_unauthorised`. |
| `threads.ts` | One `ToolCall` (name, arguments, answer schema) per T3 thread tool: project create, thread list, launch, read, send, wait, configure, update and interrupt. `T3Client.call` runs one. |
| `workspace.ts` | Real paths, path comparison by platform, git lookups without `GIT_` variables, and the launch strategy: `root` from the main checkout, `existing_worktree` from a linked worktree. |
| `catalog.ts` | Pure: T3's `orchestrator_capabilities` to the worker's model and effort pickers. |
| `t3-client.ts` | The `T3Client` service (`Context.Tag`) over the modules above; `T3Client.layer` is the live client. The agent and `doctor` depend on the tag, so tests can provide their own layer. |
| `acp/` | JSON-RPC framing, `session/new` classification, the agent (`agent.ts`), the session lifecycle and prompt loop (`session.ts`), prompt building (`prompt.ts`) and the pure activity mapping (`relay.ts`). |
| `setup-plan.ts` | Pure: parse the worker's settings, plan the target and the folders, rewrite the JSON keeping every other key in order, describe the plan. |
| `setup.ts` | The `setup` command: the doctor's T3 checks, the plan, `Prompt.confirm`, backup and atomic write. `thisProgramTarget` is the entry `doctor --print-target` prints. |
| `style.ts` | The status words, their colours and the `T3 LINEAR` banner, through Node's `util.styleText`. `outputStyle` decides from `NO_COLOR`, `FORCE_COLOR` and standard output's `isTTY` and `hasColors()`; piped output stays plain text. |
| `doctor.ts`, `cli.ts`, `bin.ts` | The `doctor` report (and `cleanupReport`, which setup reuses), the `@effect/cli` commands and the entry point. |

Rules that matter here:

- Standard output carries ACP only. Logs and failures go to standard error.
- Never print, log or store a T3 token, and never send it anywhere but the loopback origin.
- `-32000` means "T3 Code is not running or refused the sign-in", on `session/new` and `session/resume` only. `-32002` means the session's T3 thread was not found, on `session/resume` only. The worker reads `-32000` and phrases such as "not logged in" as signed out, and `-32002` and phrases such as "session not found" as a lost session, so no other answer may use them: the agent rewords any other error message that would match.
- After the `session/prompt` answer, send no `session/update` for that session: the worker treats it as a new turn that nobody started.
- Fixtures are synthetic. The fake T3 in `tests/support/fake-t3.ts` implements the four OAuth endpoints and `/mcp` in process; `tests/support/fake-threads.ts` adds the thread tools with scripted runs, and `tests/support/git.ts` makes temporary checkouts.

---

## Model list

`buildCatalog` in `src/catalog.ts` turns T3's `orchestrator_capabilities` answer into the entries of Linear's model picker. It is pure, so it is tested without T3.

- Providers with a non-empty `constraints` list are skipped.
- `T3_LINEAR_MODELS=favorites` (the default) offers each provider's favourite models, or its first model when it has none. `all` offers every model.
- An entry's value is `<providerInstanceId>/<modelId>` and its name `<displayName> - <label or id>`. T3 sends `displayName: null` for an unnamed instance; the instance id stands in. Each model option whose values are only `true` and `false` adds a variant entry: value `+<optionId>`, name `+ <Humanised option>`.
- Values are unique. Values and names are at most 256 characters, and there are at most 100 entries, favourites first. `dropped` names every entry left out and why; `doctor` prints it.
- Effort comes from the model option whose id contains `effort` or equals `thought_level`. Only values that normalise to the worker's eight names (none, minimal, low, medium, high, xhigh, max, persistent) are offered. Its ACP option has id `effort` and category `thought_level`; the model option has id `model` and category `model`. The current effort is T3's default, else the middle allowed value.
- The model discovery answer uses `discoveryConfigOptions`: its effort option is `effortUnion(catalog)`, every effort any entry has, by the worker's names, because the worker copies that one list to every model. Linear's per-model effort list is therefore approximate.
- `session/set_config_option` answers with the full `configOptions`, from `configOptions(catalog, selection)`, with the selected model's own efforts.

### Build the picker from T3's capabilities

Decode the tool answer with the `Capabilities` schema first, then build the
catalogue and the options the worker shows. The selection starts at the
first entry and changes through `applyConfigChange`, which returns the
reason as a sentence when a value is not offered.

```ts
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
```

---

## Setup

`t3-linear-worker setup` writes Linear's worker settings file, `~/.linear/local-coding-worker/config.json` (`workerSettingsPath`; home from `homeDirectory` in `src/environment.ts`: `USERPROFILE` then `HOME` on Windows, `HOME` then `USERPROFILE` elsewhere, read through Effect `Config`, so tests set them with a `ConfigProvider`, never by stubbing `os.homedir`). The planning half is pure, in `src/setup-plan.ts`; `src/setup.ts` holds the effects and the command.

- Order: the doctor's T3 checks (running on loopback, `t3` found, sign-in with revoke checked, models and projects listed); any failure stops with the doctor's sentence and writes nothing. Then T3's cleanup lines from `cleanupReport`, the target from `thisProgramTarget` (absolute `process.execPath` and real script path, as `doctor --print-target`), and the folders from `checkoutsToAdd`.
- `checkoutsToAdd` uses `missingCheckouts`, the doctor's rule, against the existing entries and the ones already added, so no folder is added twice in any form. Comparison ignores case on `win32` and `darwin`; added entries are absolute. `planSetup` adds only up to `MAX_KNOWN_CHECKOUTS` (200, the worker's limit) and lists the rest in `checkoutsLeftOut`.
- Only T3 project folders that are Git checkouts (`gitFolders`: a `.git` folder or file) are compared with or added to `vcs.knownCheckouts`, in both `setup` and `doctor`; the rest are reported as left out.
- Only `targets.<name>` and `vcs.knownCheckouts` change. The file is parsed with `parseSettings`, cloned, changed, and written with `renderSettings` (two-space indent, closing newline); other keys keep their order. `rewriteChangesMore` detects files the JSON round trip alters beyond spacing (digit-only keys, repeated keys, number or escape spellings) and the plan warns. Target lookups use own keys only (`Object.hasOwn`); names of digits alone and `__proto__` are refused. A replaced target keeps `env`, `allowUntrustedRefs` and `setup`; everything else in it is replaced, and `targetDifferences` lists each change in the plan.
- The plan is printed, then one `Prompt.confirm` (default no) unless `--yes`. `--dry-run` stops after the plan. Without a terminal (`Terminal.isTTY` and `process.stdin.isTTY`) and without `--yes`, setup exits 1 and says to use `--yes`.
- Writing (`writeSettings`): the backup `config.json.bak-<UTC time>` is written from the text the plan was made from, with the file's mode; a link is resolved with `realPath` and the temporary file (old mode, 0600 for a new file) is renamed over the real file, so the link stays. Before each rename attempt (retried briefly for Windows) the file is read again; a change fails with `SettingsChanged`, the backup and temporary file are removed, and setup starts over once, then gives up.
- An invalid file (not JSON, or `targets`, `vcs` or `vcs.knownCheckouts` of another shape) is never changed. `--remove` deletes `targets.<name>` only, needs no T3, and leaves `vcs.knownCheckouts` alone.
- After a write, the next steps name `doctor` as a check only for the name `t3`, because `doctor` reads only `targets.t3`.
- Exit codes: 0 when written, nothing to do, or a dry run; 1 when nothing was changed because of a failure, a no or a missing terminal. Tests use a temporary home and the fake T3, and answer the question through a fake `Terminal` layer.

### Plan and apply a setup change

Parse the file first and refuse to touch it when `parseSettings` returns a
left. The plan is pure, so the same settings and project folders always give
the same change; `isSetUp` says when there is nothing to write.

```ts
import { Either } from 'effect'
import { applySetup, describeSetup, isSetUp, parseSettings, planSetup, renderSettings, targetEntry } from '../../../src/setup-plan.js'

// A synthetic settings file with a key setup must keep in place.
const parsed = parseSettings('{"channel":"prod","vcs":{"knownCheckouts":["~/src"]}}')
const settings = Either.isRight(parsed) ? parsed.right : undefined

const plan = planSetup(settings, {
  name: 't3',
  entry: targetEntry('/usr/bin/node', '/opt/worker/dist/bin.js'),
  // The first folder is covered by `~/src`, so only the second is added.
  projectFolders: ['/home/example/src/app', '/home/example/other/tool'],
  home: '/home/example',
  platform: 'linux',
})

// The lines shown before the question, and the file's new text.
export const shown = isSetUp(plan) ? [] : describeSetup(plan, '/home/example/.linear/local-coding-worker/config.json', true)
export const text = renderSettings(applySetup(settings, plan))
```

---

## Sessions

`src/acp/session.ts` runs a real session; `src/acp/agent.ts` routes the ACP messages to it. A session holds its own scope (the sign-in lives there), the T3 link (`src/reconnect.ts`), the model list, the thread id, the selection, a lock so only one prompt runs at a time, and a `FiberSet` for the prompt fibers. Each step is bounded: 9 seconds for sign-in and models, 30 for opening the thread, the MCP client's 20 seconds per call.

Opening, in order (`openThread`):

1. Fail with one sentence when T3 offers no models, `T3_LINEAR_RUNTIME_MODE` is not one of T3's four modes, or the folder cannot be resolved.
2. Resolve the folder: real path, `git rev-parse --git-common-dir` and `--show-toplevel`. A common folder named `.git` makes its parent the project root; a folder outside git is its own root.
3. Find the T3 project whose `workspaceRoot` has the same real path (case ignored on Windows and macOS), preferring one that is not archived, or create `Linear: <folder>`. If the create is refused because the folder is already registered, list again.
4. Strategy `root` when the worktree is the main checkout, else `existing_worktree` with the worktree path.
5. Reuse a thread titled `PLACEHOLDER_TITLE` with no items and no run whose worktree matches, made at least a minute ago and not held by a session of this process, and mark the selection to be applied; else launch one with no message, the selection and the runtime mode. The age rule keeps a session in another process from taking a thread another just opened.

A prompt (`runPrompt`):

- `buildMessage` joins the text blocks: the worker's first text block is its instructions, sent once per session after the user's text, a `---` rule and `INSTRUCTIONS_NOTE` (or dropped with `T3_LINEAR_INSTRUCTIONS=none`); `renderMentions` turns Linear's self-closing mention tags (`<issue label=... href=... />`) into Markdown links, or labels for the title; leading `/name` skill lines are stripped from the user's text. A notice left by a resume (the session moved to a new thread) is sent to Linear first.
- `planAttachments` (`src/acp/attachments.ts`, pure) picks `image` blocks (GIF, JPEG, PNG, WebP, base64, at most 10 MiB) and `resource` blocks with a `blob` (at most 50 MiB), up to 8; every other block, and each one over a limit, becomes `[An attachment was left out: <why>.]` in the message. These are T3's limits, kept defensively: the worker sends at most 4 `image` blocks (each at most 5 MiB, 10 MiB together, dropping larger ones itself) and never a `resource` block. A prompt left with no text and no upload sends nothing and says `Nothing was sent to T3 Code.` with the notes. Each upload is `t3_attachment_prepare_upload`, then a bearer-less POST of the bytes to the session origin plus `relativeUrl` (`src/uploads.ts`; only a path of the form `/api/attachments/upload/<token>` is taken, so the bytes never leave the loopback origin); a 404 means the address expired, and a lost connection may mean T3 restarted, so it is prepared again (`UPLOAD_TRIES`, 3 in all; preparing through `linkCall` signs in again where T3 now runs). The message goes with `t3_thread_send_attachments` when anything was uploaded, else `t3_thread_send`.
- A pending `set_config_option` is applied with `t3_thread_configure` just before the send. The dirty flag is cleared before the selection is read, so a change made during the call is applied next time. If T3 refuses, the flag is set again and the message is not sent: one sentence, then `end_turn`.
- The placeholder title is renamed once to the first line of the user's text (`titleFrom`: mentions as labels, cut to 80 characters at a space).
- The cursor starts at the thread's last item, so earlier activity is not relayed; with watching on, it starts at the watcher's cursor (`Watch.cursor`), which the relay loop and the watcher share. `t3_thread_send` (mode `queue`) gives the run id; the send and recording the run id are one uninterruptible step (`sendOnce`, run with `Effect.disconnect`), so a cancel never loses the run.
- The loop reads activity after the cursor (100 items a page), relays items of this run, then waits up to a second with `t3_thread_wait`. A cut text (over 20000 characters) is read whole with `itemId` and `textOffset` only where the relay needs it (`needsWholeText`): a message not yet sent whole, a to-do list, an MCP tool step not yet opened. The raw text read so far is kept per item, so a growing message is read on from its raw length (before status markers are stripped), not from the cut. Only a streaming message or thought holds the cursor (`holdsCursor`); any other open item of the run, such as a long command or a to-do list, lets the cursor pass and is read again by its id each pass (`readAgainById`). A terminal status, or `idle`, ends the loop after one last read. Ten waits in a row with the run `waiting`, or `queued`/`preparing` while the thread is `waiting` or has pending requests, end the turn with a sentence.
- Questions: with an `ask` (only when `initialize` advertised `clientCapabilities.elicitation.form`, see `takesForms`), each pass runs `checkQuestions` (`src/acp/pending.ts`): `t3_pending_request` `list`, then `read` for each new request id. `elicitationFor` (`src/acp/questions.ts`, pure) turns its questions into one `elicitation/create` form (`oneOf` string for a single choice, plain string otherwise, required unless T3 marks the question optional), sent with the session id as an agent request (`t3-linear-ask-N`) whose answer the reader routes back. `accept` goes back with `respond` in T3's answer shape (`answersFrom`); `cancel` or `decline` leaves the question in T3 and ends the turn with "T3 Code is still waiting for an answer to its question" plus the thread's `https` link (`threadLink`). A request that leaves the list while its form is open was answered in T3: the turn stops waiting, and the late answer is dropped (a form cannot be withdrawn). An answer that starts a new run (message capability) is followed in the same turn: at once when the run has ended, else (an answer taken while the run was not `waiting`, which T3 queues behind it) once the run ends (`runAfter`). The `respond` is sent uninterruptibly but disconnected (`Effect.disconnect`), so a cancel or a closing session does not wait for it. `session/request_permission` is never sent. Approvals are not listed: the run waits, and the turn ends with the waiting sentence plus the link.
- Reconnecting: every T3 call goes through `linkCall`. `isConnectionLost` covers `UNREACHABLE` (connection never made: `ECONNREFUSED` and the like, see `connectionCode` in `src/mcp.ts`), `CONNECTION_DROPPED` (it broke after the request may have arrived), `UNAUTHORISED` (401) and `SESSION_EXPIRED` (404 for a known `MCP-Session-Id`, T3 restarted on the same port). `SESSION_EXPIRED` first re-initialises with the same token; otherwise the link re-reads the runtime file, signs in again in a fresh child of the link's `parent` scope, records the new sign-in, then closes the old scope, whose release revokes the old token at the origin the runtime file now names (`revokeWhereRunning`), never at a port another program may hold. `parent` is forked from the session scope when the link opens, before the prompts' `FiberSet`, so a closing session stops its prompts before any token is revoked; a `closed` flag set from then on stops any new sign-in. One re-sign-in at a time per process (a semaphore in the agent state). A call marked `once` (`t3_thread_send`, `t3_thread_send_attachments`; T3 keys `clientRequestId` per sign-in) is not resent after `CONNECTION_DROPPED`: `sendOnce` reads the thread and takes a new `latestRunId` as the message's run, sending again only when none appeared. `respond` is resent; T3's "already answered" counts as delivered. The limit `T3_LINEAR_RECONNECT_SECONDS` (default 60) counts from the call's first failure, not from getting the lock; past it the call fails with `STOPPED_ANSWERING` and the link records `gaveUp`, so a later failure on the same sign-in within the limit tries once and gives up. Rename, upload and model-switch failures are otherwise ignored, but `STOPPED_ANSWERING` ends the turn (`failIfStopped`). The turn says only `STOPPED_SENTENCE` and answers `end_turn`. The relay cursor and run id live in the turn, so after a re-sign-in the loop carries on where it was.
- Every open tool step is closed before the answer: `completed` for a finished run, `failed` otherwise, also on an unexpected failure (`Effect.onExit`). A failed run sends "The T3 run failed: <reason>." first. Any other failure sends one sentence and answers `end_turn`. Nothing is sent after the answer.
- Notices, errors and bridge sentences go out with `sentence`: under the message id of the finished reply when nothing came after it, since the worker posts only the text after the last message id change or tool call; else under a new id.

Resuming (`resumeThread`): `session/resume` looks the session id up in `session-aliases.json` in the state folder (`T3_LINEAR_STATE_HOME`, else `~/.t3-linear-worker`) first. A deleted thread answers `-32002` "The T3 thread for this session was not found.". An archived thread, or one whose worktree (or project root) is not where the given `cwd` belongs, is never unarchived: a replacement is opened in `cwd` exactly as `session/new` does, the alias is recorded, the OLD session id is returned (the worker keeps the id it sent), and the next prompt's first text says why the session moved. Without a `cwd`, or when the replacement cannot be opened, the answer is `-32002` with the reason (`ThreadGone`), so the worker starts a new session.

`admitPrompt` records a prompt's cancel signal before its fiber starts, so a `session/cancel` read right after the prompt is not lost; a prompt cancelled while it waited for the lock answers `cancelled` without sending. On a cancel, the prompt waits for a send in flight, calls `t3_thread_interrupt` for the run (the wait and call bounded by 2 seconds together, the rest carrying on in the session's fibers), closes open tools as `failed` and answers `cancelled`. `session/close` and the end of input close the session scope, which interrupts the prompt fiber (it still answers `cancelled`) and revokes the token. The bridge's own close does not interrupt the T3 run; the worker sends `session/cancel` first when a turn is running.

Runs started in T3 (`src/acp/foreign.ts`, pure helpers in `src/acp/watch.ts`, relay helpers shared with prompts in `src/acp/turn.ts`):

- `T3_LINEAR_WATCH_SECONDS` (`watchInterval`, default 5, `0` off, a negative or non-number value the default). `makeWatch` gives `undefined` when off; a probe session (no thread) never gets a `Watch`. `startWatching` forks one loop into the session scope after `session/new` or `session/resume` is answered, so it stops on `session/close` and end of input. Each tick sleeps the interval, skips while muted or a prompt is admitted (`quiet`), and runs `lookOnce` under the session lock; a failed look is ignored. After a shown run it waits `SETTLE_GAP` (2 s), past the worker's 1500 ms settle, so the next run is a new turn.
- Done sessions (`src/acp/done.ts`): `session/close` is the worker's idle close, not done. After `session/new` or `session/resume`, `settleDoneSessions` is forked into the session scope (off with `T3_LINEAR_SETTLE_DONE=off`). It reads the worker log for `retired checkout deleted` or `keeping assigned checkout...` lines with reason `archived` (`archivedWorktrees`; the kept line names only the slot, whose id is the worktree's), reads `worker.db` read only through `node:sqlite` for t3 sessions' `worktree_id` and `conversation.conversationId` (our base64url thread id), and settles each new one with `t3_thread_organize` (`settleThread`), using the alias when there is one. Settled ids go in `settled-sessions.json`; a failed settle is retried next sweep. Every read failure settles nothing.
- Attribution is by run id only. `Watch.known` holds this process's runs (`own`: started, restarted and sent run ids, also from answers; also in `Watch.own`), the runs there when the session was opened or resumed (`OpenedThread.runs`), and every run relayed. `findRun` takes a run left waiting (`continuing`) that is no longer blocked, else the first `user_message` after the cursor whose run is not known (`startsNewRun`); with neither it moves the cursor on. `advanceCursor` (`src/acp/relay.ts`) does not pass a `user_message` of an unknown run, so a prompt never skips a foreign run's start.
- `showRun`: one synthetic `tool_call` (`runCallId`: `t3-run-<runId>`, `-2` and on for a run shown again; title `Running in T3 Code`, kind `other`), then `relayPass` and `t3_thread_wait` (`WAIT_MS`) until the run is terminal (`runEnd`), following restarts. The quote (`quoteFor`, under `headingOf`: "Message typed in T3 Code:" for createdBy `user` and creationSource `web`/`mobile`, "Message sent to the T3 thread:" otherwise, "Answer given in T3 Code:" for `async-answer:` ids) is held (`Held`) and sent as the start of the final reply with its message id, because the worker turns text before a `tool_call` into a thought. The close (`closeRun`, uninterruptible) is: open tools closed, any sentence, the held reply, then the synthetic call `completed`/`failed`/`cancelled` (`runCallStatus`). Blocked `WAITING_POLLS` times: `continuing`, `WAITING_SENTENCE`, open tools closed `failed`, the synthetic call `completed`; `keepOpenItems` puts the open items in `Watch.reread` (item id to run id), and the next relay's `makeTurn` reads them again by id, so the next look or prompt shows their outcome. A Stop that lands while `findRun` reads leaves the run unshown: `showRun` sets `relaying` and then returns when muted. No elicitations (`ask` is undefined). A failure, T3 lost (`STOPPED_ANSWERING`) or the session closing closes it as `failed` with a sentence.
- During a prompt: `promptTurn` adopts (`makeTurn(..., adopt)`) a foreign run that starts inside the turn, quoting its message, and `carryOn` leaves a run still active in `continuing` for the watcher. A held quote is sent (`releaseQuotes`) as soon as the next `user_message` of a followed run is met, so it stays with the T3 run's reply and the prompt's own reply is posted to the Linear message. `t3_thread_send_attachments` has no mode: T3 steers into a running run and answers with its id. `sendOnce` compares that id with the `activeRunId` read before the send: a run not in `Watch.own` is joined as foreign (`joinForeign`: known, foreign, adopted; `turn.run` unset), and `interruptTurn` never interrupts a run in `Watch.foreign`. The sent `messageId` goes in `Watch.mine`, so the prompt's own message is never quoted. A prompt that arrives mid-relay (only after a settle race) waits for the session lock.
- Stop: `requestCancel` interrupts T3 only for a prompt in flight. `muteForStop` mutes and stops the relay (`relaying` deferred): open tools close `failed`, then the call closes `cancelled`, no interrupt. Muted, nothing is sent; `admitPrompt` unmutes and sets `resync`, and `resyncTo` moves the cursor to the thread's end and marks its latest and active runs known, so muted activity is not replayed. `skipMuted` tries it first; when its read fails `resync` stays set, and `promptTurn` (or the watcher's `findRun`) applies it to the thread it reads.
- Keepalive: never while the synthetic call is open (the open call holds the worker's turn, and the worker would cache the entry under that call's `canStop: false`). When `takesBackground` (`clientCapabilities.subagents` is an object), a run left in `continuing` that is still held up is reported (`reportWaiting`, `Watch.reported`) with `state_update` and one `background` entry (`backgroundOf`: `waitCallId`, `t3-wait-<runId>`, an id no tool call uses; `T3 Code run in <thread title>`, `capabilities.cancel`), at the end of the stretch and by `findRun`. `clearReport` sends `background: []` when the run is shown again, when none waits, at the start of `runPrompt`, on Stop and in a session-scope finaliser. The worker's `tool_call/cancel` REQUEST (`answerToolCancel` in `src/acp/agent.ts`) calls `stopBackground`: mute and stop the relay, answer `{}`; `-32602` for an unknown session, a probe session or bad params.

Relay mapping, in `src/acp/relay.ts` (pure, keyed by item id because T3 rewrites an item in place as it grows):

| T3 item | `session/update` |
| --- | --- |
| `assistant_message` | `agent_message_chunk` with `messageId` set to the item id, only the new end of the text; status markers (`<!-- linear:status:... -->`) removed, and a marker still arriving held back |
| `reasoning` | one `agent_thought_chunk` "Thinking" per item |
| `command_execution`, `file_change`, `dynamic_tool`, `web_search`, `file_search`, `subagent`, `approval_request`, `user_input_request` | `tool_call` once (`in_progress`), a `tool_call_update` when the title becomes known (never from a cut text), and one closing update (`completed` or `failed`). A search's title and `rawInput` (`query` or `pattern`) come from the JSON text, also when cut |
| `todo_list` | `plan`, only when the steps change |
| `error`, `system_notice` | one sentence each, added to the finished reply when there is one; error texts are kept as the reason of a failed run |
| `user_message`, `proposed_plan`, `checkpoint` and anything else | nothing |

### Relay activity items as they grow

Thread every read through the same `RelayState`: it remembers what was sent
for each item, so a message that grew sends only its new end and a tool
step opens once. Only a streaming message or thought holds the read
position; a long command lets it pass and is read again by its id. Before
answering the prompt, close whatever is still open.

```ts
import { advanceCursor, closeOpenTools, emptyRelay, readAgainById, relayItem, type SessionUpdate } from '../../../src/acp/relay.js'
import type { TimelineItem } from '../../../src/threads.js'

// Two reads of the same message, as T3 rewrites it, then a command still running.
const reads: ReadonlyArray<TimelineItem> = [
  { position: 1, itemId: 'item-1', runId: 'run-1', type: 'assistant_message', status: 'running', text: 'Looking' },
  { position: 1, itemId: 'item-1', runId: 'run-1', type: 'assistant_message', status: 'completed', text: 'Looking at it now.' },
  { position: 2, itemId: 'item-2', runId: 'run-1', type: 'command_execution', status: 'running', text: '$ npm test\n' },
]

let state = emptyRelay
const updates: Array<SessionUpdate> = []
for (const item of reads) {
  const step = relayItem(state, item)
  state = step.state
  updates.push(...step.updates)
}

// The run ended before the command reported back: close it as failed.
updates.push(...closeOpenTools(state, 'failed').updates)

// 'Looking', ' at it now.', the command opened, then closed.
export const sent: ReadonlyArray<SessionUpdate> = updates

// In the latest read, the message is finished and the command still runs. The command does not
// hold the read position, so the next read starts after it (2), and it is read again by its id
// until it finishes.
const latest = reads.slice(1)
export const nextCursor: number = advanceCursor(0, latest, new Set(['run-1']))
export const watched: ReadonlyArray<string> = latest.filter(readAgainById).map(
  /**
   * Names an item that is read again by its id.
   *
   * @param item - An open item of the run.
   * @returns Its id.
   */
  (item) => item.itemId,
)
```

---

## Release

Releases go through the house release workflow only (`docs/releasing.md`; house `docs/workflows.md#release`). Never run `nx release` without `--dry-run`, and never `npm publish`, except the one first publish that guide describes.

- `release.config.json`: no bundles; `npm.bundleTargets` runs the Nx target `@resnovas/t3-code-linear-worker:release-package` (the `release-package` script, `node scripts/prepare-release.mjs`), and `npm.directory` is `release`. It must be a target, not `npm.prepare`: the house publish step looks in `npm.directory` for source maps after the targets and before `prepare`, and fails when the folder is missing. It sets no `firstRelease`, so the first release is started by hand, and until then the release preview shows the house default v1.0.0.
- `nx.json` holds only Nx release settings for the one root project (`scripts/version-actions.mjs` reads and writes the version in `package.json`, in place of `@nx/js`, whose Babel dependencies the house licence policy does not allow). `projectChangelogs` is off, because the root project's changelog would be `CHANGELOG.md` twice.
- The release commit is tagged and never merged, so `package.json` on `main` stays `0.0.0`. `src/version.ts` reads `version` from the `package.json` above `dist/` (or `src/`) at start-up; never write the version into the source.
- `scripts/prepare-release.mjs` empties `dist/`, builds, then writes `release/` (gitignored): `dist/**/*.js` without maps, `README.md`, `LICENSE`, and a `package.json` keeping only the keys in `KEPT`, so no development script (`prepare` above all) ships.
- `scripts/check-package.mjs` (helpers in `scripts/package-tools.mjs`, which run npm and the linked `.cmd` without shell word splitting) prepares `release/`, packs it, installs the tarball into a temporary `--prefix`, and runs the linked command (`--version`, `doctor --print-target`). CI's `package` job runs it on Linux, macOS and Windows; run it locally after changing `package.json`, `files`, `bin` or the build.
- `docs/macos-check.md` is the hand check for macOS.
- npm users get `toml` 4.x through `@effect/cli` (the `pnpm-workspace.yaml` override applies to this checkout only). It is safe only while `src/` uses no `fileParse`, `fileSchema` or `ConfigFile`; `tests/src/toml-advisory.spec.ts` enforces that. See `docs/releasing.md`.
