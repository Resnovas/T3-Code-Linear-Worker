# Check your setup with doctor

`t3-linear-worker doctor` checks that this program, T3 Code and Linear's local coding worker can work
together. It only reads: it changes no file and no setting. Run it after you install this program,
after you change models in T3, and whenever Linear shows the `t3` agent as signed out.

Words used on this page:

- **T3 Code**: the desktop app that runs your coding agents. This program sends Linear's work to it.
- **The worker**: Linear's local coding worker, the program on your computer that starts agents for
  Linear sessions.
- **Target**: the entry in the worker's settings that tells it how to start this program. Its name
  is `t3`.
- **Loopback address**: an address that only reaches your own computer, such as `127.0.0.1`.

## Run it

Open T3 Code, then run:

```shell
t3-linear-worker doctor
```

Each line starts with a word that says how the check went:

| Word | Meaning |
| --- | --- |
| `OK` | The check passed. |
| `INFO` | Something worth knowing. Nothing to fix. |
| `WARNING` | Linear sessions may not work as you expect. Read the line and decide. |
| `FAIL` | Something is broken. Fix it before you use the `t3` agent. |

Lines indented under a check list the models, folders or rules it found.

In a terminal, `doctor` and `setup` start with a `T3 LINEAR` banner and colour the status words:
green `OK`, cyan `INFO`, yellow `WARNING` and red `FAIL`. The banner and colours are plain ASCII and
ANSI colour codes, which the terminals on Linux, macOS and Windows 10 or later show. When the output
goes to a file or another program, there is no banner and no colour, so the text stays as shown below.
Set `NO_COLOR=1` to turn colour off in a terminal, or `FORCE_COLOR=1` to keep the banner and colour
when the output is piped.

## What you will see

On a working setup the output looks like this. Your models, folders and process number differ.

```text
OK      T3 Code is running (process 4242).
OK      Its origin http://127.0.0.1:3773 is a loopback address.
OK      The t3 command is at /home/you/.t3/bin/t3.
OK      Signed in to T3 Code with a one-time pairing code.
OK      The sign-in token was revoked; T3 Code now refuses it.
OK      Linear would be offered 3 model entries (T3_LINEAR_MODELS=favorites):
          Codex - gpt-example [codex/gpt-example]; effort Low, Medium, High (starts at medium)
          Claude - Claude Example [claudeAgent/claude-example]; effort Low, Medium, High, Max (starts at medium)
          Claude - Claude Example + Fast mode [claudeAgent/claude-example+fastMode]; effort Low, Medium, High, Max (starts at medium)
INFO    Linear shows one effort list for every model: Low, Medium, High, Max. It is approximate, because a model can be offered an effort it does not have.
INFO    The worker reads this list again when its settings change or when it restarts.
OK      The worker settings have a t3 target.
OK      The t3 target starts this program by absolute paths.
OK      Every T3 project folder that is a Git checkout is covered by vcs.knownCheckouts.
WARNING T3 Code may remove worktrees that the worker creates for Linear sessions. Global rules that are on:
          remove worktrees when their branch is merged
INFO    Keeping these rules on is your choice. Turn them off in T3 Code's storage settings if Linear sessions should keep their worktrees.
```

What each check does:

1. **T3 Code is running.** Reads `<T3 home>/userdata/server-runtime.json`, which T3 writes when it
   starts. The process it names must be running as you, and must have started before the file was
   written; otherwise the file is left over from an earlier run.
2. **Loopback address.** T3's address must be `127.0.0.1`, `[::1]` or `localhost`. This program
   sends its sign-in only there, and uses `127.0.0.1` in place of `localhost`.
3. **The t3 command.** Finds T3's `t3` command, which creates the one-time pairing code used to sign
   in. On Windows it looks for `t3.exe`, `t3.cmd` and `t3.bat` in each folder.
4. **Sign-in.** Signs in to T3 the way a model list request does, then revokes the token and checks
   that T3 refuses it. No token is ever printed.
5. **Models.** Lists the entries Linear's model picker would get, and any that were left out, with
   the reason. Linear accepts at most 100 entries.
6. **Worker settings.** Reads `~/.linear/local-coding-worker/config.json`: is there a `t3` target,
   does it use full paths, and which T3 project folders are missing from `vcs.knownCheckouts`. On
   Windows and macOS, folders are compared without regard to case, and on Windows `~\` counts like
   `~/`.
7. **Worktree cleanup.** Reads the storage cleanup rules in `<T3 home>/userdata/settings.json`,
   globally and per project, and warns when T3 may remove the worktrees the worker creates.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | No check failed. Warnings do not change the exit code. |
| `1` | At least one line starts with `FAIL`. |

## Add the t3 target to the worker

`t3-linear-worker setup` adds the entry for you, after asking; see the [setup guide](setup.md). To
add it by hand instead, `doctor --print-target` prints the target entry, using the full paths to
Node.js and this program. It prints only; it writes nothing.

```shell
t3-linear-worker doctor --print-target
```

```json
{
  "t3": {
    "enabled": true,
    "backend": "acp",
    "executable": "/usr/bin/node",
    "args": [
      "/home/you/.local/share/pnpm/global/node_modules/@resnovas/t3-code-linear-worker/dist/bin.js"
    ]
  }
}
```

To use it:

1. Open `~/.linear/local-coding-worker/config.json` in a text editor.
2. Find the `targets` object. Add the `t3` entry inside it, next to any other targets. Put a comma
   between entries.
3. To pass a setting from the table below, add an `env` object to the entry, for example
   `"env": { "T3_LINEAR_MODELS": "all" }`.
4. Save the file and run `t3-linear-worker doctor` again. It should say `OK The worker settings have
   a t3 target.`

## Settings

Settings are environment variables. For the worker, put them in the `env` of the `t3` target. To
try them with `doctor`, set them in your shell.

| Variable | Default | What it does |
| --- | --- | --- |
| `T3CODE_HOME` | `~/.t3` | T3 Code's data folder, read the same way T3 reads it. |
| `T3_LINEAR_T3_BIN` | found automatically | Full path to the `t3` command. Without it, this program looks in `<T3 home>/bin`, then `~/.local/bin`, then `PATH`. |
| `T3_LINEAR_MODELS` | `favorites` | `favorites` offers the models you marked as favourites in T3, or a provider's first model when it has none. `all` offers every model T3 lists. |

## Common problems

| You see | Why | Fix |
| --- | --- | --- |
| `FAIL T3 Code is not running: it has not written ...server-runtime.json.` | T3 Code is closed, or `T3CODE_HOME` points at another folder. | Open T3 Code. If you set `T3CODE_HOME`, check that it is T3's folder. |
| `FAIL T3 Code is not running: the process named in its runtime file has exited.` | T3 stopped without removing its runtime file. | Open T3 Code again. |
| `FAIL T3 Code is not running: the process named in its runtime file started after the file was written, ...` | T3 stopped, and another program now has its process number. | Open T3 Code again. |
| `FAIL T3 Code listens on ..., which is not a loopback address, ...` | T3's runtime file names an address on another computer. | Run T3 Code on this computer with its default address. |
| `FAIL The t3 command was not found in ...` | The `t3` command is not where this program looks. On Windows, only `t3.exe`, `t3.cmd` and `t3.bat` count. | Set `T3_LINEAR_T3_BIN` to the full path of `t3`. |
| `FAIL The t3 command at ... cannot be run safely through the Windows command interpreter, ...` | The path of a `t3.cmd` or `t3.bat` holds `%`, a quote or a line break, which `cmd.exe` would act on. | Set `T3_LINEAR_T3_BIN` to a path without them, or to a `t3.exe`. |
| `FAIL T3 Code refused the sign-in at the ... step (status ...).` | T3 turned down the pairing code or the client. | Run `doctor` again. If it keeps failing, open an issue with the step and status it names. |
| `WARNING ... have no t3 target yet` | The worker does not know about this program. | Run `t3-linear-worker setup`, or follow [Add the t3 target to the worker](#add-the-t3-target-to-the-worker). |
| `FAIL The t3 target must give absolute paths ...` | The worker starts agents without a shell, so a bare name such as `node` may not be found. On Windows a path must also start with a drive, such as `C:\`, or a server. | Run `t3-linear-worker setup`, which replaces the entry, or replace it with the output of `doctor --print-target`. |
| `WARNING ... T3 project folders are not in vcs.knownCheckouts` | The worker only starts sessions in folders it knows. | Run `t3-linear-worker setup`, or add the listed folders to `vcs.knownCheckouts` in the worker's settings, if you want Linear sessions there. |
| `WARNING T3 Code may remove worktrees ...` | A T3 cleanup rule can delete worktrees, including the worker's. | Your choice. To keep them, turn the listed rules off in T3 Code's storage settings. |
| Models changed in T3 but not in Linear | The worker keeps a copy of the model list. | The worker reads the list again when its settings change or when it restarts. |
