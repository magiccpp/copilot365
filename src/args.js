import { usageError } from './errors.js';
import { parseConversationId } from './state.js';

const COMMANDS = new Set(['ask', 'chat', 'login', 'status', 'conversations', 'stop', 'logout', 'help', 'version']);

export function parseDurationMs(value, optionName = '--timeout') {
  if (typeof value !== 'string' || !value.trim()) throw usageError(`${optionName} needs a duration such as 180, 90s, or 3m.`);
  const match = value.trim().match(/^(\d+(?:\.\d+)?)(ms|s|m|h)?$/i);
  if (!match) throw usageError(`Invalid duration for ${optionName}: ${value}. Examples: 180, 90s, 3m.`);
  const amount = Number(match[1]);
  const unit = (match[2] || 's').toLowerCase();
  const multiplier = unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60_000 : 3_600_000;
  const ms = Math.round(amount * multiplier);
  if (!Number.isFinite(ms) || ms < 1) throw usageError(`${optionName} must be a positive duration.`);
  return ms;
}

function parseBoolean(value, optionName) {
  const normalized = String(value).trim().toLowerCase();
  if (['on', 'true', '1', 'yes'].includes(normalized)) return true;
  if (['off', 'false', '0', 'no'].includes(normalized)) return false;
  throw usageError(`${optionName} must be "on" or "off".`);
}

function readOptionValue(arg, index, argv) {
  const eq = arg.indexOf('=');
  if (eq !== -1) return { value: arg.slice(eq + 1), nextIndex: index };
  const value = argv[index + 1];
  if (value === undefined) throw usageError(`Option ${arg} requires a value.`);
  return { value, nextIndex: index + 1 };
}

function optionName(arg) {
  const eq = arg.indexOf('=');
  return eq === -1 ? arg : arg.slice(0, eq);
}

function parseCommonOptions(argv) {
  const options = {
    continueChat: false,
    newChat: false,
    conversation: null,
    conversationId: null,
    workIq: null,
    timeoutMs: undefined,
    json: false,
    plain: false,
    stream: false,
    help: false,
  };
  const positionals = [];
  let literal = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (literal) {
      positionals.push(arg);
      continue;
    }
    if (arg === '--') {
      literal = true;
      continue;
    }
    if (arg === '-' || !arg.startsWith('-')) {
      positionals.push(arg);
      continue;
    }
    const name = optionName(arg);
    if (name === '-h' || name === '--help') {
      options.help = true;
    } else if (name === '-c' || name === '--continue' || name === '--last') {
      options.continueChat = true;
    } else if (name === '-n' || name === '--new') {
      options.newChat = true;
    } else if (name === '--json') {
      options.json = true;
    } else if (name === '--plain') {
      options.plain = true;
    } else if (name === '--stream') {
      options.stream = true;
    } else if (name === '--no-stream') {
      options.stream = false;
    } else if (name === '--conversation' || name === '--resume' || name === '--id') {
      const read = readOptionValue(arg, i, argv);
      i = read.nextIndex;
      const id = parseConversationId(read.value);
      if (!id) throw usageError(`Invalid conversation reference "${read.value}". Use a conversation UUID or URL.`);
      options.conversation = read.value;
      options.conversationId = id;
    } else if (name === '--work-iq' || name === '--workiq') {
      const read = readOptionValue(arg, i, argv);
      i = read.nextIndex;
      options.workIq = parseBoolean(read.value, name);
    } else if (name === '--no-work-iq') {
      options.workIq = false;
    } else if (name === '--timeout') {
      const read = readOptionValue(arg, i, argv);
      i = read.nextIndex;
      options.timeoutMs = parseDurationMs(read.value, '--timeout');
    } else {
      throw usageError(`Unknown option "${arg}". Put -- before a prompt that starts with a dash.`);
    }
  }
  return { options, positionals };
}

function validateTarget(options) {
  if (options.newChat && options.continueChat) throw usageError('Use either --new or --continue, not both.');
  if (options.newChat && options.conversationId) throw usageError('Use either --new or --conversation, not both.');
  if (options.json && options.stream) throw usageError('Use either --json or --stream, not both.');
  if (options.json && options.plain) throw usageError('Use either --json or --plain, not both.');
}

export function parseAsk(argv) {
  const { options, positionals } = parseCommonOptions(argv);
  validateTarget(options);
  return { options, promptParts: positionals };
}

export function parseChat(argv) {
  const { options, positionals } = parseCommonOptions(argv);
  validateTarget(options);
  if (positionals.length) {
    throw usageError('chat does not take a prompt argument. Use "copilot365 ask <prompt>" for one-shot prompts.');
  }
  return { options };
}

function parseSimple(argv, { allowJson = true } = {}) {
  const options = { json: false, help: false, timeoutMs: undefined, limit: 20 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const name = optionName(arg);
    if (name === '-h' || name === '--help') options.help = true;
    else if (name === '--json') {
      if (!allowJson) throw usageError(`${name} is not supported by this command.`);
      options.json = true;
    } else if (name === '--timeout') {
      const read = readOptionValue(arg, i, argv);
      i = read.nextIndex;
      options.timeoutMs = parseDurationMs(read.value, '--timeout');
    } else if (name === '--limit') {
      const read = readOptionValue(arg, i, argv);
      i = read.nextIndex;
      const limit = Number(read.value);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw usageError('--limit must be a whole number from 1 to 200.');
      options.limit = limit;
    } else {
      throw usageError(`Unknown argument "${arg}" for this command.`);
    }
  }
  return { options };
}

export function parseArgv(argv) {
  if (!argv.length) return { command: 'auto', args: [] };
  const first = argv[0];
  if (first === '-h' || first === '--help' || first === 'help') return { command: 'help', args: argv.slice(1) };
  if (first === '-V' || first === '--version' || first === 'version') return { command: 'version', args: argv.slice(1) };
  if (first === 'ask') return { command: 'ask', args: parseAsk(argv.slice(1)) };
  if (first === 'chat') return { command: 'chat', args: parseChat(argv.slice(1)) };
  if (first === 'login') return { command: 'login', args: parseSimple(argv.slice(1)) };
  if (first === 'status') return { command: 'status', args: parseSimple(argv.slice(1), { allowJson: true }) };
  if (first === 'conversations') return { command: 'conversations', args: parseSimple(argv.slice(1)) };
  if (first === 'stop') return { command: 'stop', args: parseSimple(argv.slice(1)) };
  if (first === 'logout') return { command: 'logout', args: parseSimple(argv.slice(1)) };
  if (COMMANDS.has(first)) return { command: first, args: [] };
  return { command: 'ask', args: parseAsk(argv) };
}

export const HELP_TEXT = `Copilot 365 ${'—'} an unofficial command-line client for Microsoft 365 Copilot.
It drives the real Copilot web app in a dedicated Chrome profile on this computer.
No Entra app registration or tenant-admin consent is required; you only sign in
through the normal Microsoft browser flow.

USAGE
  copilot365 [ask] [options] "<prompt>"       One prompt (new chat by default)
  copilot365 ask [options] "-"                Read a prompt from standard input
  copilot365 chat [options]                   Interactive multi-turn chat
  copilot365 login [--timeout 15m] [--json]  Sign in (first run) or check sign-in
  copilot365 status [--json]                  Account, license, Work IQ, model, last chat
  copilot365 conversations [--limit 20] [--json]
  copilot365 stop                             Close the CLI's dedicated Chrome
  copilot365 logout                           Stop Chrome and remove its local profile
  copilot365 --version | --help

ASK / CHAT OPTIONS
  -c, --continue              Continue the last conversation saved by this CLI
      --conversation <ref>    Continue a specific conversation UUID or URL
  -n, --new                   Start a new conversation (default for ask)
      --work-iq <on|off>      Set Work IQ before sending (otherwise leave it as-is)
      --timeout <duration>    Reply timeout in seconds, or with s/m/h suffix (default 180s)
      --json                  Print a machine-readable JSON result
      --plain                 Print readable text instead of Markdown
      --stream                Print partial answer text as it renders (best effort)
  -h, --help                  Show this help

CHAT COMMANDS
  /new   /id   /status   /workiq on|off   /help   /exit

EXAMPLES
  copilot365 "Summarize the key risks in this proposal."
  copilot365 ask --work-iq off "What is a good name for a coffee shop?"
  copilot365 ask -c "Make that shorter."
  copilot365 ask --conversation 11111111-1111-1111-1111-111111111111 "Follow up"
  Get-Content meeting-notes.txt | copilot365 ask -
  copilot365 ask --json "Reply with OK" | ConvertFrom-Json

ENVIRONMENT
  COPILOT365_HOME    Data directory (default: %LOCALAPPDATA%\\copilot365)
  COPILOT365_CHROME  Chrome/Edge executable to use instead of auto-detection

NOTES
  * This is browser automation, not a supported Microsoft API. Site markup or
    sign-in policy changes can require an update. Respect your organization's
    acceptable-use and data-handling rules.
  * The first run opens a dedicated Chrome window for Microsoft sign-in. That
    signed-in profile is reused by later commands and is never shared with the
    browser tabs you use manually.
  * Answers are printed as Markdown by default. Use --json for automation.
`;

export const VERSION_TEXT = 'copilot365 0.1.0';
