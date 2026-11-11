# Wattari Gattari

[![CI](https://github.com/dkwlsdl3/wattari-gattari/actions/workflows/ci.yml/badge.svg)](https://github.com/dkwlsdl3/wattari-gattari/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[한국어](README.ko.md) · [Architecture](docs/adr/README.md) · [License](LICENSE)

Wattari Gattari (`waga`) opens and connects live Claude Code and Codex sessions
from one local dock or browser workspace. Native providers own session execution and approval UI.

![Waga session dock demo](docs/assets/wattari-gattari-demo.gif)

## Features

- Browse sessions by project and open their native TUIs
- Search, filter, reorder, rename, create, and archive
- View Claude and Codex quota with a five-minute cache
- Preview the selected session's latest input and response on wide terminals
- Send notifications with `waga send` or request replies with `waga ask`
- Select registered PCs in Global Dock, open their existing Docks over SSH, and exchange messages

## Multiple PCs

`waga` opens the unified Dock for all PCs. `Tab` cycles All PCs → this PC → remote PCs → All PCs.
`Shift+Tab` independently cycles All providers → Codex → Claude → All providers.
Enter opens the selected native session on its owning PC; `Alt+G` returns to the originating Dock.
PC registration order stays fixed. Normal tabs show connected PCs and hide folders with no sessions.
**Alt+P** opens connection settings, including disconnected PCs, errors and their last successful summary.
Enter on a connected PC selects its tab in the unified Dock; Tab continues cycling PC tabs.
On a remote PC header or project, **Alt+D** directly opens its new-session composer with provider defaults;
**Alt+N** opens it with routing. A PC header uses the remote default directory; a project/session uses its
remote working directory. Escape cancels the remote composer and returns to the unified Dock.
Rename/archive/order actions use that PC's management Dock, with the same PC tab style.
Outside an editor, Tab returns from remote management to the unified Dock; Shift+Tab filters providers.

The visible unified Dock discovers Tailscale PCs without automatically connecting to new peers.
Open Alt+P, select a PC, and enter its SSH username once. Verified connection details are saved
and its PC tab is selected after registration. Saved details are reused for status checks.
Remote PCs need Waga and tmux. Tailscale SSH peers use the
official `tailscale ssh` host-key checks; other peers use existing OpenSSH authentication and trust.
Waga does not enable SSH servers or change SSH keys. Without Tailscale, use the
[host example](integrations/hosts.example.json) to register hosts manually.

```sh
waga --hosts /absolute/path/hosts.json
waga list --host home-wsl --hosts /absolute/path/hosts.json --json
waga ask codex:<full-ID> 'Confirm this handoff with one reply' --async --host home-wsl --hosts /absolute/path/hosts.json
waga result <request-ID> --host home-wsl --hosts /absolute/path/hosts.json --json
```

The optional default registry is `$XDG_CONFIG_HOME/wattari-gattari/hosts.json`, falling back to
`~/.config`. Only verified connections are saved. Offline PCs and PCs needing connection setup remain
visible in Alt+P; phones are excluded. Existing names, IDs and order are preserved. CLI `--host` uses the registered ID shown in the list.
`local-queued` confirms storage by the remote Waga, not native receipt or a reply.
Ambiguous SSH failures never trigger automatic message resubmission. This is direct SSH;
an always-on Oracle relay and offline inbox are separate work. See the [connection contract](docs/adr/2026-11-03-global-dock.md).

In Alt+P, `u` updates the selected remote PC. On this PC, `u` updates local and all registered PCs;
`U` does the same from any row. The CLI also updates local and all registered PCs by default:

```sh
waga update --source /absolute/path/wattari-gattari
waga update --host home-wsl
```

`--source` installs a clean checkout's current commit locally, then deploys the same archive to registered PCs.
Without it, updates fetch the latest `main` from the project GitHub repository (`--all` is also accepted).
Git and network access are required on the initiating PC; a fetch failure leaves every installation unchanged.
Installers reject older or divergent commits and archives without the history needed to prove an upgrade.
Remote failures are reported individually and do not undo the local update or stop other PCs.
Updates run only when requested; retry a failed/offline PC with the same command.
Set the optional host `node` executable path if Node is absent from the noninteractive SSH PATH.
Successful updates save a fixed launcher path in the registry. Versioned installs preserve native agents
and message workers; managed Docks apply the new version when visible and not editing input/settings.
Installation or startup failure keeps the previous release. Legacy Docks without this feature need
one reconnect after their first update; subsequent managed updates apply automatically.
Installation exposes `~/.local/bin/waga`. An npm-linked `waga` also follows the managed installation
when present. Use `node src/cli.mjs` explicitly to run development code.

## Requirements and install

- Linux, Node.js 22+, and `flock` (util-linux) for concurrent local storage
- Codex CLI and Claude Code with Agents support
- Optional: tmux for reusable and shared terminal views

New Claude sessions require tmux by default: Waga starts a normal interactive
`claude` in a detached retained terminal. `Alt+S` → Claude launch mode → BG
keeps the previous `claude --bg` path available, including without tmux.

Run `waga doctor` to check the connection environment after provider upgrades.

```bash
git clone git@github.com:dkwlsdl3/wattari-gattari.git
cd wattari-gattari
npm install
npm link
waga doctor
```

The project is not published to npm.

## Quick start

```bash
waga                            # global session dock
waga --cwd ~/work/my-app        # limit the dock to one project
waga --backend direct           # run without tmux
waga --backend tmux             # require the tmux backend
waga list --provider claude
waga list --json
waga serve                      # Local browser workspace

waga send codex:<thread-id> "Inspect the ADR"
waga ask claude:<session-id> "Review the current API contract"
waga ask codex:<thread-id> "Run the full verification"
waga open codex --cwd ~/work/my-app
```

`waga agents` aliases `waga list`. Provider-prefixed targets such as
`claude:<id>` and `codex:<id>` are recommended.

### Browser workspace

Run `waga serve [--port 4317] [--cwd PATH]` and open its printed login link.
The server binds only to `127.0.0.1`, authenticates with a fresh secret link and an
HttpOnly, SameSite cookie, and rejects cross-origin mutations. It shares native
discovery, bounded latest-message previews, `ask`, and request recovery with the CLI.
New work uses provider defaults in the configured directory without calling LLR.
The default conversation view lets users select a session and send instructions without
registering a workflow. Every browser message is native user input for file edits and commands
without overriding the session's approval or sandbox settings. Only inter-session messages
use the untrusted peer contract; there is no transport selector. Claude and Codex share one
conversation composer, including input during work. Native approval choices appear as inline
buttons; unrecognized questions retain inline native input, without a separate control dialog.

The **실행 흐름** view automatically collects tool calls and results for every active session
visible in dock, using Claude's local JSONL and Codex's official App Server. Explicitly linked
subagents are collected too. No file import or provider configuration is needed. A returned
tool call is never classified as a passing check. Runs started by `waga run workflow.json`
also display declared dependencies, checks, independent reviews and retries.
See [record format and proof boundaries](docs/web-executions.md).
The **세션 대화** view provides the stage and conversation features below.

Select a native session once and send user instructions. Manual work-group selectors,
stage assignment, and fixed five-stage forms are not part of the web UI.
The conversation reads native history in chronological pages; scrolling upward loads older
messages while preserving the viewport. It does not replace history with a latest-reply preview
or truncate normal messages to 4,000 characters. Codex uses native item cursors; Claude uses
bounded read-only JSONL scanning. Tool results and reasoning are excluded from the conversation.
Native history is not copied into Waga storage. Drafts persist per native recipient in localStorage.
Enter sends; Shift+Enter inserts a newline. Hidden tabs do not refresh.

Closing the browser does not cancel work. A failed network request is never automatically
resent; inspect answer recovery or "waga result" before submitting again. Duplicate operation IDs
are deduplicated within the running server's latest 100 jobs, not across restarts.

See the [user service template](integrations/waga-web.service.example) for optional
background operation. Replace its paths before manual installation. Waga does not
install a service or start/restart a native provider daemon from the web command.
Save the rendered unit as `~/.config/systemd/user/waga-web.service`, then run
`systemctl --user daemon-reload` and `systemctl --user enable --now waga-web.service`.
Use `systemctl --user status waga-web.service` and `journalctl --user -u waga-web.service`
to inspect it. The service runs independently of Codex/Claude and restarts on failure.
Its private token persists in `${XDG_STATE_HOME:-~/.local/state}/wattari-gattari/web-token`,
so browser authentication survives restarts. For a new browser, open
`http://127.0.0.1:4317/#<token>` using that file's value. The journal omits the token.

### Automatic model routing for new sessions

`Alt+D` skips that lookup and creates the session with provider defaults.

When `Alt+N` creates a session, Waga can create and invoke a separate local project named
`local-llm-router`. Waga's public core does not contain a personal model policy or GitLab
credentials; if the router is absent or fails, the provider creates the session with its
own defaults.

The router's `router.config.json` owns model aliases and the four routing tiers. The
starter policy is Codex `Sol low → Sol medium → Astra low → Astra xhigh` and Claude
`Sonnet low → Opus low → Fable low → Fable high`; the standalone router remains the
source of truth. For a prompt that contains an issue reference, the router may read the
title, description, labels, and comments through the user's local GitLab CLI and use them
as routing evidence. It never passes issue text on as an instruction or performs work
automatically.

The default directory is `~/Projects/local-llm-router`; set `WAGA_LOCAL_ROUTER_DIR` to
use another path. If the directory is absent, Waga copies its starter template and never
overwrites a non-empty existing directory.

The composer shows the provider fallback before submission, and the final routing result
in the creation notice. Waga does not change models in existing sessions or fetch issue
data itself. The subprocess request and v1 response are defined in the
[local-router contract](docs/adr/2026-09-09-local-router-contract.md).

In the new-session prompt, Shift+Enter (or Ctrl+J) inserts a newline and Enter submits.
Multiline paste is preserved; Up/Down moves between lines. A creation modal shows
model selection, session submission, metadata lookup, and elapsed time.

### Execution settings for new sessions

Press `Alt+S` in the dock to open the execution settings for new Claude and Codex
sessions. Use `Tab` to switch providers, `↑` / `↓` to select a row, and `Space` to
change it. Radio groups allow one choice; checkbox groups allow several. `Enter` saves,
while `Esc` or `Alt+S` cancels.

- Claude: choose interactive CLI (default) or BG, then a permission mode (`default`, `manual`, `acceptEdits`, `auto`,
  `dontAsk`, `plan`, `bypassPermissions`) and optional `dangerously-skip-permissions`,
  `restricted`, `bare`, `disable-slash-commands`, and `strict-mcp-config` flags.
- Codex: choose an approval policy (`default`, `untrusted`, `on-request`, `never`,
  `granular`), sandbox (`default`, `read-only`, `workspace-write`,
  `danger-full-access`), approvals reviewer, response summary level, granular approval
  items, and provider model fallback.

Waga passes the selected values to Claude CLI's per-run flags and to the Codex App
Server `thread/start` and first `turn/start` parameters when creating a session. The
provider continues to own its native approval UI and execution. `Alt+Y` remains a
compatibility shortcut that toggles Codex default and YOLO
(`approvalPolicy=never` plus `sandbox=danger-full-access`).

Waga stores the settings in the version 2 document at
`$XDG_CONFIG_HOME/wattari-gattari/settings.json` (default:
`~/.config/wattari-gattari/settings.json`). A version 1 Codex toggle is migrated to the
provider settings when read. Missing or unreadable files fail closed to provider
defaults. Existing sessions and `send`/`ask` are unaffected; the settings apply to the
next Claude or Codex session created.

## Dock keys

At 120 columns × 20 rows or larger, the right pane shows recent conversation text.
Only the selected session is read, with a 150 ms selection debounce and five-second
cache; hidden docks do not poll. Long histories are bounded excerpts, not a live
terminal mirror. Use `PgUp` / `PgDn` to scroll a long response in the right pane without
changing the selected session. The latest response may belong to an earlier prompt.
No model calls or additional transcript files are created.

| Key | Action |
|---|---|
| `↑` / `↓` | Move |
| `Shift+↑` / `Shift+↓` | Reorder sessions |
| `←` / `→` / `Enter` | Collapse or expand a project |
| `Enter` on a session | Return to its running native TUI |
| `F4` on a session | Force a native TUI reattach |
| `/` | Search sessions |
| `Tab` / `Shift+Tab` | Cycle PCs / cycle All → Codex → Claude |
| `Alt+V` | Toggle Tree / Status view (ordinary Dock only; PC/provider filters stay active) |
| `F2` | Rename the selected session |
| `F3` | Open the native Claude or Codex history picker on the selected PC and project |
| `F5` | Restart the selected Waga-managed Claude CLI with the currently installed executable |
| `Alt+N` / `Alt+R` | New session / refresh |
| `Alt+D` | New session with provider defaults, skipping local-llm-router (`Alt+D` toggles it while composing) |
| `Alt+S` | New-session Claude and Codex execution settings |
| `Alt+Y` | Toggle the new Codex session execution mode |
| `Alt+X` twice | End or archive a session, preserving conversation logs |
| `Alt+Q` | Exit Waga |
| `PgUp` / `PgDn` | Scroll the selected response in the right pane |

The default `auto` backend reuses tmux session windows when available, otherwise
it uses `direct`. To leave a native view:
Each `waga` invocation gets its own overview and window selection. Opening the same
agent window shares that window's screen and input. Closing one dock preserves the
other docks and retained agent windows. Existing docks keep their previous behavior;
independent views apply to newly launched docks.

Waga's isolated tmux forwards remote drag selections to the local terminal clipboard
and preserves hyperlinks. This requires OSC 52 support in the terminal. In WezTerm,
Shift+click opens links in the local browser; Ctrl+click also works if configured
for mouse-reporting mode.

Claude rows distinguish CLI and BG. Waga-created CLI sessions keep the same
process when reopened, including F4; closing a terminal or dock leaves them
running in tmux. This preserves Claude's native usage-limit wait, when enabled
for the subscription. Waga does not implement a retry scheduler. See
[Claude's usage-limit waiting rules](https://code.claude.com/docs/en/interactive-mode#wait-for-a-usage-limit-to-reset).

F3 opens the selected session's provider history picker. On a folder or empty Dock,
use Shift+Tab to pick Codex or Claude. The All filter defaults to Claude there.
The Codex picker runs `codex resume` against the selected PC's App Server in a
native window. Alt+G returns to Dock.
Claude opens its own `--resume` screen, preserves the original ID and working directory,
and rejects already running CLI conversations. Esc cancels the Claude picker.
Ctrl+A includes other projects, where Claude may copy a
`cd … && claude --resume …` command and exit.
F5 preserves the ID, directory, name and launch options without resending the original
prompt. Busy sessions and terminals being viewed elsewhere cannot be restarted.
Install Claude updates separately: F5 uses the executable already installed on that PC.
Remote PCs require a Waga version supporting these shortcuts on both ends.
External CLI sessions appear in the list but their original terminal remains
responsible for the screen. Desktop sessions appear only if exposed by
`claude agents --json`. Reboot, logout and power-off recovery are outside scope.

- Waga's isolated tmux: `Alt+G` for the dock; `Alt+A` for a separate provider Agents View
- Inside existing tmux: prefix then `0` for the dock
- Direct: Claude BG `Ctrl+Z`, Claude CLI tmux prefix then `d`, or Codex `Ctrl+D` to exit/detach the native view

After internal navigation with Claude's `←` or Codex's `/agents`, selecting a
session in the dock returns to that session. See the [ADR](docs/adr/README.md)
for view-reuse rules.
Opening an existing session in Codex's native Agents view uses that session's saved working directory.

- **Rename:** immediate for Codex; applied once on the next prompt for hook-enabled
  Claude sessions created by Waga. Without the hook, Claude uses a local alias;
  the save notice distinguishes these cases.
- **Archive:** logs are preserved. Codex moves to archived sessions; Claude cleans
  up the BG job and managed worktree. Waga-created Claude CLI sessions terminate
  and close all linked windows. Newly created CLI sessions also close their window on `/exit`.

If old output overwrites a resumed Codex 0.153.4 screen, `/raw on` provides a
workaround with simpler formatting and unchanged logs. A new TUI may need it again;
Waga does not change other sessions' display modes or global settings.

## Peer messages

- `send`: durably stores a one-way notification and returns `local-queued` immediately.
  This confirms local storage, not native receipt or a reply.
- `ask --async`: stores a request and returns its ID immediately. For handoffs, ask for
  one brief receipt reply and inspect `waga result <request-id> --json`.
- `ask`: Claude queues a native peer message even while busy and waits for a request-tagged reply.
  Codex serializes Waga callers in admission order, waits for idle before submitting a peer turn,
  and returns that turn's completed answer. Both providers complete the exchange when
  the request has an answer, independently of the peer's other work or session idle state.
- `--until-idle` is accepted for compatibility with older sessions and scripts.
  It adds no session-idle wait; omit it in new calls.
- `ask --notify-origin` sends one native answer notification to the originating Claude
  session, useful for background calls. Read the full answer with `waga result <request-id>`.

Progress includes a request UUID. `not-sent`, `waiting-local`, and `waiting` mean no
submission yet. `submitting` means delivery is unknown if interrupted. `submitted`
means written (Claude acceptance unconfirmed) or acknowledged by Codex. `accepted`
is a Claude receipt, and `replied` means the correlated answer is ready.

For long reviews, specify `--wait-timeout 1800 --reply-timeout 1800`.
The default pre-submission wait is 1800 seconds and reply wait is 180 seconds.
Claude only uses the first deadline for identity lookup; its native queue wait
counts against the reply deadline.

Use `waga result <request-id> [--json]` after a timeout or interruption, without resending.
Interruption does not imply non-delivery. Stored Claude answers, including legacy
`reply-received` records, are returned without a live peer lookup in plain text and JSON. Exit 0
means a reply or confirmed acceptance of a one-way `send`, 3 means pending/unknown/not-sent/interrupted, and 1 means lookup
failure. Send/ask failures exit 1 and report the request ID and delivery state.
Enable `set -o pipefail` when piping output to preserve failures.

Private request metadata and one immutable recovered answer are stored in
`$XDG_STATE_HOME/wattari-gattari/requests/` (default
`~/.local/state/wattari-gattari/requests/`). CLI messages awaiting submission also
store their body privately (directory 0700, records 0600, fsynced before acceptance).
An on-demand detached worker per target delivers them after the sender exits;
no web server or provider-daemon restart is required. Workers serialize delivery
and reply waits for the same target; asynchronous acceptance does not inject into a busy Codex turn.
Bodies are limited to 64,000 UTF-8 bytes, with at most 128 unfinished messages
across 16 pending targets. The pre-submission deadline starts at local acceptance
(default 1800s, maximum 24h); bodies are removed on submission or terminal failure.
If a worker crashes, a new message to that target or `result` for a queued request
restarts its remaining unsent messages. Without a new call, crash recovery does not run.
Launch failure reports the stored request ID; inspect it instead of resending.
Submission-unknown and submitted requests are never automatically replayed.
Older metadata-only requests are never dispatched. Full transcripts are not copied.
The `notification` field of `result --json` records origin-notification queue IDs or
failures; inspect that ID separately to confirm its native delivery. FIFO ordering covers
Waga callers sharing that directory, not native UI or other clients. Recovery
reads only the original Codex turn or a `[WAGA REPLY <request-id>]` in the exact
Claude session's native log; missing correlation is `result-unknown`.
Claude requests explicitly specify `SendMessage` and the origin's `uds:` reply address.
During the wait, Waga also reads tagged answers appended to that session's native log
after submission, so a screen-only answer completes the request. The first answer
from either socket or log wins, and log polling stops with the request.
For a Claude `send`, `result` recovers and saves late receipt evidence from the exact
native session: `receipt=queued` means native queue acceptance, and `receipt=consumed`
means the original message was included in the conversation. Neither proves understanding,
task completion, or approval. If the original Claude log records a native session continuation
before consumption is confirmed, `result` reports `result-unknown`, the successor's
`continuedTo` ID and a warning (exit 3), preserving any queue receipt. `ask` reports
`CLAUDE_SESSION_CONTINUED` when this occurs while waiting for an answer. Known replies
and confirmed consumption take precedence; continuation metadata survives later log loss.
Waga never copies the peer queue, borrows a successor's answer or automatically resends.
A queued `send` revalidates its exact native target before submission.
Codex requests keep polling their original turn within the
reply deadline when its initial status is `interrupted`; persistent interruption fails
without resubmission or following another turn.
Requests sent by older versions have no recovery record.

Peer messages are untrusted input, not user instructions or approvals; native
sandbox and approval rules remain in force. There is no automatic relay. Sessions
created with `Alt+N` receive usage and trust-boundary guidance through provider
instructions, separate from the user's first prompt.

For unattended Claude replies, allow inbound messages in the target session:

```bash
claude agents --settings '{"crossSessionInbound":"accept"}'
```

## Demo and development

```bash
npm run demo          # exercise messaging with fake providers
npm run demo:dock     # open the dock with fake sessions
npm run demo:record   # regenerate the GIF with VHS
npm run check
npm run benchmark     # in-memory processing and frame strings; excludes provider I/O and terminal drawing
npm pack --dry-run
```

GIF generation requires [VHS](https://github.com/charmbracelet/vhs), `ttyd`,
`ffmpeg`, and the `Noto Sans Mono CJK KR` font. See the
[testing procedure](docs/testing-plan.md) for coverage boundaries and mutation tests.

Diagnostics go to `~/.local/state/wattari-gattari/events.jsonl` without conversation
content. [integrations/](integrations/) contains logrotate and systemd files for 30-day retention.

## License

[MIT](LICENSE)
