## Sessions

`src/acp/session.ts` runs a real session; `src/acp/agent.ts` routes the ACP messages to it. A session holds its own scope (the sign-in lives there), the T3 connection, the model list, the thread id, the selection, a lock so only one prompt runs at a time, and a `FiberSet` for the prompt fibers. Each step is bounded: 9 seconds for sign-in and models, 30 for opening the thread, the MCP client's 20 seconds per call.

Opening, in order (`openThread`):

1. Fail with one sentence when T3 offers no models, `T3_LINEAR_RUNTIME_MODE` is not one of T3's four modes, or the folder cannot be resolved.
2. Resolve the folder: real path, `git rev-parse --git-common-dir` and `--show-toplevel`. A common folder named `.git` makes its parent the project root; a folder outside git is its own root.
3. Find the T3 project whose `workspaceRoot` has the same real path (case ignored on Windows and macOS), preferring one that is not archived, or create `Linear: <folder>`. If the create is refused because the folder is already registered, list again.
4. Strategy `root` when the worktree is the main checkout, else `existing_worktree` with the worktree path.
5. Reuse a thread titled `PLACEHOLDER_TITLE` with no items and no run whose worktree matches, made at least a minute ago and not held by a session of this process, and mark the selection to be applied; else launch one with no message, the selection and the runtime mode. The age rule keeps a session in another process from taking a thread another just opened.

A prompt (`runPrompt`):

- `buildMessage` joins the blocks: the worker's first text block is its instructions, sent once per session after `INSTRUCTIONS_NOTE` (or dropped with `T3_LINEAR_INSTRUCTIONS=none`); leading `/name` skill lines are stripped from the user's text; non-text blocks become one sentence saying they were left out.
- A pending `set_config_option` is applied with `t3_thread_configure` just before the send. The dirty flag is cleared before the selection is read, so a change made during the call is applied next time. If T3 refuses, the flag is set again and the message is not sent: one sentence, then `end_turn`.
- The placeholder title is renamed once to the first line of the user's text.
- The cursor starts at the thread's last item, so earlier activity is not relayed. `t3_thread_send` (mode `queue`) gives the run id; the send and recording the run id are one uninterruptible step (`sendOnce`, run with `Effect.disconnect`), so a cancel never loses the run.
- The loop reads activity after the cursor (100 items a page), relays items of this run, then waits up to a second with `t3_thread_wait`. A cut text (over 20000 characters) is read whole with `itemId` and `textOffset` only where the relay needs it (`needsWholeText`): a message not yet sent whole, a to-do list, an MCP tool step not yet opened. The cursor stays before the first unfinished item, except a to-do list, which T3 keeps open for most of the run; an open to-do list is read again by its id each pass. A terminal status, or `idle`, ends the loop after one last read. Ten waits in a row with the run `waiting`, or `queued`/`preparing` while the thread is `waiting` or has pending requests, end the turn with a sentence.
- Every open tool step is closed before the answer: `completed` for a finished run, `failed` otherwise, also on an unexpected failure (`Effect.onExit`). A failed run sends "The T3 run failed: <reason>." first. Any other failure sends one sentence and answers `end_turn`. Nothing is sent after the answer.
- Notices, errors and bridge sentences go out with `sentence`: under the message id of the finished reply when nothing came after it, since the worker posts only the text after the last message id change or tool call; else under a new id.

`admitPrompt` records a prompt's cancel signal before its fiber starts, so a `session/cancel` read right after the prompt is not lost; a prompt cancelled while it waited for the lock answers `cancelled` without sending. On a cancel, the prompt waits for a send in flight, calls `t3_thread_interrupt` for the run (the wait and call bounded by 2 seconds together, the rest carrying on in the session's fibers), closes open tools as `failed` and answers `cancelled`. `session/close` and the end of input close the session scope, which interrupts the prompt fiber (it still answers `cancelled`) and revokes the token. The bridge's own close does not interrupt the T3 run; the worker sends `session/cancel` first when a turn is running.

Relay mapping, in `src/acp/relay.ts` (pure, keyed by item id because T3 rewrites an item in place as it grows):

| T3 item | `session/update` |
| --- | --- |
| `assistant_message` | `agent_message_chunk` with `messageId` set to the item id, only the new end of the text; status markers (`<!-- linear:status:... -->`) removed, and a marker still arriving held back |
| `reasoning` | one `agent_thought_chunk` "Thinking" per item |
| `command_execution`, `file_change`, `dynamic_tool`, `web_search`, `file_search`, `subagent`, `approval_request`, `user_input_request` | `tool_call` once (`in_progress`), a `tool_call_update` when the title becomes known (never from a cut text), and one closing update (`completed` or `failed`). A search's title and `rawInput` (`query` or `pattern`) come from the JSON text, also when cut |
| `todo_list` | `plan`, only when the steps change |
| `error`, `system_notice` | one sentence each, added to the finished reply when there is one; error texts are kept as the reason of a failed run |
| `user_message`, `proposed_plan`, `checkpoint` and anything else | nothing |
