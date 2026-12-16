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

## The worker's instructions

Linear's worker sends instructions with your first message. They mention Linear's own tools, which
the T3 agent does not have. By default this program sends them to T3 once, with a line saying those
tools are not connected. To send only your own messages, set `T3_LINEAR_INSTRUCTIONS` to `none` in
the `env` of the `t3` agent in the worker's settings.

Lines at the start of your message that only name skills, such as `/review`, are removed. T3 has its
own skills.

## Stop, follow-ups and restarts

- **Stop.** Pressing Stop in Linear asks T3 to interrupt the run, also when you press it while the
  message is still on its way to T3. Linear shows the turn as stopped within 3 seconds, even if T3
  takes longer.
- **Follow-ups.** A message you send while T3 is working is queued in T3 and runs when the current
  turn ends.
- **Restarts.** The session ID that Linear keeps is the T3 thread's ID. After the worker or your
  computer restarts, the next message reconnects to the same thread, once T3 Code is running. If
  the thread was deleted in T3, Linear is told the session was not found.

## What you might see in Linear

Each of these is one sentence from the agent, and the turn then ends. When T3 replied first, the
sentence is added under that reply, so you see both:

| Sentence starts with | What it means | What to do |
| --- | --- | --- |
| "The T3 run failed" | T3 reported the run as failed, with its reason when it gave one. | Read the reason, then send another message. |
| "The T3 run was stopped in T3 Code" | Someone stopped or rolled back the run in T3. | Send another message to carry on. |
| "T3 Code is waiting for an approval or an answer" | T3 asked a question that only T3 can answer. | Answer it in T3, then send another message in Linear. |
| "The message is queued in T3 Code behind a run that is waiting" | An earlier run in the thread waits for an answer in T3, so your message cannot start. | Answer it in T3; your message then runs there. |
| "The message was not sent, because T3 Code did not switch the thread" | T3 refused the model or effort you picked. | Pick another model, or change it in T3. |
| "T3 Code could not run this message" | T3 refused the message or stopped answering. | Check that T3 Code is running, then try again. |
| "The message was empty" | The message had no text this program can send. | Send it again with text. |

If T3 Code is not running when a session starts, Linear shows the `t3` agent as signed out.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `T3_LINEAR_RUNTIME_MODE` | `full-access` | T3's runtime mode for new threads: `approval-required`, `auto-accept-edits`, `auto` or `full-access`. Any other value stops the session with a sentence naming these. |
| `T3_LINEAR_INSTRUCTIONS` | `forward` | `none` sends only your messages; anything else forwards the worker's instructions once. |

The runtime mode is `full-access` by default because T3's approval requests cannot be answered from
Linear yet. With another mode, a run that needs an approval waits in T3, and Linear shows the
waiting sentence above after about ten seconds.

## Known limits

- A follow-up sent while T3 is working waits for the current T3 turn to end.
- Linear shows T3's activity about a second after it happens.
- Threads run in `full-access` mode unless you set `T3_LINEAR_RUNTIME_MODE`.
- The Linear tools the worker gives its own agents (Linear's MCP tools) are not available inside T3.
- After you press Stop in Linear, activity in T3 is not shown in Linear until your next Linear message.
- A worker self-update or your computer going to sleep can stop the T3 run.
- When the worker closes a session while a Linear turn is running, it stops the turn first, which
  interrupts the T3 run. A T3 run that is not a Linear turn, such as one you started in T3, keeps
  going.

## Not built yet

These are planned for later steps:

- Images and other attachments. An attachment is replaced by a sentence saying it was left out.
- Passing T3's questions and approval requests to Linear.
- Signing in again when T3 restarts or refuses the sign-in partway through a session.
- Following a thread that was moved or whose worktree was removed, beyond reporting that the session
  was not found.
- Showing turns you start by typing in T3.
- Keeping the session open while T3 works in the background.
- A published package.
