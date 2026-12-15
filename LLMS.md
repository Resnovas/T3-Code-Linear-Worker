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

- `t3-linear-worker` with no arguments answers ACP. `initialize` advertises `mcpCapabilities.http` and session close and resume, and no prompt capabilities. A `session/new` is a real session only when its `mcpServers` contain `linear_workbench`; real sessions answer `-32603` "This build does not run sessions yet." The worker's sign-in probe (empty `clientCapabilities`) is answered from T3's runtime file alone and never signs in. Model discovery signs in, returns the session id and the full `configOptions`, and revokes the token on `session/close` before answering, or when standard input ends, even mid-discovery: input is read in its own fiber, so its end stops a discovery at once, except that a token request already sent is awaited for up to 3 seconds so its token can be revoked. The discovery answer's effort option lists every effort any model has, because the worker copies that one list to every model; `session/set_config_option` answers with the selected model's own efforts. A probe answers within 15 seconds: 9 for sign-in and models, up to 3 to finish a token step already sent, 3 for revocation.
- `t3-linear-worker doctor` checks the setup and changes nothing; `doctor --print-target` prints the worker's `t3` target entry.
- `t3-linear-worker setup` writes that entry and the missing `vcs.knownCheckouts` to the worker's settings file after one confirmation (`--yes`, `--dry-run`, `--remove`, `--name`); see the setup section. It never changes T3's settings.

Code map, all under `src/`:

| Module | Role |
| --- | --- |
| `locator.ts` | Reads `<T3 home>/userdata/server-runtime.json` (`T3CODE_HOME`, else `~/.t3`, with home found as `os.homedir()` does: `USERPROFILE` first on Windows, `HOME` elsewhere). Trusts it only when the process is alive and this user's (`EPERM` counts as gone), did not start after the file was written (Linux `/proc`), and the origin is `127.0.0.1`, `[::1]` or `localhost`. `localhost` is pinned to `127.0.0.1`. |
| `t3-binary.ts` | Finds `t3`: `T3_LINEAR_T3_BIN`, `<T3 home>/bin`, `~/.local/bin`, then `PATH`; on Windows `t3.exe`, `t3.cmd`, `t3.bat` only. A `.exe` starts directly; a `.cmd` or `.bat` runs through `cmd.exe` as one fully quoted command line, refused if a word holds `%`, a quote or a line break. Retries once with jitter. |
| `sign-in.ts` | Register, pairing code from `t3 auth pairing create`, decision with PKCE S256, form-encoded token, revoke. The session is a scoped resource whose finaliser revokes the token, held as `Redacted` in memory only. The revoke request is made interruptible, because finalisers are not, so `REVOKE_LIMIT` (3 s) really bounds it. The token request is never cut off from outside once sent, as T3 may already have issued the token: it runs in a daemon fiber bounded by its own 10 s step limit. A sign-in stopped meanwhile waits up to `GRANT_LIMIT` (3 s) for the answer and revokes the token; a later answer is revoked in the background. |
| `mcp.ts` | A minimal MCP client over HTTP: `initialize`, `tools/call`, JSON or server-sent event answers, no `Origin` header. |
| `catalog.ts` | Pure: T3's `orchestrator_capabilities` to the worker's model and effort pickers. |
| `t3-client.ts` | The `T3Client` service (`Context.Tag`) over the modules above; `T3Client.layer` is the live client. The agent and `doctor` depend on the tag, so tests can provide their own layer. |
| `acp/` | JSON-RPC framing, `session/new` classification and the agent. |
| `setup-plan.ts` | Pure: parse the worker's settings, plan the target and the folders, rewrite the JSON keeping every other key in order, describe the plan. |
| `setup.ts` | The `setup` command: the doctor's T3 checks, the plan, `Prompt.confirm`, backup and atomic write. `thisProgramTarget` is the entry `doctor --print-target` prints. |
| `doctor.ts`, `cli.ts`, `bin.ts` | The `doctor` report (and `cleanupReport`, which setup reuses), the `@effect/cli` commands and the entry point. |

Rules that matter here:

- Standard output carries ACP only. Logs and failures go to standard error.
- Never print, log or store a T3 token, and never send it anywhere but the loopback origin.
- `-32000` means "T3 Code is not running or refused the sign-in", and only on `session/new`. The worker reads it, and phrases such as "session not found" or "not logged in", as signed out, so no other answer may use them.
- Fixtures are synthetic. The fake T3 in `tests/support/fake-t3.ts` implements the four OAuth endpoints and `/mcp` in process.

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
