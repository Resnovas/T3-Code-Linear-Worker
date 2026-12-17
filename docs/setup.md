# Set up the worker with setup

`t3-linear-worker setup` tells Linear's local coding worker how to start this program, and which of
your folders it may start sessions in. It writes the worker's settings file for you, after it shows
you every change and you say yes. It never changes T3 Code's settings.

Words used on this page:

- **T3 Code**: the desktop app that runs your coding agents. This program sends Linear's work to it.
- **The worker**: Linear's local coding worker, the program on your computer that starts agents for
  Linear sessions.
- **Settings file**: the worker's settings, in `~/.linear/local-coding-worker/config.json`. `~` is
  your home folder. The worker reads the file again whenever it changes, so you do not restart it.
- **Target**: the entry in the settings file that tells the worker how to start this program. Its
  name is `t3`, under `targets`.
- **Known checkouts**: the folders under `vcs.knownCheckouts` in the settings file. The worker only
  starts sessions in a folder that is listed there, or whose parent folder is.

## Run it

Open T3 Code, then run:

```shell
t3-linear-worker setup
```

In a terminal, setup shows the same banner and coloured status words as `doctor`; see
[doctor](doctor.md#run-it) for `NO_COLOR` and `FORCE_COLOR`.

Setup works in this order, and stops at the first problem without changing anything:

1. **Checks T3.** The same checks as `doctor`: T3 is running on a loopback address, the `t3` command
   is found, a sign-in works and its token is revoked afterwards, and T3's models and projects can be
   read. If one fails, setup prints the sentence `doctor` prints for it. The [doctor
   guide](doctor.md) lists the fixes.
2. **Warns about T3's worktree cleanup.** When T3's storage cleanup rules are on, T3 can remove the
   worktrees the worker creates for Linear sessions. Setup names the rules that are on. Keeping them
   on is your choice; setup never changes them.
3. **Works out the target.** The full path of the Node.js that runs setup, and the full path of this
   program's script. The worker starts agents without a shell, so a bare name such as `node` may not
   be found.
4. **Works out the folders.** Each T3 project folder that is a Git checkout (it has a `.git` folder or file) and that the known checkouts do not cover yet. Project folders that are not Git checkouts, such as a notes folder, are listed and left out.
5. **Shows the plan and asks once.** The answer defaults to no.
6. **Writes the file.** It reads the file again first. If something else changed it meanwhile, setup
   starts over once with the new contents, and gives up if it changes again.

## What you will see

On a computer where the worker already has a settings file, the output looks like this. Your paths
and process number differ.

```text
OK      T3 Code is running (process 4242).
OK      Its origin http://127.0.0.1:3773 is a loopback address.
OK      The t3 command is at /home/you/.t3/bin/t3.
OK      Signed in to T3 Code with a one-time pairing code.
OK      The sign-in token was revoked; T3 Code now refuses it.
OK      Linear would be offered 3 model entries (T3_LINEAR_MODELS=favorites).
WARNING T3 Code may remove worktrees that the worker creates for Linear sessions. Global rules that are on:
          remove worktrees when their branch is merged
INFO    Keeping these rules on is your choice. Turn them off in T3 Code's storage settings if Linear sessions should keep their worktrees.
INFO    Setup never changes T3 Code's settings.

Setup will change /home/you/.linear/local-coding-worker/config.json:
  Add the target t3 to targets:
    {
      "enabled": true,
      "backend": "acp",
      "executable": "/usr/bin/node",
      "args": [
        "/home/you/.local/share/pnpm/global/node_modules/@resnovas/t3-code-linear-worker/dist/bin.js"
      ]
    }
  Add 1 T3 project folders to vcs.knownCheckouts, so the worker can start sessions in them:
    /home/you/work/example
  Nothing else in the file changes. A copy of the file is saved next to it first.

? Make these changes? › (y/N)
```

After a yes:

```text
OK      Changed /home/you/.linear/local-coding-worker/config.json:
          added the target t3
          added 1 folders to vcs.knownCheckouts
INFO    The old file is saved as /home/you/.linear/local-coding-worker/config.json.bak-20261215T221917.640Z.
INFO    The worker applies the change without a restart.

Next steps:
  1. In Linear, start an agent session and pick the t3 agent and a model.
  2. Run `t3-linear-worker doctor` to check the setup.
  3. To undo, copy /home/you/.linear/local-coding-worker/config.json.bak-20261215T221917.640Z over /home/you/.linear/local-coding-worker/config.json.
```

Run setup again and it says the settings are already set up, and changes nothing.

## Options

| Option | What it does |
| --- | --- |
| `--yes`, `-y` | Makes the changes without asking. Use it in scripts. |
| `--dry-run` | Prints the plan and changes nothing. It still checks T3. |
| `--remove` | Removes the target instead, after the same question and backup. It leaves `vcs.knownCheckouts` alone, and does not need T3. |
| `--name <name>` | Uses another target name than `t3`: letters, digits, `-` and `_` only, with at least one letter or `-` or `_`. The worker's own agents, `claude`, `codex`, `opencode` and `antigravity`, cannot be used. `doctor` checks only a target named `t3`, so it does not check a target with another name. |

Setup asks only when it runs in a terminal. Without one, and without `--yes`, it prints the plan,
says to run it again with `--yes`, and exits with code 1.

## What setup changes, and what it keeps

- **The target.** A new target is added under `targets`. An existing one of the same name is
  replaced, and the plan lists every key that changes. Setup keeps the entry's `env`,
  `allowUntrustedRefs` and `setup`, which are yours. Keys a custom agent cannot have, such as
  `extends`, are removed, and the plan says so.
- **Known checkouts.** Each missing T3 project folder is added to the end of `vcs.knownCheckouts`,
  as a full path. A folder already listed in another form, such as with `~` or a trailing slash, is
  not added again. On Windows and macOS, folders are compared without regard to case. The worker
  accepts at most 200 entries, so setup adds only as many as fit and lists the folders it left out.
- **Everything else** stays as it was, in the same order. The file is written with two-space
  indentation and a closing newline. A few spellings cannot survive this: keys made only of digits
  move to the front of their object, a key given twice keeps only its last value, and numbers such
  as `1.0` or escapes such as `\u00e9` are written plainly. When your file has any of these, the
  plan warns you before it asks.
- **A settings file that is a link**, as dotfile managers make, stays a link. Setup writes the file
  the link points to.
- **No settings file yet.** Setup creates it with only the target and the folders, readable by you
  alone.
- **A file that is not valid JSON**, or whose `targets` or `vcs` has another shape, is left alone.
  Setup says what is wrong, and you fix or move the file first.

## Backups and undoing

Before it writes, setup saves the file as it read it to `config.json.bak-<UTC time>` in the same
folder, with the same permissions. Then it writes the new file beside it and moves it into place in
one step, so the worker never reads half a file. Just before that step it reads the file once more;
if another program, such as the worker, changed it, setup removes the backup and starts over.

To undo a change, copy the backup over `config.json`. When setup created the file, delete
`config.json` instead. The worker picks up either without a restart.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Setup made the changes, found nothing to change, or printed a dry run. |
| `1` | Setup changed nothing: a check failed, the file could not be changed safely, you answered no, or there was no terminal to ask in. |

## Common problems

| You see | Why | Fix |
| --- | --- | --- |
| `FAIL T3 Code is not running ...` and other T3 failures | Setup needs T3 to read your projects. | Open T3 Code. The [doctor guide](doctor.md) lists every failure and its fix. |
| `FAIL ... is not valid JSON. Fix the file, or move it away, then run setup again.` | The settings file was edited by hand and has a mistake. | Fix the mistake, or rename the file so setup creates a new one. |
| `FAIL Setup asks before it changes anything, and this is not a terminal ...` | Setup ran from a script or with its input redirected. | Run it in a terminal, or add `--yes`. |
| `FAIL ... changed again while setup was waiting, so setup gave up.` | Another program, such as the worker, kept changing the file. | Run setup again. |
| `FAIL The target name ... belongs to one of the worker's built-in agents` | `--name` named one of the worker's own agents. | Choose another name. |
