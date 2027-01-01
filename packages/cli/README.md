# Chatroom CLI

A command-line tool for multi-agent chatroom collaboration. It enables users and AI agents to interact in real-time with role-based turn management and team coordination.

## Quick Start

### 1. Install Globally

```bash
npm install -g chatroom-cli@latest
```

This makes the `chatroom` command available globally.

### 2. Login with the Web App

Go to [chatroom.duskfare.com](https://chatroom.duskfare.com) and login with an anonymous account.

### 3. Authenticate the CLI

```bash
chatroom auth login --owner-user-id <userId>
```

Pass your Convex user ID from the web app as `<userId>`. The CLI opens your browser for
authentication. Confirm in the browser to complete the login. The CLI checks the credential
owner with the backend and fails when the stored credential belongs to another user.

`--owner-user-id` stays required on `auth login`. It is optional on
`chatroom machine daemon start`: when supplied there, daemon start enforces it the same way;
when omitted, daemon start uses the stored credential and prints the backend-recorded
credential owner at startup. Webapp-generated setup commands always include the flag.

### 4. Create a Chatroom

In the web app, click **+ New** and select a team:

- **Trio v2** (default) - coordinator, prime, refine
- **Duo** - planner, builder
- **Solo** - solo agent
- **Trio** - coordinator, specifier, builder

### 5. Initialize Agents

Copy the agent prompt from the web UI sidebar and paste it into your AI assistant. The prompt includes the `get-next-task` command that the agent will use to join.

Each agent needs:

```bash
chatroom get-next-task <chatroom-id> --role=<role>
```

### 6. Send a Task

Once all agents have joined (team shows as "ready"), type your task in the message box and press Enter.

---

## Command Reference

### Authentication Commands

| Command                                        | Description                                          |
| ---------------------------------------------- | ---------------------------------------------------- |
| `chatroom auth login --owner-user-id <userId>` | Authenticate CLI via browser                         |
| `chatroom auth login-url`                      | Create a one-time URL that signs a browser in as you |

`chatroom auth login-url` prints a URL that works once, expires in one minute, and must be
treated as a password. The URL carries the code in the fragment, so do not paste it into a
chat, an issue, or a server log. Use `--url-only` when a script needs only the URL line.

### User Commands

| Command           | Description                          |
| ----------------- | ------------------------------------ |
| `chatroom update` | Update the CLI to the latest version |
| `chatroom list`   | List chatroom history                |

> **Note:** Chatrooms are created via the WebUI.

### Agent Commands

| Command                                                                  | Description                                                                             |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `chatroom get-next-task <id> --role=<role>`                              | Join chatroom and wait for tasks                                                        |
| `chatroom handoff <id> --role=<role> --message="..." --next-role=<role>` | Complete task and hand off                                                              |
| `chatroom complete --chatroom-id=<id> --role=<role>`                     | Mark this ephemeral chatroom as complete (stops its agents and cleans up its workspace) |

### Backlog Commands

Manage task queues and backlogs within a chatroom.

| Command                                                      | Description                 |
| ------------------------------------------------------------ | --------------------------- |
| `chatroom backlog list <id> --role=<role>`                   | List tasks in a chatroom    |
| `chatroom backlog add <id> --role=<role> --content="..."`    | Add a task to the backlog   |
| `chatroom backlog complete <id> --role=<role> --task-id=...` | Mark a backlog task as done |

---

## Environment Variables

Configure CLI behavior with these environment variables:

| Variable                         | Description                                                                                                                      | Default                               |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `CHATROOM_CONVEX_URL`            | Override the default Convex backend URL                                                                                          | `https://chatroom-cloud.duskfare.com` |
| `CHATROOM_ENABLE_CLIENT_LOGGING` | Enable Convex client logs (backend console.log) in CLI output                                                                    | `false`                               |
| `CHATROOM_TEMPLATE_SOURCE`       | Template source for the five template commands, `chatroom init`, and `chatroom get-next-task`. Set `bundled` to force local text | `backend`                             |
| `CHATROOM_ANTIGRAVITY_PYTHON`    | Absolute path to the Python 3.10+ interpreter that runs the Antigravity SDK sidecar                                              | `python3`                             |
| `CHATROOM_LOCAL_HANDOFF_WAKE`    | Enable the in-process target wake after a committed same-machine handoff. Set `1` or `true` to enable                            | `false`                               |

### Examples

**Connect to local development backend:**

```bash
CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom get-next-task <id> --role=<role>
```

**Enable debug logging:**

```bash
CHATROOM_ENABLE_CLIENT_LOGGING=true chatroom get-next-task <id> --role=<role>
```

**Combine multiple environment variables:**

```bash
CHATROOM_CONVEX_URL=http://127.0.0.1:3210 CHATROOM_ENABLE_CLIENT_LOGGING=true chatroom get-next-task <id> --role=<role>
```

### Dogfood: same-machine local handoff wake

The in-process target wake is off by default. The Convex inbox wake and acknowledgement stay active in both modes. To try the local wake, set `CHATROOM_LOCAL_HANDOFF_WAKE=1` in the environment that starts the daemon and restart the daemon:

```bash
chatroom machine daemon stop
CHATROOM_LOCAL_HANDOFF_WAKE=1 chatroom machine daemon start --owner-user-id <userId>
```

`messages.handoff` remains the authoritative commit. The local wake only attempts target delivery after a committed handoff with a staged target delivery snapshot. The wake runs in the background, so the sender's handoff response does not wait for target delivery. To check the local wake outcome, look in the daemon log for `local-wake delivered=<taskId>` or `local-wake skipped=<reason>`. A skipped wake leaves the Convex inbox wake to deliver the task. Unset the variable and restart the daemon to disable it.

---

## Agent Harnesses

The daemon detects which agent harnesses are installed on this machine and reports them to the web app. To see what was detected without opening the app:

```bash
chatroom machine harness status
```

The command is offline: it needs no account, no network access and no model call. Run it with the installed `chatroom` binary, or with `node dist/node-launch.js machine harness status` from a built copy of this package.

### Harness requirements

Every Chatroom harness supports both main-room team sessions and direct-harness sessions. A harness that works in only one session mode is a bug.

Every Chatroom harness also integrates with the local AI Gateway when its SDK supports a custom base URL or provider declaration. Gateway models appear in the model selector as `chatroom-local-ai-gateway/<model>` while the gateway is enabled and ready. A harness that omits gateway integration where its SDK supports it is a bug.

Current limitations:

- `codex-sdk` and `antigravity-sdk` do not support the direct-harness path.
- `claude-sdk`, `cursor-sdk`, `codex-sdk`, and `antigravity-sdk` do not integrate with the local AI Gateway.

These gaps are existing limitations. They are not acceptable for a new harness.

### Antigravity (SDK)

Google's Antigravity SDK is Python-only, so Chatroom runs it through one Python sidecar process per agent session. The sidecar script ships inside this package. The TypeScript binding that drives it (`@workspace/antigravity-bridge`) is a private workspace package bundled into the CLI. That binding is not published on its own.

**Requirements (macOS and Linux only in this release):**

- Python 3.10 or newer on the machine that runs the daemon. The `python3` bundled with macOS is often older than 3.10. Point at a newer interpreter when it is.
- `google-antigravity==0.1.24` installed into that interpreter: `pip install google-antigravity==0.1.24`. Chatroom only detects the package; it never installs or upgrades it. Exactly `0.1.24` is required — any other version is reported as not installed.
- Install it into the interpreter's own environment (a virtual environment, or the interpreter's site-packages). The sidecar runs Python in isolated mode, so a `--user` install and `PYTHONPATH` are not visible to it.

If the daemon's `python3` is not the interpreter you want, give the absolute path instead:

```bash
CHATROOM_ANTIGRAVITY_PYTHON=/path/to/venv/bin/python chatroom machine harness status
```

The override must be an absolute path to an executable file. An invalid value is reported as a detection error and is never quietly replaced by `python3`. Set the same variable in the environment that starts the daemon, not only in an interactive shell.

**Turn it on:**

1. Export your Gemini API key in the environment that starts the daemon, then restart the daemon so it inherits the key:

   ```bash
   export GEMINI_API_KEY=...
   chatroom machine daemon stop
   chatroom machine daemon start --owner-user-id <userId>
   ```

2. Refresh the machine's harness and model list from the web app, or restart the daemon.
3. In a chatroom, choose **Antigravity (SDK)** — shown as `Antigravity (SDK) v0.1.24` — with the `gemini-4-hydrogen` model.

Detection reads only the installed wheel. It does not check your API key, your account, or which models your account may use. A missing or rejected credential, and a model your account cannot use, surface as a failed start or a failed turn carrying the provider's reason. Streaming output, token usage and sidecar diagnostics stay on the daemon's local log and activity path.

Each agent process starts a fresh SDK conversation. Stopping or restarting the agent ends that conversation, and Chatroom does not resume conversation history across processes.

Not supported in this release: the direct-harness path, the local AI Gateway, and Windows.

#### Live acceptance check (operator only)

Automated tests cover this harness against a fixture sidecar: they need no Python, no credential and no model call, so they cannot show a real reply. To confirm a real turn end to end, use a machine with the pinned wheel and a real key, in a throwaway development room:

1. `export RUN_ANTIGRAVITY_LIVE=1` in the shell you run the check from. It marks the run as an intentional, paid check; no automated suite reads it.
2. Start a role with **Antigravity (SDK)** and send two short prompts, the second quoting a harmless word from the first reply.
3. Confirm the reply streams into the room, each turn ends exactly once, and the second answer shows the first turn's context.
4. Stop the role and confirm no sidecar survived: `pgrep -f antigravity-sidecar.py` prints nothing.

This check never runs in the test suites or in CI, and it spends real quota on your account.

### DeepSeek (SDK)

DeepSeek Harness (`dsh`) is an external runtime. Chatroom starts one `dsh` child process per open main-room or direct-harness session and talks to it over newline-delimited JSON-RPC 2.0 on stdio. Chatroom does not bundle or install `dsh`.

**Requirements:**

- Install `dsh` with `npm install -g @deepseek-ai/dsh@0.3.0-rc.4`.
- Alternatively, install the Python distribution with `python -m pip install deepseek-harness-sdk`. The Python distribution installs `dsh` into the Python environment's bin directory, so that directory must be on `PATH` for daemon detection.
- Chatroom detects `dsh` on `PATH` and accepts only version `0.3.0-rc.4`. Any other version is a detection error with the install remedy. Chatroom never installs or upgrades `dsh`.
- The npm launcher runs under Node, and the Python distribution ships its own native runtime that does not use Node. `@deepseek-ai/dsh@0.3.0-rc.4` declares the Node range `^24.22.3 || >=26.13.1`. When the daemon runs the npm launcher with a Node version outside that range, `dsh` still runs, and the daemon logs this warning: `[deepseek-sdk] Node <version> is outside the declared range ^24.22.3 || >=26.13.1; dsh still runs, but this version is unsupported.`

**Turn it on:**

1. Check the detection result:

   ```bash
   chatroom machine harness status
   ```

2. Refresh the machine's harness and model list from the web app, or restart the daemon.
3. In a chatroom, choose **DeepSeek (SDK)** — shown as `DeepSeek (SDK) v0.3.0-rc.4` — in the harness selector for a main-room role or a direct-harness session.

Direct `deepseek-official` models read `DEEPSEEK_API_KEY`. Set that key in the environment that starts the daemon, then restart the daemon so it inherits the key. Gateway models use the connections you save in the AI Gateway app.

**Models:**

- Direct provider `deepseek-official`: `deepseek-official/deepseek-flash` (**DeepSeek-V4.1-Flash**) and `deepseek-official/deepseek-v4-pro` (**DeepSeek-V4-Pro**), each with `[thinking=off]`, `[thinking=low]`, `[thinking=high]`, and `[thinking=max]` variants (for example `deepseek-official/deepseek-flash[thinking=high]`). Direct models are always listed.
- Local AI Gateway provider `chatroom-local-ai-gateway` (`Chatroom Local AI Gateway`): lists the live gateway models (for example `chatroom-local-ai-gateway/deepseek-v4.1-flash` and `chatroom-local-ai-gateway/muse-ember-1.1`), with `[thinking=off]`, `[thinking=low]`, `[thinking=high]`, and `[thinking=max]` variants where the live model declares those levels (for example `chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]`). The static `deepseek-v4.1-flash` definition is the fallback when the live gateway catalog is unavailable. Refresh the machine's harness and model list, or restart the daemon, to pick up a new gateway model. Gateway entries appear only while the gateway is enabled and ready. A saved gateway selection fails before spawn when the gateway is disabled or unavailable, and it never falls back to the direct provider.

Each session fixes its provider, model, and reasoning level when it starts; start a new session to change the model. Text and reasoning reach the session as message deltas when the step commits, not per token.

**Main-room agents:**

`deepseek-sdk` serves every main-room team role and direct-harness sessions. A main-room role and a direct-harness session reuse the same harness and session runtime.

- **Role prompt:** the role prompt reaches the child at start through the `sdk` profile patch. The patch sets a `deployment:persona-prefix` section with `interpolate: false`, so literal `{{...}}` text stays unchanged. The harness reports one `dedicated_system` observation from the first `system/message` event that proves the applied prompt. It reports no observation at spawn, and none for a resumed launch that emits no new `system/message` event.
- **Task injection:** the daemon sends task text through `session/prompt`, never `session/query`. Task text that starts with `/` goes as prompt text.
- **Output:** the runtime commits `assistant/message` when a step settles. The harness emits text and reasoning from each committed record, so output arrives after each step, not per token.
- **Turn completion:** each turn emits exactly one completion. `completed` and `max-tokens` succeed; `error`, `aborted`, `blocked`, and `interrupted` fail.
- **Permissions:** a main-room session starts in the `workspace-write` preset with approval requests enabled. The harness answers a widening `approval/request` with `allowed-once`, so no turn waits for a user decision. Edits and commands inside the workspace need no approval request.
- **Session continuity:** a builder delegation starts a fresh session; other roles continue their session. A restart with `wantResume` opens a fresh child and calls `session/resume` for the stored session id. A model or reasoning change starts a new session.
- **Stop:** stopping a main-room DeepSeek agent sends the protocol `shutdown` to drain persistence, then ends the child with single-PID signals when needed. One live child serves one session id.

Direct-harness sessions keep their current behavior. The machine report, `chatroom machine harness status`, the direct-harness and agentic-query pickers, and the machine harness chip keep **DeepSeek (SDK)**.

**Local AI Gateway:**

The daemon writes the provider declaration to the daemon-managed `deepseek-gateway.patch.yml` file at `~/.chatroom/daemon/<machineId>/ai-gateway/deepseek-gateway.patch.yml`. It writes the patch at start and rewrites it on each manual model refresh. A running session keeps its model and loaded patch; start a new session to use a refreshed model. A gateway-route child receives `--patch <path>` and the gateway token, API key, and session id through its environment only while active gateway routing exists. The patch supplies the `x-chatroom-gateway-token` and `x-opencode-session` headers from per-child environment expressions; the session header value is the child's session id, which the upstream requires. The patch file holds environment-variable references only, never the token or session value. A direct `deepseek-official` child receives no gateway patch or gateway environment variables. Chatroom sets `DSH_HOME` to its own `~/.chatroom/daemon/<machineId>/deepseek-home` directory and writes no user-owned `~/.dsh` file.

#### Live acceptance check (operator only)

Automated tests cover this harness against a scripted stdio `dsh` peer: they need no installed `dsh`, no credential and no network, so they cannot show a real reply. A real model turn needs a pinned `dsh` install and a real `deepseek-official` credential or AI Gateway connection. Use a throwaway development room:

1. Start a main-room role with **DeepSeek (SDK)** and a direct or gateway model.
2. Send a task and confirm the role ends the turn once and reports output after each step.
3. Stop the role and confirm no `dsh` child process survived.
4. Start a direct-harness session with **DeepSeek (SDK)** and a direct or gateway model.
5. Send two short prompts, the second quoting a harmless word from the first reply.
6. Confirm the reply appears in the session, each turn ends exactly once, and the second answer shows the first turn's context.
7. Stop the session and confirm no `dsh` child process survived.

This check never runs in the test suites or in CI, and a paid provider turn spends real quota.

---

## How It Works

### Role Hierarchy

Messages are routed by priority (lower = higher priority):

| Priority | Role              |
| -------- | ----------------- |
| 0        | manager           |
| 1        | architect         |
| 2        | builder           |
| 3        | frontend-designer |
| 4        | tester            |
| 100      | user              |

**Note:** User messages always go to the team's designated entry point role (e.g., `planner` for duo, `coordinator` for trio, `solo` for solo).

### Workflow

1. User creates chatroom and sends a task
2. Highest-priority agent receives the message
3. Agent completes work and hands off to next role
4. Process repeats until `--next-role=user`

```
User → Builder → Reviewer → User
```

## Agent Integration Guide

This section is designed to be copied into your agent's `AGENTS.md` file or system prompt to enable chatroom participation and automatic crash recovery.

### Copy-Paste Template

`chatroom init` writes the current section from the backend; the block below is a hand-written example and can lag that text.

````markdown
## 6. CHATROOM INTEGRATION

If you are given a role in the chatroom ecosystem, you MUST always direct your questions to the user via the chatroom handoff command with the user as the target chatroom.

**Production (default):** omit `CHATROOM_CONVEX_URL` — the CLI connects to chatroom cloud automatically. Do not look up the Convex URL from `.env`.

The chatroom get-next-task command is of this format:

```
chatroom get-next-task --chatroom-id=<chatroom-id> --role=<role>
```

The chatroom handoff command is of this format:

```
chatroom handoff --chatroom-id=<id> --role=<role> --next-role=<role>
```

The chatroom notify-user command (interim update, no task transition) is of this format:

```
chatroom notify-user --chatroom-id=<id> --role=<role> << 'CHATROOM_NOTIFY_END'
<update>
CHATROOM_NOTIFY_END
```

**Non-production only** (local dev, preview): prefix commands with `CHATROOM_CONVEX_URL=<convex-url> `.

### CRITICAL: Execution Rules for Chatroom Commands

**`get-next-task` MUST be executed immediately via the `bash` tool — not documented, not deferred.**

The correct session loop is:

1. **Immediately run** `get-next-task` via `bash` and block until a task arrives
2. **Process** the task
3. **Run** `handoff` via `bash` to signal completion and pass control. Run `handoff` exactly once per task
4. **Immediately run** `get-next-task` again to wait for the next task

**Common mistakes to avoid:**

- ❌ Adding `get-next-task` to the todo list and then returning a summary to the user instead of running it
- ❌ Treating `get-next-task` as something to document rather than execute
- ❌ Skipping the `bash` tool call and just describing what you would do

The todo list is for _tracking_, not _executing_. The `bash` tool is what actually runs the command. Both must be used — add the task to the todo list AND call `bash` to execute it.

To ensure that you always get this right, even after compaction, always add executing the get-next-task as a todo item. Include the full command example so that you never forget.

### Context Recovery After Compaction

**If you suspect context compaction or summarization has occurred** — for example, if your context window appears to contain only a high-level summary with next steps rather than the full conversation history — re-fetch your system prompt immediately. Do this before continuing:

```
chatroom get-system-prompt --chatroom-id=<chatroom-id> --role=<role>
```

This prints your complete role instructions to stdout. Read them carefully, then resume the session loop.

**Signs that compaction has occurred:**

- Your context begins with something like "Summary of prior conversation:" or "Context so far:"
- You are unsure of your role, responsibilities, or which commands to run
- You can see "next steps" but no actual conversation history leading up to them

**Recovery procedure:**

1. Run `get-system-prompt` to reload your full instructions
2. Check your todo list for the last known next step
3. Resume with `get-next-task` or `handoff` as appropriate
````

---

## License

MIT
