# Sessions

This page explains what happens when Linear runs a session through this program, what you see in
each app, and what does not work yet.

A **session** is one conversation with an agent in Linear: you assign an issue to the `t3` agent, or
start an agent session and pick `t3`. A **thread** is T3 Code's name for one conversation with an
agent. This program runs each Linear session as one T3 thread.

## What happens

1. **The session starts.** Linear's local coding worker prepares a folder, usually a new worktree
   (a separate folder with its own branch), and starts this program there. This program signs in to
   T3 Code and reads its models.
2. **The project is found.** This program asks Git which repository the folder belongs to. It looks
   for the T3 project whose folder is that repository's main checkout. If there is none, it creates
   one named `Linear: <folder name>`. A folder outside Git becomes its own project.
3. **The thread is opened.** It opens a T3 thread in the worker's folder: in the project folder
   itself when the worker used your main checkout, or in the worktree otherwise. The thread is
   titled `Linear session (waiting for its first message)` until your first message arrives. If an
   earlier session left such a thread empty in the same folder at least a minute ago, it is used
   again instead of making another. A thread another open session holds is never used again.
4. **You send a message.** The thread is renamed after the first line of your message. If you chose
   a different model or effort in Linear, the thread is switched to it first. The message is sent to
   T3, and T3 starts a run.
5. **The work appears in Linear.** While T3 works, this program copies the run's activity to Linear
   about once a second: T3's replies, a thinking indicator, each tool step (a command, a file change,
   a search) and its to-do list as a plan. When the run ends, every open tool step is marked as done
   or failed, and Linear shows the turn as finished.

The thread is a normal T3 thread. You can open it in T3 Code, read everything and type into it.

## Runs started in T3

While a Linear session is open, this program also shows the runs that start in its T3 thread
without a Linear message: a message you type into the thread in T3 Code, a message another program
sends to it, or a scheduled task.

- **When it looks.** Between Linear turns it reads the thread about every 5 seconds, and about once a
  second while it shows a run. `T3_LINEAR_WATCH_SECONDS` sets the 5 seconds; `0` turns all of this
  off. A session the worker opens only to check the agent never looks.
- **Which runs.** A run counts as started in T3 when this program did not start it, by its run ID,
  whoever sent the message. Runs that were in the thread before the session opened are not shown.
  Activity is shown once: the Linear turns and these runs share one place in the thread.
- **What Linear shows.** Each run is its own turn in Linear, with no message from you. It opens with
  a step named "Running in T3 Code", then shows T3's work as for a Linear turn. The reply quotes the
  message that started the run, under "Message typed in T3 Code:" when you typed it in T3, or
  "Message sent to the T3 thread:" otherwise, then T3's answer. When the run ends, its open steps
  close, and the "Running in T3 Code" step is marked done, failed or stopped to match the run. Two
  runs one after another are two turns, in order.
- **During a Linear turn.** A run that starts in T3 while a Linear turn is going, such as a message
  you type in T3 at the same time, is shown inside that Linear turn: its steps, then its message
  quoted with T3's answer, among the turn's thinking steps. The reply Linear posts to your Linear
  message is the answer to that message. When T3 puts a Linear message with images into a run
  started in T3, as it does while that run is working, Stop in Linear leaves that run going.
- **Questions and approvals.** A run started in T3 never shows a form in Linear. When it waits for
  an answer or an approval for about ten seconds, the turn ends with "T3 Code is waiting for an
  approval or an answer in the T3 thread", and its open steps are marked failed; answer it in T3,
  and the rest of the run is shown next, with those steps again and their outcome.
- **Staying open.** While the "Running in T3 Code" step is open, the turn keeps the session busy.
  Once a run started in T3 stops to wait in T3, and no Linear turn is going, this program tells the
  worker it has work in the background, titled `T3 Code run in <thread title>`, so the worker does
  not close the session as idle while the run waits. The entry is cleared when the rest of the run
  is shown, when a Linear message arrives, on Stop and when the session closes. It is sent only when
  the worker says it handles background work.
- **Stop.** Pressing Stop in Linear during such a run does not interrupt it: the run keeps going in
  T3. Linear marks its open steps as failed and the "Running in T3 Code" step as stopped, and this
  program shows nothing more from the thread until your next Linear message. That message is then
  sent as usual, and what T3 did meanwhile is not shown. Stopping the background entry of a run
  that waits does the same.
- **When T3 stops answering.** The step is marked as failed, with a sentence saying the run may
  still be going in T3. Closing the session also closes the step.

## Questions from T3

When the T3 agent asks a question during a Linear turn, the question is shown in Linear as a form,
if the worker says it can show forms. Each question becomes one field: a list to pick from when T3
offers one choice from a set, or a text box otherwise. Your answer is sent to T3 and the run carries
on.

- **You dismiss the form.** The question stays in T3. The turn ends with a sentence asking you to
  answer it in T3 Code, with the thread's address when T3 gives an `https` one.
- **You answer in T3 first.** This program notices that the question is no longer waiting and stops
  waiting for the form. The form cannot be taken back, so it stays in Linear until the turn ends; an
  answer given there later is ignored.
- **The answer starts a new run.** Some T3 agents take an answer as a new message. This program
  follows the new run in the same Linear turn.
- **The worker cannot show forms.** The turn ends with the sentence asking you to answer in T3.

Approval requests, such as permission to run a command, cannot be answered from outside T3. The turn
ends with the waiting sentence, with the thread's address when T3 gives one.

## Images and files

Images you attach to a Linear message are uploaded to T3 and sent with the message. The worker
passes on at most 4 images with a message: GIF, JPEG, PNG or WebP, up to 5 MB each and 10 MB
together. It drops a larger image itself, without a sentence, and passes on no other files, so a file
attached in Linear does not reach T3.

This program also checks T3's own limits: 8 attachments with one message, images up to 10 MB and
files up to 50 MB. An attachment over them, of another type or unreadable is replaced by a sentence
in the message, such as:

`[An attachment was left out: the image is larger than T3 Code's limit of 10 MB.]`

When nothing else is left, nothing is sent and the turn says so. If an upload address expires, or
the upload connection breaks as T3 restarts, the upload is tried again, at most three times.

## When T3 restarts

If T3 Code restarts or stops accepting this program's sign-in during a session, this program reads
T3's address again, signs in again, revokes the old sign-in where T3 now runs, and carries on from
the same place in the thread, so nothing is shown twice. When T3 restarts on the same port and only
forgets the conversation, the conversation is opened again with the same sign-in. Only one session
signs in again at a time.

When the connection breaks after your message or an answer may have reached T3, it is not simply
sent again. For a message, this program reads the thread first and sends it again only when T3 did
not start a run for it. An answer sent twice is safe: T3 says it was already answered.

If T3 does not answer for about 60 seconds, counted from the first failed call, the turn ends with
"T3 Code stopped answering; the run may still be going in T3." The other calls of that turn, and
of other sessions waiting meanwhile, give up at once rather than each waiting again. Send another
message once T3 Code is running again.

## The worker's instructions

Linear's worker sends instructions with your first message. They mention Linear's own tools, which
the T3 agent does not have. By default this program sends them to T3 once, after your message and a
horizontal rule, with a line saying those tools are not connected. So the thread opens with what you
asked. To send only your own messages, set `T3_LINEAR_INSTRUCTIONS` to `none` in
the `env` of the `t3` agent in the worker's settings.

Lines at the start of your message that only name skills, such as `/review`, are removed. T3 has its
own skills.

Linear writes a mention of an issue, a person or a project as a tag, such as
`<issue id="..." label="RES-89" href="https://linear.app/..." />`. In the message T3 receives, a
mention becomes a link, `[RES-89](https://linear.app/...)`, and in the thread's title just its label,
`RES-89`. A long first line is cut at a space for the title, so it does not end mid-word.

## Stop, follow-ups and restarts

- **Stop.** Pressing Stop in Linear asks T3 to interrupt the run, also when you press it while the
  message is still on its way to T3. Linear shows the turn as stopped within 3 seconds, even if T3
  takes longer.
- **Follow-ups.** A message you send while T3 is working is queued in T3 and runs when the current
  turn ends.
- **Restarts.** The session ID that Linear keeps is the T3 thread's ID. After the worker or your
  computer restarts, the next message reconnects to the same thread, once T3 Code is running. If
  the thread was deleted in T3, Linear is told the session was not found.
- **Archived or moved threads.** If the thread was archived in T3, or works in another folder than
  the one the worker gives on reconnecting, this program does not unarchive or move it. It opens a
  new thread in the worker's folder, as for a new session, and Linear keeps the same session. The
  first reply to your next message says the session moved to a new T3 thread, and why. The new
  thread is recorded in `session-aliases.json` in this program's state folder, so later reconnects
  find it. If no folder was given, or the new thread cannot be opened, Linear is told the session
  was not found, with the reason, and starts a new session.

## What you might see in Linear

Each of these is one sentence from the agent, and the turn then ends. When T3 replied first, the
sentence is added under that reply, so you see both:

| Sentence starts with | What it means | What to do |
| --- | --- | --- |
| "The T3 run failed" | T3 reported the run as failed, with its reason when it gave one. | Read the reason, then send another message. |
| "The T3 run was stopped in T3 Code" | Someone stopped or rolled back the run in T3. | Send another message to carry on. |
| "T3 Code is waiting for an approval or an answer" | T3 asked for an approval, or a question the worker cannot show. | Answer it in T3, then send another message in Linear. For a run started in T3, the rest of the run shows in Linear by itself. |
| "T3 Code is still waiting for an answer to its question" | You dismissed T3's question in Linear. | Answer it in T3, then send another message in Linear. |
| "T3 Code stopped answering" | T3 did not come back within about 60 seconds. The run may still be going. | Start T3 Code, then send another message. |
| "This session moved to a new T3 thread" | The old thread was archived or works in another folder. | Nothing; carry on in the new thread. |
| "The message is queued in T3 Code behind a run that is waiting" | An earlier run in the thread waits for an answer in T3, so your message cannot start. | Answer it in T3; your message then runs there. |
| "The message was not sent, because T3 Code did not switch the thread" | T3 refused the model or effort you picked. | Pick another model, or change it in T3. |
| "T3 Code could not run this message" | T3 refused the message or stopped answering. | Check that T3 Code is running, then try again. |
| "The message was empty" | The message had no text or attachment this program can send. | Send it again with text. |
| "Nothing was sent to T3 Code" | Every attachment was left out and there was no text. | Read the reasons, then send it again. |

If T3 Code is not running when a session starts, Linear shows the `t3` agent as signed out.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `T3_LINEAR_RUNTIME_MODE` | `full-access` | T3's runtime mode for new threads: `approval-required`, `auto-accept-edits`, `auto` or `full-access`. Any other value stops the session with a sentence naming these. |
| `T3_LINEAR_INSTRUCTIONS` | `forward` | `none` sends only your messages; anything else forwards the worker's instructions once. |
| `T3_LINEAR_RECONNECT_SECONDS` | `60` | How long to keep trying to reach T3 again, from the first failed call, before the turn ends. Fractions are allowed; any value that is not a positive number means the default. |
| `T3_LINEAR_STATE_HOME` | `~/.t3-linear-worker` | The folder for this program's own state, such as `session-aliases.json`. |
| `T3_LINEAR_WATCH_SECONDS` | `5` | How often, in seconds, to look for runs started in T3 between Linear turns. Fractions are allowed; `0` turns it off; any other value that is not a number of zero or more means the default. |
| `T3_LINEAR_SETTLE_DONE` | on | `off` turns off settling done sessions' threads (see Done sessions). |

The runtime mode is `full-access` by default because T3's approval requests cannot be answered from
Linear. With another mode, a run that needs an approval waits in T3, and Linear shows the
waiting sentence above after about ten seconds.

## Done sessions

When you mark a session done in Linear, its T3 thread is settled the next time any session opens
(each new session or new turn runs the sweep). Linear's worker never tells this program that a
session is done: `session/close` only means the worker closed an idle agent, five minutes after
each turn. So the sweep reads what the worker leaves on this computer: its log
(`~/.local/state/linear/local-coding-worker.log`), where a checkout retired with the reason
`archived` marks a done session, and its database (`~/.linear/local-coding-worker/database/worker.db`),
which links that worktree to the session's T3 thread. Both are internal to Linear's worker; if
either is missing or changes, nothing is settled and sessions work as before. Settled sessions are
remembered in `settled-sessions.json` in the state folder.

Not synced, because neither Linear nor its worker offers a way: settling or snoozing in T3 does not
mark the Linear session done, and snoozing in Linear's Workbench has no state an agent can read.

## Known limits

- A follow-up sent while T3 is working waits for the current T3 turn to end.
- Linear shows T3's activity about a second after it happens.
- Threads run in `full-access` mode unless you set `T3_LINEAR_RUNTIME_MODE`.
- The Linear tools the worker gives its own agents (Linear's MCP tools) are not available inside T3.
- After Stop in Linear, T3-side activity is not shown in Linear until the next Linear message.
- Runs started in T3 are shown only while the Linear session is open. What T3 did while it was
  closed is not shown later.
- A message typed in T3 appears in Linear as quoted agent text, not as a message from you.
- T3's approval requests can only be answered in T3.
- A question form answered in T3 first stays open in Linear until the turn ends.
- A worker self-update or your computer going to sleep can stop the T3 run.
- When the worker closes a session while a Linear turn is running, it stops the turn first, which
  interrupts the T3 run. A T3 run that is not a Linear turn, such as one you started in T3, keeps
  going.

## What comes next

Plans and known bugs are tracked in
[GitHub issues](https://github.com/Resnovas/T3-Code-Linear-Worker/issues), which stay in sync with
the project's Linear team.
