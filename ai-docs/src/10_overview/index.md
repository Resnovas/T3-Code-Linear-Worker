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
