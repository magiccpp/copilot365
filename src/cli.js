import fs from 'node:fs';
import readline from 'node:readline';
import { parseArgv, parseChat, HELP_TEXT, VERSION_TEXT } from './args.js';
import {
  DEFAULT_LOGIN_TIMEOUT_MS,
  DEFAULT_RESPONSE_TIMEOUT_MS,
  ORIGIN,
  getPaths,
} from './config.js';
import {
  ensureBrowser,
  disconnect,
  stopBrowser,
} from './browser.js';
import {
  clickSignIn,
  conversationIdFromUrl,
  getRecentConversations,
  gotoHome,
  openConversation,
  readPageState,
  sendPrompt,
  setWorkIq,
} from './copilot.js';
import { EXIT, CliError, authError, browserError, timeoutError, usageError } from './errors.js';
import { markdownToPlain } from './extract.js';
import { loadState, rememberConversation } from './state.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = (text = '') => process.stdout.write(text);
const err = (text = '') => process.stderr.write(text);

function printJson(value) {
  out(`${JSON.stringify(value, null, 2)}\n`);
}

function publicResult(result) {
  return {
    text: result.text,
    conversationId: result.conversationId,
    conversationUrl: result.conversationUrl,
    title: result.title || null,
    account: result.account || null,
    plan: result.plan || null,
    workIq: result.workIq ?? null,
    model: result.model || null,
    elapsedMs: result.elapsedMs,
  };
}

function createStreamPrinter(plain) {
  let printed = '';
  const render = (markdown) => (plain ? markdownToPlain(markdown) : markdown);
  return {
    update(markdown) {
      const text = render(markdown);
      if (!text || text === printed) return;
      if (!printed) {
        out(text);
        printed = text;
      } else if (text.startsWith(printed)) {
        out(text.slice(printed.length));
        printed = text;
      }
      // A non-prefix revision is ignored mid-stream; finish() will emit the
      // complete final answer once the page settles.
    },
    finish(markdown) {
      const text = render(markdown);
      if (!printed) out(text);
      else if (text.startsWith(printed)) {
        if (text.length > printed.length) out(text.slice(printed.length));
      } else if (text && text !== printed) out(`\n${text}`);
      out('\n');
      printed = text;
    },
  };
}

async function readStdin() {
  process.stdin.setEncoding('utf8');
  let value = '';
  for await (const chunk of process.stdin) value += chunk;
  return value;
}

async function resolvePrompt(parts) {
  const wantsStdin = parts.includes('-');
  const words = parts.filter((part) => part !== '-');
  let prompt = words.join(' ');
  if (wantsStdin) {
    const input = (await readStdin()).replace(/\r\n?/g, '\n').trim();
    prompt = [prompt.trim(), input].filter(Boolean).join(prompt.trim() && input ? '\n' : '');
  } else if (!prompt.trim() && !process.stdin.isTTY) {
    prompt = (await readStdin()).replace(/\r\n?/g, '\n');
  }
  prompt = prompt.replace(/\r\n?/g, '\n').trim();
  if (!prompt) {
    throw usageError('No prompt provided. Pass it in quotes or pipe it to "copilot365 ask -".');
  }
  return prompt;
}

function getContext(browser) {
  const context = browser.contexts()[0];
  if (!context) {
    throw browserError('The dedicated Chrome connection did not expose a browser context.');
  }
  return context;
}

async function getWorkingPage(context) {
  const pages = context.pages().filter((page) => !page.isClosed());
  const copilotPages = pages.filter((page) => {
    try {
      return page.url().startsWith(ORIGIN);
    } catch {
      return false;
    }
  });
  const conversationPage = copilotPages.find((page) => conversationIdFromUrl(page.url()));
  if (conversationPage) return conversationPage;
  const homePage = copilotPages.find((page) => /\/home(?:[/?#]|$)/.test(page.url()));
  if (homePage) return homePage;
  const blankPage = pages.find((page) => page.url() === 'about:blank' || page.url() === '');
  if (blankPage) return blankPage;
  return copilotPages[0] || pages[0] || context.newPage();
}

function rememberSafely(paths, details) {
  try {
    return rememberConversation(paths, details);
  } catch (error) {
    // Not being able to update the convenience "last conversation" pointer
    // must not discard an answer that Copilot already produced.
    if (process.env.COPILOT365_DEBUG) err(`copilot365: could not save conversation state: ${error.message}\n`);
    return null;
  }
}

function formatStateValue(value) {
  return value === true ? 'on' : value === false ? 'off' : 'unavailable';
}

function accountLine(payload) {
  const account = payload.account || 'unknown';
  const plan = payload.plan ? ` (${payload.plan})` : '';
  return `Signed in as ${account}${plan}.`;
}

async function runAsk(args, env, presetPrompt = null) {
  const { options, promptParts } = args;
  if (options.help) {
    out(HELP_TEXT);
    return EXIT.OK;
  }

  const prompt = presetPrompt ?? (await resolvePrompt(promptParts));
  const paths = getPaths(env);
  let conversationId = options.conversationId || null;
  if (!conversationId && options.continueChat) {
    const state = loadState(paths);
    if (!state.lastConversationId) {
      throw usageError('No previous conversation is saved. Run a prompt without --continue first.');
    }
    conversationId = state.lastConversationId;
  }

  const connection = await ensureBrowser(env);
  const page = await getWorkingPage(getContext(connection.browser));
  try {
    const initialState = conversationId
      ? await openConversation(page, conversationId)
      : await gotoHome(page);
    if (options.workIq !== null) await setWorkIq(page, options.workIq);
    const stateBeforeSend = await readPageState(page);
    if (!stateBeforeSend.signedIn) throw authError();

    const printer = options.stream ? createStreamPrinter(options.plain) : null;
    let result;
    try {
      result = await sendPrompt(page, prompt, {
        timeoutMs: options.timeoutMs ?? DEFAULT_RESPONSE_TIMEOUT_MS,
        onUpdate: printer ? (markdown) => printer.update(markdown) : null,
      });
    } catch (error) {
      if (error && error.conversationId) rememberSafely(paths, { id: error.conversationId });
      throw error;
    }

    rememberSafely(paths, {
      id: result.conversationId,
      title: result.title || (stateBeforeSend.title !== 'Microsoft Copilot' ? stateBeforeSend.title : undefined),
      url: result.conversationUrl,
    });

    if (options.json) {
      printJson(publicResult(result));
    } else if (printer) {
      printer.finish(result.text);
    } else {
      const answer = options.plain ? markdownToPlain(result.text) : result.text;
      out(answer);
      if (answer && !answer.endsWith('\n')) out('\n');
    }
    return EXIT.OK;
  } finally {
    await disconnect(connection.browser);
  }
}

async function runStatus(args, env) {
  const { options } = args;
  if (options.help) {
    out(HELP_TEXT);
    return EXIT.OK;
  }
  const connection = await ensureBrowser(env);
  const page = await getContext(connection.browser).newPage();
  try {
    let state = null;
    let signedIn = false;
    try {
      state = await gotoHome(page, { timeoutMs: 30_000, launchTimeoutMs: 60_000 });
      signedIn = true;
      const identityDeadline = Date.now() + 10_000;
      while (Date.now() < identityDeadline && (!state.account || !state.plan)) {
        await sleep(200);
        state = await readPageState(page);
      }
    } catch (error) {
      if (!(error instanceof CliError) || error.exitCode !== EXIT.AUTH) throw error;
      state = await readPageState(page).catch(() => null);
    }
    const saved = loadState(connection.paths);
    const payload = {
      signedIn,
      browserRunning: true,
      account: signedIn ? state?.account ?? null : null,
      plan: signedIn ? state?.plan ?? null : null,
      workIq: signedIn ? state?.workIq ?? null : null,
      model: signedIn ? state?.model ?? null : null,
      profileDir: connection.paths.profileDir,
      lastConversationId: saved.lastConversationId ?? null,
      lastConversationTitle: saved.lastTitle ?? null,
    };
    if (options.json) {
      printJson(payload);
    } else if (signedIn) {
      out(
        `${accountLine(payload)}\n` +
          `Work IQ: ${formatStateValue(payload.workIq)}\n` +
          `Model: ${payload.model || 'unknown'}\n` +
          `Browser: running (dedicated copilot365 Chrome)\n` +
          `Profile: ${payload.profileDir}\n` +
          `Last conversation: ${payload.lastConversationId || '(none)'}${payload.lastConversationTitle ? ` — ${payload.lastConversationTitle}` : ''}\n`,
      );
    } else {
      out(
        'Signed in: no\n' +
          'Browser: running (dedicated copilot365 Chrome)\n' +
          `Profile: ${payload.profileDir}\n` +
          'Run "copilot365 login" to sign in.\n',
      );
    }
    return signedIn ? EXIT.OK : EXIT.AUTH;
  } finally {
    await page.close().catch(() => {});
    await disconnect(connection.browser);
  }
}

async function runLogin(args, env) {
  const { options } = args;
  if (options.help) {
    out(HELP_TEXT);
    return EXIT.OK;
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const connection = await ensureBrowser(env);
  const page = await getWorkingPage(getContext(connection.browser));
  let keepPage = false;
  try {
    let state = await readPageState(page).catch(() => null);
    if (!(state && state.signedIn)) {
      const currentUrl = page.url();
      if (!currentUrl.startsWith(ORIGIN) && !currentUrl.includes('microsoftonline.com')) {
        try {
          await page.goto(ORIGIN, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        } catch (error) {
          throw new CliError(`Could not open Microsoft Copilot: ${error.message}`, {
            exitCode: EXIT.BROWSER,
            cause: error,
          });
        }
        state = await readPageState(page).catch(() => null);
      }
    }
    await page.bringToFront().catch(() => {});
    if (!(state && state.signedIn && state.hasEditor)) {
      err(
        'A Chrome window for copilot365 is open.\n' +
          'Sign in there with the Microsoft 365 Copilot work account. Waiting for sign-in...\n' +
          '(Press Ctrl+C to cancel. The session is saved for later commands.)\n',
      );
      const startedAt = Date.now();
      let lastHost = state?.host || '';
      let progressed = false;
      let signInClicks = 0;
      while (Date.now() - startedAt < timeoutMs) {
        if (page.isClosed()) throw browserError('The Copilot sign-in window was closed before sign-in finished.');
        state = await readPageState(page).catch(() => null);
        if (state && state.signedIn && state.hasEditor) break;
        if (signInClicks === 0 && state && state.signInVisible && !state.onLoginHost) {
          if (await clickSignIn(page)) {
            signInClicks = 1;
          }
        }
        if (state?.host && state.host !== lastHost) {
          lastHost = state.host;
          if (!progressed && state.host.includes('microsoftonline')) {
            progressed = true;
            err('Microsoft sign-in page detected. Complete the sign-in in Chrome.\n');
          }
        }
        await sleep(1500);
      }
      if (!(state && state.signedIn && state.hasEditor)) {
        throw timeoutError(`Timed out waiting for sign-in after ${Math.round(timeoutMs / 1000)}s. Run "copilot365 login" again.`);
      }
      const identityDeadline = Date.now() + 10_000;
      while (Date.now() < identityDeadline && (!state.account || !state.plan)) {
        await sleep(200);
        state = (await readPageState(page).catch(() => null)) || state;
      }
    }
    const profileDeadline = Date.now() + 10_000;
    while (Date.now() < profileDeadline && (!state.account || !state.plan)) {
      await sleep(200);
      state = (await readPageState(page).catch(() => null)) || state;
    }
    keepPage = true;
    const payload = {
      signedIn: true,
      account: state.account || null,
      plan: state.plan || null,
      workIq: state.workIq ?? null,
      model: state.model || null,
    };
    if (options.json) printJson(payload);
    else out(`${accountLine(payload)}\n`);
    return EXIT.OK;
  } finally {
    if (!keepPage) await page.close().catch(() => {});
    await disconnect(connection.browser);
  }
}

async function runConversations(args, env) {
  const { options } = args;
  if (options.help) {
    out(HELP_TEXT);
    return EXIT.OK;
  }
  const connection = await ensureBrowser(env);
  const page = await getContext(connection.browser).newPage();
  try {
    await gotoHome(page);
    await sleep(500);
    const items = (await getRecentConversations(page)).slice(0, options.limit);
    if (options.json) {
      printJson(items);
    } else if (!items.length) {
      out('No recent conversations found in the Copilot sidebar.\n');
    } else {
      for (const item of items) out(`${item.id}  ${item.title}\n`);
    }
    return EXIT.OK;
  } finally {
    await page.close().catch(() => {});
    await disconnect(connection.browser);
  }
}

async function runStop(args, env) {
  const { options } = args;
  if (options.help) {
    out(HELP_TEXT);
    return EXIT.OK;
  }
  const result = await stopBrowser(env);
  if (options.json) printJson({ stopped: result.stopped });
  else out(result.stopped ? 'Copilot 365 browser stopped.\n' : 'Copilot 365 browser was not running.\n');
  return EXIT.OK;
}

async function runLogout(args, env) {
  const { options } = args;
  if (options.help) {
    out(HELP_TEXT);
    return EXIT.OK;
  }
  const paths = getPaths(env);
  await stopBrowser(env);
  let removedProfile = false;
  let removedState = false;
  try {
    if (fs.existsSync(paths.profileDir)) {
      fs.rmSync(paths.profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
      removedProfile = true;
    }
    fs.rmSync(paths.endpointFile, { force: true });
    fs.rmSync(paths.pidFile, { force: true });
    if (fs.existsSync(paths.stateFile)) {
      fs.rmSync(paths.stateFile, { force: true });
      removedState = true;
    }
  } catch (error) {
    throw new CliError(`Could not remove the local copilot365 profile: ${error.message}`, {
      exitCode: EXIT.ERROR,
      cause: error,
    });
  }
  if (options.json) printJson({ loggedOut: true, removedProfile, removedState });
  else out('Signed out locally. The saved Copilot 365 session was removed from this computer.\n');
  return EXIT.OK;
}

const CHAT_HELP = [
  '/new                 Start a fresh Copilot conversation',
  '/id                  Show the current conversation ID',
  '/status              Show account, plan, Work IQ, and model',
  '/workiq on|off       Turn Work IQ on or off',
  '/help                Show these commands',
  '/exit or /quit       Leave chat',
].join('\n');

async function runChat(args, env) {
  const { options } = args;
  if (options.help) {
    out(HELP_TEXT);
    return EXIT.OK;
  }
  const paths = getPaths(env);
  let conversationId = options.conversationId || null;
  if (!conversationId && options.continueChat) {
    const state = loadState(paths);
    if (!state.lastConversationId) {
      throw usageError('No previous conversation is saved. Start "copilot365 chat" without --continue first.');
    }
    conversationId = state.lastConversationId;
  }

  const connection = await ensureBrowser(env);
  const page = await getWorkingPage(getContext(connection.browser));
  let rl;
  try {
    if (conversationId) await openConversation(page, conversationId);
    else await gotoHome(page);
    if (options.workIq !== null) await setWorkIq(page, options.workIq);
    let state = await readPageState(page);
    if (!state.signedIn) throw authError();

    const interactive = Boolean(process.stdin.isTTY);
    if (interactive) {
      err(
        `Copilot 365 chat · ${state.account || 'work account'}${state.plan ? ` · ${state.plan}` : ''}\n` +
          'Type /help for commands, /exit to quit.\n',
      );
    }
    rl = readline.createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: interactive,
      prompt: 'copilot365> ',
    });
    rl.on('SIGINT', () => {
      rl.close();
    });
    if (interactive) rl.prompt();

    for await (const rawLine of rl) {
      const line = rawLine.replace(/\r$/, '');
      const trimmed = line.trim();
      if (!trimmed) {
        if (interactive) rl.prompt();
        continue;
      }

      if (trimmed.startsWith('/')) {
        const [rawCommand, ...rest] = trimmed.slice(1).split(/\s+/);
        const chatCommand = rawCommand.toLowerCase();
        if (chatCommand === 'exit' || chatCommand === 'quit') {
          rl.close();
          break;
        }
        if (chatCommand === 'help') {
          err(`${CHAT_HELP}\n`);
        } else if (chatCommand === 'new') {
          await gotoHome(page);
          conversationId = null;
          state = await readPageState(page);
          err('Started a new conversation.\n');
        } else if (chatCommand === 'id') {
          const id = conversationIdFromUrl(page.url());
          err(id ? `Conversation: ${id}\n` : 'No conversation yet.\n');
        } else if (chatCommand === 'status') {
          const current = await readPageState(page);
          err(
            `Account: ${current.account || 'unknown'}\n` +
              `Plan: ${current.plan || 'unknown'}\n` +
              `Work IQ: ${formatStateValue(current.workIq)}\n` +
              `Model: ${current.model || 'unknown'}\n`,
          );
        } else if (chatCommand === 'workiq') {
          const value = (rest[0] || '').toLowerCase();
          if (!['on', 'off'].includes(value)) {
            err('Usage: /workiq on|off\n');
          } else {
            const result = await setWorkIq(page, value === 'on');
            err(`Work IQ is ${result ? 'on' : 'off'}.\n`);
          }
        } else {
          err(`Unknown chat command "/${rawCommand}". Type /help for the list.\n`);
        }
        if (interactive) rl.prompt();
        continue;
      }

      try {
        const printer = options.stream ? createStreamPrinter(options.plain) : null;
        const result = await sendPrompt(page, line, {
          timeoutMs: options.timeoutMs ?? DEFAULT_RESPONSE_TIMEOUT_MS,
          onUpdate: printer ? (markdown) => printer.update(markdown) : null,
        });
        conversationId = result.conversationId || conversationId;
        rememberSafely(paths, {
          id: result.conversationId,
          title: result.title || (state.title !== 'Microsoft Copilot' ? state.title : undefined),
          url: result.conversationUrl,
        });
        if (options.json) {
          out(`${JSON.stringify(publicResult(result))}\n`);
        } else if (printer) {
          printer.finish(result.text);
        } else {
          const answer = options.plain ? markdownToPlain(result.text) : result.text;
          out(answer);
          if (answer && !answer.endsWith('\n')) out('\n');
        }
        state = await readPageState(page).catch(() => state);
      } catch (error) {
        if (error && error.conversationId) rememberSafely(paths, { id: error.conversationId });
        if (error instanceof CliError && [EXIT.AUTH, EXIT.BROWSER].includes(error.exitCode)) {
          err(`copilot365: ${error.message}\n`);
          return error.exitCode;
        }
        err(`copilot365: ${error && error.message ? error.message : error}\n`);
        if (error instanceof CliError && error.exitCode === EXIT.TIMEOUT) {
          err('The conversation is still open; you can continue or type /new.\n');
        }
      }
      if (interactive) rl.prompt();
    }
    return EXIT.OK;
  } finally {
    if (rl) rl.close();
    await disconnect(connection.browser);
  }
}

function reportError(error, env) {
  if (error instanceof CliError) {
    err(`copilot365: ${error.message}\n`);
    if (error.exitCode === EXIT.AUTH && !/copilot365 login/.test(error.message)) {
      err('Run "copilot365 login" to sign in.\n');
    }
    if (env.COPILOT365_DEBUG && error.stack) err(`${error.stack}\n`);
    return error.exitCode;
  }
  err(`copilot365: ${error && error.message ? error.message : error}\n`);
  if (env.COPILOT365_DEBUG && error && error.stack) err(`${error.stack}\n`);
  return EXIT.ERROR;
}

export async function runCli(argv = process.argv.slice(2), env = process.env) {
  try {
    const parsed = parseArgv(argv);
    const command = parsed.command;
    if (command === 'help') {
      out(HELP_TEXT);
      return EXIT.OK;
    }
    if (command === 'version') {
      out(`${VERSION_TEXT}\n`);
      return EXIT.OK;
    }
    if (command === 'auto') {
      if (process.stdin.isTTY) {
        return await runChat({ options: parseChat([]).options }, env);
      }
      const input = (await readStdin()).replace(/\r\n?/g, '\n').trim();
      if (!input) {
        out(HELP_TEXT);
        return EXIT.OK;
      }
      return await runAsk({ options: parseChat([]).options, promptParts: [] }, env, input);
    }
    if (command === 'ask') return await runAsk(parsed.args, env);
    if (command === 'chat') return await runChat(parsed.args, env);
    if (command === 'login') return await runLogin(parsed.args, env);
    if (command === 'status') return await runStatus(parsed.args, env);
    if (command === 'conversations') return await runConversations(parsed.args, env);
    if (command === 'stop') return await runStop(parsed.args, env);
    if (command === 'logout') return await runLogout(parsed.args, env);
    throw usageError(`Unknown command "${command}". Run "copilot365 --help".`);
  } catch (error) {
    return reportError(error, env);
  }
}
