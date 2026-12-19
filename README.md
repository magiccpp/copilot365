# copilot365

An unofficial command-line client for **Microsoft 365 Copilot** that drives the real
Copilot web app (`https://copilot.cloud.microsoft`) in a dedicated Chrome profile.

It is intentionally a browser-session tool, not the Microsoft Work IQ CLI/MCP server:

- **No Entra app registration, Graph permissions, or tenant-admin consent.** You sign in
  through the normal Microsoft browser flow, including your organization's MFA.
- It uses the Copilot license and data access your signed-in work account already has.
  It does not bypass tenant policies or grant access to data you could not open in the
  browser yourself.
- It types in the actual Copilot composer, waits for the actual reply, and reads the
  rendered answer, including list/table formatting and syntax-highlighted code blocks.

> This is browser automation against an unofficial, changing web UI. It is not a
> supported Microsoft API. If Microsoft changes the page markup, a selector may need an
> update in `src/copilot.js`.

## Installed command on this computer

The `copilot365` and `c365` commands are installed in `%USERPROFILE%\.local\bin`
(which is already on this user's PATH):

```powershell
copilot365 --version
copilot365 status
copilot365 "Give me three ideas for a team offsite."
```

The dedicated browser profile and the last-conversation pointer live under
`%LOCALAPPDATA%\copilot365`. The profile was signed in interactively during setup.
If the Microsoft session has fully expired, run `copilot365 login` once and complete
the sign-in/MFA in the Chrome window that opens.

## Everyday use

```powershell
# One-shot prompt (starts a new conversation by default)
copilot365 "Summarize the key risks in this proposal."

# Explicit ask, continue the previous CLI conversation
copilot365 ask --continue "Make that shorter."

# Continue a specific conversation UUID or URL
copilot365 ask --conversation 11111111-1111-1111-1111-111111111111 "Follow up"

# Turn Work IQ off for this prompt; next command leaves the switch where it is
copilot365 ask --work-iq off "What is a good name for a coffee shop?"

# Machine-readable output for scripts
$result = copilot365 ask --json "Reply with exactly OK" | ConvertFrom-Json
$result.text
$result.conversationId

# Prompt from standard input (stdin is trimmed)
Get-Content .\meeting-notes.txt | copilot365 ask -

# Interactive multi-turn chat
copilot365 chat
copilot365 chat --continue
```

In `chat`:

```text
/new                 Start a fresh Copilot conversation
/id                  Show the current conversation ID
/status              Show account, plan, Work IQ, and model
/workiq on|off       Turn Work IQ on or off
/help                Show the commands
/exit or /quit       Leave chat
```

### Commands

| Command | Purpose |
| --- | --- |
| `copilot365 [ask] [options] "<prompt>"` | One prompt. A new conversation unless you pass `--continue`/`--conversation`. |
| `copilot365 ask [options] "-"` | Ask using a prompt read from stdin. |
| `copilot365 chat [options]` | Interactive conversation with streaming-friendly line input. |
| `copilot365 login [--timeout 15m] [--json]` | Open the dedicated Chrome for sign-in, or simply check/refresh the saved session. |
| `copilot365 status [--json]` | Show sign-in state, account, plan, Work IQ state, model, browser/profile location, and last conversation. |
| `copilot365 conversations [--limit 20] [--json]` | List recent chats from the Copilot sidebar. |
| `copilot365 stop [--json]` | Close the dedicated CLI Chrome. The saved profile stays on disk. |
| `copilot365 logout [--json]` | Close the browser and remove the local CLI profile and last-conversation pointer. |
| `copilot365 --help` | Full help. |

### `ask` / `chat` options

| Option | Meaning |
| --- | --- |
| `-c`, `--continue` | Continue the last conversation saved by this CLI. |
| `--conversation <uuid-or-url>` | Continue a specific conversation. `--resume` and `--id` are aliases. |
| `-n`, `--new` | Explicitly start fresh (already the default for `ask`). |
| `--work-iq on\|off` | Set the Work IQ switch before sending. Without this flag the CLI leaves the current switch state untouched. |
| `--timeout 180` / `--timeout 3m` | Maximum wait for a reply. Default: 180 seconds. |
| `--json` | Print one JSON object for `ask` (NDJSON per answer for `chat`) instead of just the answer. |
| `--plain` | Strip common Markdown syntax for terminal reading. |
| `--stream` | Best-effort partial output as the reply renders. Cannot be combined with `--json`. |
| `-h`, `--help` | Help. |

`ask --json` returns fields such as `text`, `conversationId`, `conversationUrl`, `title`,
`account`, `plan`, `workIq`, `model`, and `elapsedMs`. `text` is Markdown.

The CLI never prints the browser's access tokens in command output.

## Work IQ

The web app has a **Work IQ** switch that controls whether Copilot can ground answers in
your organization's Microsoft 365 content. Its state is persisted by the Copilot site
in the dedicated profile and is reported by `copilot365 status`.

- With no `--work-iq` flag, the CLI leaves the switch exactly as it is in the browser and
  reports the resulting state in JSON.
- `--work-iq on` / `--work-iq off` clicks the real switch before sending the prompt.
- `--work-iq` only changes where Copilot looks for context. It does **not** change your
  permissions or obtain admin consent. Work IQ features and tenant policies still apply.

## How it works

1. `src/browser.js` starts Chrome (or Edge if Chrome is absent) with a dedicated
   `--user-data-dir` and `--remote-debugging-port=0`, then reads the loopback WebSocket
   endpoint from `<profile>/DevToolsActivePort`. The browser process is left running so
   repeated CLI calls are fast.
2. `src/copilot.js` connects with Playwright over CDP, reuses one dedicated working tab,
   navigates the Copilot SPA, clicks/uses the real Work IQ switch, fills the Lexical
   contenteditable composer, and waits for a new `lastChatMessage` reply whose
   "Stop generating" control has disappeared.
3. Conversation continuation first reuses the still-open working tab. If the tab is not
   already there, it opens the conversation from the **Recent** sidebar like a person
   would. This preserves the same conversation ID; a cold direct URL load can make the
   site fork a new thread. A direct URL is only a fallback.
4. `src/extract.js` converts the rendered answer HTML to Markdown (headings, emphasis,
   lists, tables, links, and code fences). Copilot's syntax-highlighted code widget
   stores exact source in a hidden span; the CLI substitutes a normal `<pre><code>`
   block before conversion so multi-line code and language names are preserved.
5. When Chrome is restarted, session-only cookies may be gone even though Microsoft's
   persistent sign-in cookie remains. `login`—and the normal launch path—clicks the
   site's visible **Sign in** control once and lets the normal Microsoft flow refresh the
   session. If your organization requires interactive auth/MFA, the command waits for
   you in the Chrome window; after a timeout `copilot365 login` reopens the flow.

The Chrome window is visible and headed. It is a separate browser process/profile from
your everyday Chrome tabs. It must stay open while `copilot365 stop` is not used and
while a command is running. Only one CLI command should drive the profile at a time.

## Install / reinstall

Requirements: Node.js 20+ and Google Chrome or Microsoft Edge. No admin rights are
needed. The packages are already installed in this checkout.

```powershell
cd .\copilot365
npm install --cache .npm-cache
npm test
```

To install the package's bin entries through npm instead of the `.cmd` shims:

```powershell
npm link --cache .npm-cache
```

On this machine PowerShell's script execution policy blocks npm's `.ps1` shim, so the
working installation uses plain `.cmd` launchers in `%USERPROFILE%\.local\bin` that call
`node ...\copilot365\bin\copilot365.js %*`. Those launchers work in PowerShell, cmd.exe,
and any process that resolves `.cmd` files through PATH. You can also always run:

```powershell
node .\bin\copilot365.js --help
```

### Environment variables

| Variable | Purpose |
| --- | --- |
| `COPILOT365_HOME` | Override the data directory (default `%LOCALAPPDATA%\copilot365` on Windows). Useful for tests or a portable profile. |
| `COPILOT365_CHROME` | Use a specific Chrome/Edge executable instead of auto-detection. |
| `COPILOT365_DEBUG=1` | Print extra error details and state-save warnings to stderr. |

## Troubleshooting

- **`Not signed in... Run copilot365 login`** — the dedicated profile's session expired or
  this is a first run. Run `copilot365 login` and complete the browser sign-in/MFA.
- **Browser stuck / window closed** — run `copilot365 stop`, then retry. The next
  command relaunches it and refreshes the saved Microsoft sign-in when possible.
- **First command after a stop is slow (~20–30s)** — Chrome starts, the public landing
  page may show briefly, the CLI clicks Sign in, and Microsoft's persistent cookie
  refreshes the work session. Later commands reuse the running browser.
- **Reply timeout** — raise `--timeout` (for example `--timeout 5m`). If the reply is
  still running on the page, the saved conversation pointer lets you inspect/continue.
- **Page UI changed** — selectors live in `pageStateInBrowser` and the other functions
  of `src/copilot.js`. The reply DOM hooks currently include `data-testid` values
  `nav-toggle-button`, `nav-footer`, `lastChatMessage`, `markdown-reply`, and the
  accessible labels `Message Copilot`, `Send`, `Work IQ`, and `Stop generating`.
- **Old Chrome** — a dedicated non-default `--user-data-dir` is used, so normal
  `--remote-debugging-port=0` works on Chrome versions before the default-profile
  hardening. Chrome or Edge must be installed locally.

## Honest limitations

- This is text chat through the Copilot web experience: it does **not** implement file
  attachments, image input, agent selection, model switching, output-file downloads, or
  streaming from Microsoft's private protocol. The optional `--stream` simply watches
  the DOM and prints text as it grows when the page renders incrementally.
- Copilot's answer language/length is controlled by the account/site and the prompt.
- Rich cards, Mermaid diagrams, generated images, and other non-text widgets may render
  with less structure than a normal Markdown reply. Standard Markdown sections, lists,
  tables, links, and fenced code blocks are handled.
- Work IQ/grounded answers depend on your Premium license, Work IQ switch, tenant
  policies, and whatever Copilot itself can access. Browser automation is not a way to
  bypass admin consent or data-loss-prevention controls.
- Only one interactive session should operate the CLI's profile at once. Closing the
  dedicated Chrome window ends the browser process; the next command restarts it.

## Privacy and local traces

- `%LOCALAPPDATA%\copilot365\chrome-profile` is a real signed-in browser profile and
  contains cookies/session tokens. Treat it as secret and do not share it. `copilot365
  logout` removes the local profile and state pointer; it does not revoke tokens already
  issued by Microsoft or remove server-side conversation history.
- The CLI stores only `lastConversationId`, `lastConversationUrl`, `lastTitle`, and a
  timestamp in `state.json`. It does not write prompts or answers to disk and does not
  log network traffic/tokens.
- Conversations sent through the CLI are real Copilot chats and appear in the account's
  recent chat list, exactly as if typed in the web app.
- Local test chats created while validating this tool remain in the Copilot account's
  recent history unless removed in the Copilot UI.

## Development

```powershell
npm test                    # offline unit tests (16 tests)
node --test                 # same
node .\bin\copilot365.js --help
```

Layout:

```text
bin/copilot365.js     executable entry point
src/args.js           argument parsing and help
src/browser.js        dedicated Chrome/Edge lifecycle and CDP endpoint discovery
src/copilot.js        page state, readiness, navigation, Work IQ, send/wait/extract
src/extract.js        Markdown/plain conversion and Copilot code-widget preprocessing
src/state.js          last-conversation state
src/config.js         URLs, defaults, paths, Chrome discovery
src/cli.js            commands, chat REPL, output, error handling
test/                 node:test unit tests
```

The live smoke validation used the installed signed-in profile on this computer and
covered: first interactive sign-in; new one-shot prompts; Work IQ on/off state changes
and an organization-grounded question; Markdown headings/lists/tables/bold; single- and
multi-line code blocks; stdin prompts; piped multi-turn `chat`; `--plain` and `--stream`;
conversation continuation with context recall; stop/relaunch with automatic session
refresh; and local `logout` cleanup against a throwaway data directory.
