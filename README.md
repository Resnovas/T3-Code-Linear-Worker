<div align="center">

<img src="docs/assets/hero.svg" width="100%" alt="T3 Code Linear Worker. Linear sends the session, T3 Code does the work. An animated relay carries messages from a Linear session through t3-linear-worker to a T3 Code thread, and T3's activity back.">

# T3 Code Linear Worker

**Assign an issue in Linear. Watch the agent work in T3 Code. Steer it from either app.**

[![npm version](https://img.shields.io/npm/v/@resnovas/t3-code-linear-worker)](https://www.npmjs.com/package/@resnovas/t3-code-linear-worker)
[![Licence: FCL-1.0-MIT](https://img.shields.io/badge/licence-FCL--1.0--MIT-blue)](#licence)
[![Platforms: Linux, macOS and Windows](https://img.shields.io/badge/platforms-Linux%20%7C%20macOS%20%7C%20Windows-lightgrey)](#what-you-need)
[![Built with Effect](https://img.shields.io/badge/built%20with-Effect-black)](https://effect.website)

[Quick start](#quick-start) · [What happens when](#what-happens-when) · [Settings](#settings) ·
[Sessions guide](docs/sessions.md) · [Roadmap](#roadmap-and-issues)

</div>

## The short version

You use two apps:

- **[Linear](https://linear.app)** is where your team keeps its issues. It can hand an issue to a
  coding agent, using a small program on your computer called the **local coding worker**.
- **[T3 Code](https://github.com/pingdotgg/t3code)** is a desktop app where you watch coding agents
  work, and talk to them.

On their own, an agent that Linear starts is only visible in Linear. This project connects the two.
When Linear starts an agent, the agent runs **in T3 Code** instead, and everything it does is copied
back to Linear as it happens. You can follow along, and type to it, in whichever app you have open.

Think of it as a translator sitting between the two apps: Linear speaks one language, T3 speaks
another, and this program passes the messages each way.

> [!NOTE]
> This is an early release (0.1). It is tested with T3 Code 0.1.15 and Linear's local coding worker
> build 818.1. It is an independent project, not made or endorsed by Linear or by the makers of
> T3 Code.

## Why use it

- **One session, two windows.** Linear keeps the issue, the history and your team in the loop. T3
  Code shows the full thread: every tool call, diff and reply, as it happens.
- **The models you already use.** Your favourite models from Claude, Codex, Antigravity, Amp and
  the other T3 providers appear in Linear's model picker, read live from T3. See [Models](#models).
- **Nothing to host.** It runs on your machine, talks to T3 only over loopback, keeps no database
  and never writes a token to disk.

<img src="docs/assets/session-demo.svg" width="100%" alt="Animated illustration: a message sent in a Linear agent session appears in the T3 Code thread. T3's tool steps and reply appear in T3 first and in Linear about a second later. A message typed in T3 then shows in Linear, quoted.">

## Quick start

With T3 Code open and Linear's local coding worker installed and signed in:

```shell
npm install --global @resnovas/t3-code-linear-worker
t3-linear-worker setup     # shows what it will change, asks once, then writes
t3-linear-worker doctor    # checks everything and changes nothing
```

Then, in Linear, start an agent session, pick the `t3` agent and pick a model. A thread opens in
T3 Code a moment later. [Install and set up](#install-and-set-up) explains each step.

## What you need

- **T3 Code**, running, with its `t3` command available. Tested with version 0.1.15.
- **Linear's local coding worker**, installed and signed in.
- **[Node.js](https://nodejs.org) 24** or later.
- **Linux, macOS or Windows.** The automated tests, and a check that installs the package and starts
  it, run on all three for every change. So far only Linux has been tried by hand; a hand check on
  macOS has a [checklist](docs/macos-check.md).

## What happens when

| You do this | What happens |
| --- | --- |
| Start a session in Linear and pick the `t3` agent | A T3 thread opens in its own [worktree](#words-used-here), under your existing T3 project for that repository. [Setup](#install-and-set-up) makes sure the worker knows where the project lives |
| Pick a model and effort in Linear | The thread runs on that T3 provider and model. Switching to another provider partway through a session is untested |
| Read the session in Linear | T3's replies, tool steps and plans appear about a second behind. Linear shows each tool step's name and command, not its output, and shows reasoning only as a "thinking" indicator |
| Open the thread in T3 | The whole conversation is there, and you can type into it like any other T3 thread |
| Type a message into the thread in T3 | While the Linear session is open, the run shows in Linear about five seconds later, with your message quoted under "Message typed in T3 Code:". A [setting](#settings) turns this off |
| Send a follow-up in Linear | T3 gets it when the current turn ends |
| Attach an image in Linear | Up to 4 images are uploaded to T3 with the message. Other files are not passed on |
| Answer a question T3 asks | The question appears in Linear as a form, when the worker can show one, and your answer goes back to T3 |
| Press Stop in Linear | For a turn started in Linear, T3 stops within about 3 seconds. A run you started in T3 keeps going in T3, and Linear stops showing it until your next Linear message |
| Restart the worker or your computer | The session picks up the same T3 thread on its next message, once T3 is running. If the thread was archived or moved, a new thread takes its place. If it was deleted, the session cannot continue |
| Restart T3 Code mid-session | This program signs in again and carries on, without sending your message twice. If T3 does not answer for about a minute, the turn ends and says why |

The [sessions guide](docs/sessions.md) covers each of these in detail.

### Words used here

- A **session** is one conversation with an agent in Linear. A **thread** is the same conversation
  in T3 Code.
- A **worktree** is a separate folder with its own Git branch, made from the same repository. The
  worker makes one per session, so sessions never touch each other's files or your own checkout.
- A **turn** is one message and everything the agent does in answer to it.

## How it works

```mermaid
flowchart LR
  L["Linear<br/>issue or agent session"] -->|dispatch| W["Linear local coding worker<br/>(on your machine)"]
  W -->|"ACP over stdio"| B["T3 Code Linear Worker<br/>(this project)"]
  B -->|"MCP over loopback HTTP"| T["T3 Code"]
  T --> P["Claude, Codex, Antigravity,<br/>Amp and other T3 providers"]
```

1. **Linear to the worker.** Linear sends the session to the worker on your computer. The worker
   makes a worktree and starts this program as a custom agent. They talk through the program's
   input and output, using the [Agent Client Protocol](https://agentclientprotocol.com) (ACP): the
   language code editors use to talk to coding agents.
2. **This program to T3.** It signs in to T3 Code through T3's
   [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server, which lets other programs
   start and read T3 threads. It signs in with a one-time code it makes with T3's own `t3` command:
   no browser step, no stored password.
3. **The session.** It opens a T3 thread in the worktree and sends each Linear message to it.
4. **The way back.** It reads what the thread does and streams it to Linear until the turn ends.

It keeps no database. The worker stores the T3 thread's ID as the session ID, which is how a
session finds its thread again after a restart.

## Install and set up

**1. Install** with npm (or `pnpm add --global` and the same name):

```shell
npm install --global @resnovas/t3-code-linear-worker
```

npm may warn that `@parcel/watcher` and `msgpackr-extract` have install scripts it did not run. A
library this program uses brings them, and this program needs neither, so leave them off.
`npm audit` may report `toml`; this program never reads TOML, as the
[release guide](docs/releasing.md#known-advisory-toml) explains.

**2. Run setup** with T3 Code open:

```shell
t3-linear-worker setup
```

Setup shows every change first, and asks one yes or no question before it writes anything. It:

- **Checks T3.** It signs in once to test the connection and read your projects, then signs out. If
  T3 is not usable, it stops and changes nothing.
- **Adds the `t3` agent** to the worker's settings, with the full paths to Node.js and this program.
  The worker starts agents without a shell, so a bare command name might not be found. An existing
  `t3` entry is replaced, its `env` is kept, and the plan shows what differs.
- **Adds your T3 project folders** that are Git checkouts to the worker's known checkouts. When a
  folder's remote matches the repository in Linear, the worker makes session worktrees from it, and
  the session shows under your existing T3 project. The worker also offers these folders as places a
  session can run directly; a session started that way works in your own checkout.
- **Warns about T3's cleanup rules.** When they are on, T3 can delete any thread's worktree, the
  worker's included: when the thread is deleted, when its branch is merged, or after some days.
  Setup names the rules that are on, but never changes T3's settings. To keep Linear sessions'
  worktrees, turn the rules off in T3's storage settings.

Before writing, setup copies the settings file to `config.json.bak-<time>` beside it, and changes
nothing else in the file. The worker notices the change without a restart.

| Option | What it does |
| --- | --- |
| `--dry-run` | Prints the plan and stops |
| `--yes` | Skips the question. Scripts need it: without a terminal, setup cannot ask and exits with code 1 |
| `--remove` | Takes the `t3` entry out again, with the same question and backup |
| `--name <name>` | Uses another name than `t3` for the agent. `doctor` checks only an agent named `t3` |

The [setup guide](docs/setup.md) shows sample output and how to undo a change.

**3. Start a session.** In Linear, start an agent session and pick the `t3` agent and a model. On a
branch other than the default, the worker first asks you to trust the branch.

### Checking your setup

```shell
t3-linear-worker doctor
```

`doctor` changes nothing. It checks that T3 is running on your own machine, that the `t3` command
can be found, and that signing in works and the token is cancelled afterwards. It lists the models
it offers to Linear and any it left out. It reads the worker's settings to check the `t3` agent and
your known checkouts, and warns about T3's cleanup rules as setup does. It never prints a token, and
exits with code 1 when a check fails. `doctor --print-target` prints the `t3` entry for the worker's
settings without writing it. The [doctor guide](docs/doctor.md) has sample output and fixes for
common failures.

### All commands

| Command | What it does |
| --- | --- |
| `t3-linear-worker` | The agent itself. The worker starts it; you don't run it by hand |
| `t3-linear-worker setup` | Writes the `t3` agent and your known checkouts to the worker's settings, after asking |
| `t3-linear-worker doctor` | Checks your setup and changes nothing |
| `t3-linear-worker doctor --print-target` | Prints the `t3` agent entry, without writing it |

## Models

Linear's model picker is filled from T3 Code, so there is no list here to keep up to date.

- **Which models.** By default, the models you marked as favourites in T3, for each enabled
  provider. A provider with no favourite shows its first model. Set `T3_LINEAR_MODELS=all` to show
  every model T3 lists.
- **Names.** Each shows its provider and T3's name for it, such as `Claude - Claude Opus 5.5`.
- **On and off options.** A model option T3 reports as on or off, such as Claude's Ultracode or fast
  mode, shows as an extra entry, such as `Claude - Claude Opus 5.5 + Ultracode`.
- **Effort.** Linear's effort slider sets the model's reasoning effort in T3. Linear knows eight
  effort names: none, minimal, low, medium, high, xhigh, max and persistent. A T3 value outside
  those, such as Claude's `ultrathink` or Codex's `ultra`, can only be set on the thread in T3.
  Before a session starts, Linear shows one effort list for all models, so it can offer an effort a
  model lacks; once the session starts, the chosen model's own choices show.
- **Refreshing.** The worker keeps a copy of the list. After you change models in T3, run
  `t3-linear-worker doctor`; it tells you how to make the worker read the list again.
- **Limit.** The worker takes at most 100 models; with more, this program offers the first 100.

## Settings

Settings are environment variables. Put them in the `env` of the `t3` agent in the worker's
settings; `setup` keeps that `env` when it replaces the entry.

| Variable | Default | What it does |
| --- | --- | --- |
| `T3CODE_HOME` | `~/.t3` | T3 Code's data folder. Read the same way T3 reads it |
| `T3_LINEAR_T3_BIN` | found automatically | Full path to T3's `t3` command, when it is not in T3's folder or on `PATH` |
| `T3_LINEAR_MODELS` | `favorites` | `favorites` shows your favourite T3 models. `all` shows every model T3 lists |
| `T3_LINEAR_RUNTIME_MODE` | `full-access` | T3's runtime mode for new threads: what the agent may do without asking you first. See [Security](#security) |
| `T3_LINEAR_INSTRUCTIONS` | `forward` | `forward` passes the worker's instructions to the T3 agent once, noting that Linear's tools are not connected. `none` sends only your messages |
| `T3_LINEAR_RECONNECT_SECONDS` | `60` | How long a session keeps trying to reach T3 after T3 restarts or refuses the sign-in |
| `T3_LINEAR_STATE_HOME` | `~/.t3-linear-worker` | This program's own folder: it records which new thread replaced an archived or moved one |
| `T3_LINEAR_WATCH_SECONDS` | `5` | How often an open session checks T3 for runs you started there. `0` stops showing those runs in Linear |
| `T3_LINEAR_SETTLE_DONE` | on | `off` stops settling the T3 thread of a session marked done in Linear |

## Security

- **Full access by default.** Threads started from Linear run in T3's full-access mode, because
  T3's approval requests can only be answered inside T3. This overrides the worker's own default of
  asking before risky actions. Remember that text in Linear issues and comments becomes the agent's
  instructions. Set `T3_LINEAR_RUNTIME_MODE` to change the mode.
- **Sign-in.** This program signs in with a one-time code and receives a token for all your T3
  projects, which T3 accepts for 30 days. The token stays in memory and is never written to disk.
  It is cancelled when the session or the program closes, even while the model list is loading. If
  the worker kills the program first, the token stays valid until it expires. When T3 restarts
  mid-session, this program signs in again and cancels the old token if T3 still accepts that.
- **Your machine only.** It talks to T3 only on a loopback address, and refuses to send the code or
  token anywhere else. It uses `127.0.0.1` rather than `localhost`, so the name is never looked up.
  It trusts T3's runtime file only when the process it names runs as you and started before the
  file was written.
- **The worker's health checks.** The worker starts this program about every ten minutes to check
  it is there. Those checks do not sign in to T3. Reading the model list does sign in, then signs out.

## Known limits

<details>
<summary>What it cannot do yet, or does differently from a normal Linear agent</summary>

- Linear's own tools (its MCP tools) are not available to the T3 agent: no Linear child agents,
  Linear uploads or connectors you set up in Linear. The agent has T3's own tools instead,
  including T3 subagents.
- Threads run in T3's full-access mode by default; see [Security](#security).
- T3's questions show in Linear only when the worker can show forms. A form answered in T3 first
  stays open in Linear until the turn ends, and a later answer there is ignored.
- Linear shows T3's activity about a second after it happens.
- A follow-up sent from Linear while T3 is working waits for the current turn to end.
- The worker passes on at most 4 images per message (GIF, JPEG, PNG or WebP, up to 5 MB each and
  10 MB together), drops larger ones without saying so, and passes on no other files. This program
  also keeps to T3's own limits and says in the message when it left something out.
- Messages you type in T3 show in Linear as quoted agent text, not as messages from you. Runs
  started in T3 show only while the Linear session is open, not afterwards.
- After Stop in Linear, T3's activity is not shown until the next Linear message.
- When the worker updates itself or your computer sleeps, the running turn can stop, and the T3 run
  with it.
- After about ten minutes without activity, the worker closes its side of the session. A running
  Linear turn is stopped first, which also stops its T3 run; otherwise the T3 thread is left alone,
  and the next Linear message reconnects it. While a run started in T3 is shown, or waits for an
  answer in T3, this program tells the worker the session is busy, so it stays open.
- If the worker starts before T3 Code, for example after a reboot, Linear shows the `t3` agent as
  signed out and checks again within ten minutes.
- The worker keeps a copy of the model list; see [Models](#models).

</details>

## Roadmap and issues

Plans, bugs and ideas live in
[GitHub issues](https://github.com/Resnovas/T3-Code-Linear-Worker/issues), which stay in sync with
the project's Linear team. To ask for something or report a problem,
[open an issue](https://github.com/Resnovas/T3-Code-Linear-Worker/issues/new/choose). The
[releases](https://github.com/Resnovas/T3-Code-Linear-Worker/releases) list what has shipped.

## Built with

TypeScript and [Effect](https://effect.website), managed with pnpm. The tests replay message
sequences shaped like a real Linear worker's against a stand-in T3 that runs inside the test. The
repository follows the [Resnovas house rules](https://github.com/Resnovas/.github): its governance
files, checks and contribution policy are synced from there.

## Contributing

Read the [contributing guide](CONTRIBUTING.md) and the [AI contribution policy](AI_POLICY.md) before
opening a pull request. Commits need a Developer Certificate of Origin sign-off.

## Licence

[FCL-1.0-MIT](https://fcl.dev) (Fair Core License). You can use, change and share the code for any
purpose except offering it in a commercial product or service that competes with it. Each release
becomes available under the MIT licence two years after it is published. The full terms are in
[LICENSE](LICENSE).

## Not affiliated

This is an independent project. It is not made, endorsed or supported by Linear or by the makers of
T3 Code. Linear and T3 Code are the names of their owners' products, used here only to say what this
project works with.
