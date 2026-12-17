<div align="center">

<img src="docs/assets/hero.svg" width="100%" alt="T3 Code Linear Worker. Linear sends the session, T3 Code does the work. An animated relay carries messages from a Linear session through t3-linear-worker to a T3 Code thread, and T3's activity back.">

# T3 Code Linear Worker

**Assign an issue in Linear. Watch the agent work in T3 Code. Steer it from either app.**

[![Status: in development](https://img.shields.io/badge/status-in%20development-orange)](#roadmap)
[![Licence: FCL-1.0-MIT](https://img.shields.io/badge/licence-FCL--1.0--MIT-blue)](#licence)
[![Platforms: Linux, macOS and Windows](https://img.shields.io/badge/platforms-Linux%20%7C%20macOS%20%7C%20Windows-lightgrey)](#requirements)
[![Built with Effect](https://img.shields.io/badge/built%20with-Effect-black)](https://effect.website)

[Quick start](#quick-start) · [What it does](#what-it-does) · [How it works](#how-it-works) ·
[Settings](#settings) · [Sessions guide](docs/sessions.md)

</div>

Run the agent sessions that [Linear](https://linear.app) dispatches to your machine inside
[T3 Code](https://github.com/pingdotgg/t3code), so you can watch and steer each one from either app.
This is an independent project. It is not made or endorsed by Linear or by the makers of T3 Code.

> [!IMPORTANT]
> This project is in development and has no release yet. This build runs sessions: it opens a T3
> thread for each Linear session, sends your messages, streams T3's work back to Linear, and handles
> Stop and reconnecting after a restart. It uploads images you attach, shows T3's questions in Linear
> and signs in again when T3 restarts. It shows runs you start in T3 in Linear too, offers T3's
> models to Linear's picker and has the `doctor` and `setup` commands. It is packaged for npm, but
> the first release is not published yet.
> The design comes from tests against T3 Code 0.1.15 and Linear's local coding worker build 818.1.
> The [sessions guide](docs/sessions.md) covers what a session does in detail.

## Why use it

- **One session, two windows.** Linear keeps the issue, the history and your team in the loop. T3
  Code shows the full thread: every tool call, diff and reply, as it happens.
- **The models you already use.** Your favourite models from Claude, Codex, Antigravity, Amp and
  the other T3 providers appear in Linear's model picker, read live from T3. See [Models](#models).
- **Nothing to host.** It runs on your machine, talks to T3 only over loopback, keeps no database
  and never writes a token to disk.

<img src="docs/assets/session-demo.svg" width="100%" alt="Animated illustration: a message sent in a Linear agent session appears in the T3 Code thread. T3's tool steps and reply appear in T3 first and in Linear about a second later. A message typed in T3 then shows in Linear, quoted.">

## Quick start

With T3 Code open and Linear's local coding worker signed in:

```shell
npm install --global @resnovas/t3-code-linear-worker   # not on npm yet; see the note below
t3-linear-worker setup                                 # shows the plan, asks once, then writes
t3-linear-worker doctor                                # checks everything, changes nothing
```

Then start an agent session in Linear and pick the `t3` agent and a model.
[Install and set up](#install-and-set-up) explains each step.

## What it does

Linear is an issue tracker for software teams. Its local coding worker is a program on your machine
that runs coding agents when you assign an issue or start an agent session in Linear. T3 Code is a
desktop app that runs coding agents too. Without this project, you follow and steer a session started
from Linear only in Linear.

This project is a small program that Linear's worker starts as a custom agent. It hands each session
to T3 Code and reports T3's work back to Linear:

| You do this | What happens |
| --- | --- |
| Assign an issue or start a session in Linear, and pick the `t3` agent | A T3 thread opens in the worktree and branch the worker prepared, under your existing T3 project for that repository. This needs the project's folder in the worker's known checkouts; [setup](#install-and-set-up) adds it |
| Pick a model and effort in Linear | The thread runs on that T3 provider and model. Switching to another provider partway through a session is untested |
| Read the session in Linear | T3's replies, tool steps and plans appear in Linear as the thread works, about a second behind. Linear shows each tool step's name and command, not its output, and shows reasoning only as a thinking indicator |
| Open the thread in T3 | The full conversation is there, and you can type into it like any other T3 thread |
| Type a message into the thread in T3 | While the Linear session is open, the run appears in Linear as a turn of its own, about five seconds later: a "Running in T3 Code" step, then T3's work, then a reply that starts with your message quoted under "Message typed in T3 Code:". During a Linear turn, the run shows among that turn's steps instead. A setting turns this off |
| Press Stop in Linear | During a turn you started in Linear, this program asks T3 to interrupt the run, and Linear shows the turn as stopped within 3 seconds. During a run started in T3, the run keeps going in T3, and Linear stops showing T3's activity until your next Linear message |
| Send a follow-up in Linear | T3 receives it when the current turn ends |
| Attach an image to a Linear message | The worker passes on up to 4 images, and this program uploads them to T3 and sends them with the message. Other files are not passed on |
| Answer a question T3 asks | T3's question appears in Linear as a form, when the worker can show one, and your answer goes back to T3 |
| Restart the worker or your computer | The Linear session reconnects to the same T3 thread on its next message, once T3 is running. If the thread was archived or works in another folder, a new thread takes its place. If the thread was deleted in T3, the session cannot continue |
| Restart T3 Code during a session | This program signs in again and carries on, without sending your message twice. If T3 does not answer for about a minute, the turn ends with a sentence saying so |

A **worktree** is a separate folder with its own branch, checked out from the same Git repository.
The worker makes one for each session, so sessions do not touch each other's files or your own
checkout.

Linear shows the session as a normal agent session. T3 shows it as a normal thread. T3 does the work.
This program sends your Linear messages to T3 and copies T3's activity back to Linear as it happens.

## How it works

```mermaid
flowchart LR
  L["Linear<br/>issue or agent session"] -->|dispatch| W["Linear local coding worker<br/>(on your machine)"]
  W -->|"ACP over stdio"| B["T3 Code Linear Worker<br/>(this project)"]
  B -->|"MCP over loopback HTTP"| T["T3 Code"]
  T --> P["Claude, Codex, Antigravity,<br/>Amp and other T3 providers"]
```

1. Linear sends the session to the worker on your machine. The worker prepares a worktree and starts
   this program. They talk over the program's standard input and output using the
   [Agent Client Protocol](https://agentclientprotocol.com) (ACP), the protocol editors use to talk to
   coding agents.
2. This program signs in to T3 Code on your machine through T3's
   [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server, which lets other programs
   start and read T3 threads. It signs in with a one-time pairing code that it creates with T3's own
   `t3` command. There is no browser step and no stored password.
3. When the session starts, it opens a T3 thread in the worker's worktree. Each Linear message is
   sent to that thread.
4. It reads the thread's activity and streams it back to Linear until the turn ends.

It keeps no database. It gives the worker the T3 thread's ID as the session ID, and the worker saves
that ID, so a session can reconnect after a restart.

## Requirements

- [T3 Code](https://github.com/pingdotgg/t3code), running, with its `t3` command available. Tested
  with version 0.1.15 only.
- Linear's local coding worker, installed and signed in.
- [Node.js](https://nodejs.org) 24 or later.
- Linux, macOS or Windows. The tests, and a check that installs the package and starts the command,
  run on all three for every change. Only Linux has been tested by hand so far; a hand check on macOS
  is planned ([checklist](docs/macos-check.md)).

## Commands

| Command | Status | What it does |
| --- | --- | --- |
| `t3-linear-worker` | In this build | Speaks ACP on standard input and output for the worker. It answers the worker's checks and model list requests, and runs sessions. |
| `t3-linear-worker doctor` | In this build | Checks your setup and changes nothing. See below. |
| `t3-linear-worker doctor --print-target` | In this build | Prints the `t3` agent entry for the worker's settings, with the full paths to Node.js and this program. It does not write it. |
| `t3-linear-worker setup` | In this build | Writes that entry and the missing known checkouts to the worker's settings, after showing the plan and asking. Options `--yes`, `--dry-run`, `--remove` and `--name`. See below. |

## Install and set up

> [!NOTE]
> The first release is not on npm yet. Until it is, the install command below fails.

1. Install the package with npm, or with `pnpm add --global` and the same name:

   ```shell
   npm install --global @resnovas/t3-code-linear-worker
   ```

   npm may warn that `@parcel/watcher` and `msgpackr-extract` have install scripts it did not run.
   They come with a library this program uses, and this program needs neither, so leave them off.
   `npm audit` may also report `toml`; this program never parses TOML, as the
   [release guide](docs/releasing.md#known-advisory-toml) explains.

2. Run setup with T3 Code open:

   ```shell
   t3-linear-worker setup
   ```

   Setup checks T3 the way `doctor` does, shows every change it will make, and asks one yes or no
   question before it writes anything:

   - Signs in to T3 once to check the connection and read your projects, then signs out. If T3 is
     not usable, setup stops and changes nothing.
   - Adds a custom agent named `t3` to the worker's settings, using the full paths to Node.js and this
     program. The worker starts agents without a shell, so a bare command name may not be found. An
     existing `t3` entry is replaced, and the plan shows how it differs; its `env` is kept.
   - Adds the folders of your T3 projects that are Git checkouts to the worker's list of known checkouts. When a project's
     remote matches the repository in Linear, the worker creates session worktrees from that folder,
     and the session appears under your existing T3 project. The worker also offers these folders as
     places a session can run directly; a session started that way works in your own checkout.
   - Checks T3's storage cleanup rules. When those rules are on, T3 can remove any thread's worktree,
     including the worktrees the worker created: when the thread is deleted, when its branch is
     merged, or after a set number of days. Setup warns you and names the rules that are on, globally
     and for each project. Keeping them on is your choice: setup never changes T3's settings. To keep
     the worktrees of Linear sessions, turn the rules off in T3's storage settings.

   Before it writes, setup copies the settings file to `config.json.bak-<time>` beside it, and it
   changes nothing else in the file. The worker picks up the change without a restart. `--dry-run`
   prints the plan and stops; `--yes` skips the question, which scripts need, because without a
   terminal setup does not ask and exits with code 1. `setup --remove` takes the `t3` entry out
   again, with the same question and backup. The [setup guide](docs/setup.md) shows sample output,
   every option and how to undo a change.

3. In Linear, start an agent session and pick the `t3` agent and a model. On a branch other than the
   default, the worker asks you to trust the branch before it starts a custom agent.

To check everything later:

```shell
t3-linear-worker doctor
```

`doctor` changes nothing. It checks that T3 is running on a loopback address, that the `t3` command
can be found, and that a sign-in works and its token is revoked afterwards. It lists the models this
program offers to Linear and any it left out. It reads the worker's settings, without changing them,
to check for a `t3` agent with full paths and for T3 project folders missing from the known
checkouts. It warns about T3's worktree cleanup rules, as setup does. It never prints a token, and
exits with code 1 when a check fails. The [doctor guide](docs/doctor.md) shows sample output, every
setting and fixes for common failures.

## Models

The model list in Linear's picker comes from T3 Code. There is no list in this project to keep up to
date.

- **Which models appear.** By default, the models you have marked as favourites in T3's model list,
  for each enabled provider. A provider with no favourite shows its first listed model. Mark a model
  as a favourite in T3 to add it to Linear. A setting switches to every model T3 lists.
- **Names.** Each entry shows its provider and T3's name for the model, for example
  `Claude - Claude Opus 5.5` or `Codex - gpt-6.3-astra`.
- **On/off model options.** A model option that T3 reports as on or off, such as Claude's Ultracode
  or fast mode, appears as an extra entry for the models that support it, for example
  `Claude - Claude Opus 5.5 + Ultracode`. These are read from T3 too, so a new option or model
  appears without a change here, once the worker reads the list again (see Refreshing below).
- **Effort.** Linear's effort slider maps to the model's reasoning effort setting in T3. Linear accepts
  eight effort names: none, minimal, low, medium, high, xhigh, max and persistent. A T3 value outside
  those, such as Claude's `ultrathink`, Codex's `ultra` or Amp's `auto`, cannot be chosen from
  Linear; set it on the thread in T3. Before a session starts, Linear's picker shows one effort list
  for every model: each effort that any of the models has. That list is approximate, because a model
  can be offered an effort it does not have. The chosen model's own choices appear once the session
  has started.
- **Refreshing.** The worker keeps a copy of the model list. After you change models in T3, run
  `t3-linear-worker doctor`; it tells you how to make the worker read the list again.
- **Limit.** The worker accepts at most 100 models. With more, this program offers the first 100.

## Settings

> [!NOTE]
> Names may change before the first release.

Settings are environment variables. Put them in the `env` of the `t3` agent in the worker's settings.
`setup` keeps that `env` when it replaces the entry.

| Variable | Default | What it does |
| --- | --- | --- |
| `T3CODE_HOME` | `~/.t3` | T3 Code's data folder. Read the same way T3 reads it. |
| `T3_LINEAR_T3_BIN` | found automatically | Full path to T3's `t3` command, when it is not found in T3's folder or on `PATH`. |
| `T3_LINEAR_MODELS` | `favorites` | `favorites` shows the models marked as favourites in T3. `all` shows every model T3 lists. |
| `T3_LINEAR_RUNTIME_MODE` | `full-access` | T3's runtime mode for new threads: the setting that decides what the agent may do without asking you first. See [Security](#security). |
| `T3_LINEAR_INSTRUCTIONS` | `forward` | `forward` passes the worker's instructions to the T3 agent once, with a line saying Linear's tools are not connected. `none` sends only your messages. |
| `T3_LINEAR_RECONNECT_SECONDS` | `60` | How long a session keeps trying to reach T3 again after T3 restarts or refuses the sign-in, counted from the first failed call. |
| `T3_LINEAR_STATE_HOME` | `~/.t3-linear-worker` | Folder for this program's own state: which new thread replaced an archived or moved one. |
| `T3_LINEAR_WATCH_SECONDS` | `5` | How often, in seconds, an open session checks its T3 thread for runs started in T3, between Linear turns. `0` turns off showing those runs in Linear. |

## Security

- **Full access by default.** T3 threads started from Linear run in T3's full-access mode, because T3's
  approval requests cannot be answered from outside T3. This overrides the worker's own default of
  asking before risky actions. Text from Linear issues and comments becomes the agent's instructions.
  Set `T3_LINEAR_RUNTIME_MODE` to change this.
- **Sign-in.** This program signs in to T3 with a one-time pairing code and receives a full-access
  token for all your T3 projects, which T3 accepts for 30 days. The token stays in memory and is never
  written to disk. This program revokes it when the worker closes the session or closes the program's
  input, even while the model list is still loading; if the worker kills the program first, the token
  stays valid until it expires. When T3 restarts or refuses the token partway through a session, this program
  signs in again and revokes the old token where the runtime file says T3 now runs, if T3 still accepts the
  request.
- **Local only.** It talks to T3 only on your own machine, and refuses to send the pairing code or
  token to an address that is not a loopback address. It sends to `127.0.0.1` in place of
  `localhost`, so the name is never looked up. It trusts T3's runtime file only when the process it
  names is running as you and started before the file was written.
- **The worker's checks.** The worker starts this program about every ten minutes to check that it
  is available. Those checks do not sign in to T3. When the worker reads the model list, this program
  does sign in, reads the list and signs out.

## Known limits

- Linear's own session tools (its MCP tools) are not available to the T3 agent: Linear child agents,
  Linear uploads and the connectors you set up in Linear. The T3 agent has T3's own tools instead,
  including T3 subagents.
- Threads run in T3's `full-access` mode by default, because T3's approval requests cannot be
  answered from Linear. Set `T3_LINEAR_RUNTIME_MODE` to change it.
- A question T3 asks is shown in Linear only when the worker can show forms. A form answered in T3
  first stays open in Linear until the turn ends, and an answer given there later is ignored.
- Linear shows T3's activity about a second after it happens.
- A follow-up sent from Linear while T3 is working waits for the current T3 turn to end.
- The worker passes on at most 4 images with one message: GIF, JPEG, PNG or WebP, up to 5 MB each
  and 10 MB together. It drops a larger image without saying so, and passes on no other files.
  This program also keeps to T3's own limits and leaves out anything over them, with a sentence
  in the message saying why.
- Messages you type in T3 appear in Linear as quoted agent text, not as messages from you. Runs
  started in T3 appear only while the Linear session is open; what T3 did while it was closed is
  not shown later.
- After Stop in Linear, T3-side activity is not shown in Linear until the next Linear message.
- When the worker updates itself or your computer sleeps, the worker can stop the running turn, and
  the T3 run with it.
- After about ten minutes without activity the worker closes its side of the session. A Linear turn
  still running is stopped first, which interrupts its T3 run; otherwise the T3 thread is left as it
  is, and the next Linear message reconnects it. While a run started in T3 is shown, or waits in T3
  for an approval or an answer, this program tells the worker the session is busy, so it is not
  closed then.
- If the worker starts before T3 Code, for example after a reboot, Linear shows the `t3` agent as
  signed out and checks again after a delay of up to ten minutes.
- The worker keeps a copy of the model list; see [Models](#models).

## Roadmap

- [x] Sign-in, live model list and `doctor`
- [x] Linear to T3: messages in, activity streamed back
- [x] Stop, follow-ups and reconnecting after a restart
- [x] Images, T3's questions in Linear, and signing in again when T3 restarts
- [x] Optional: show turns started in T3 in Linear
- [x] `setup`, which writes the worker's settings after asking
- [x] Packaging for npm, documentation, and Windows and macOS in automated tests
- [ ] The first release on npm, and a hand check on macOS

Tests replay synthetic message sequences, shaped like a real Linear worker's, against a stand-in T3
that runs inside the test.

## Built with

TypeScript and [Effect](https://effect.website), managed with pnpm. The repository follows the
[Resnovas house rules](https://github.com/Resnovas/.github): its governance files, checks and
contribution policy are synced from there.

## Contributing

Read the [contributing guide](CONTRIBUTING.md) and the [AI contribution policy](AI_POLICY.md) before
opening a pull request. Commits need a Developer Certificate of Origin sign-off.

## Licence

[FCL-1.0-MIT](https://fcl.dev) (Fair Core License). You can use, change and share the code for any
purpose except making it available in a commercial product or service that competes with it. Each
release becomes available under the MIT licence two years after it is published. The full terms are
in [LICENSE](LICENSE).

## Not affiliated

This is an independent project. It is not made, endorsed or supported by Linear or by the makers of
T3 Code. Linear and T3 Code are the names of their owners' products, used here only to say what this
project works with.
