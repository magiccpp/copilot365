import {
  BASE_URL,
  DEFAULT_RESPONSE_TIMEOUT_MS,
  POLL_INTERVAL_MS,
  conversationUrl,
} from './config.js';
import { EXIT, CliError, authError, timeoutError, usageError } from './errors.js';
import { createMarkdownConverter, htmlToMarkdown, normalizeMarkdown } from './extract.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function conversationIdFromUrl(value) {
  if (!value) return null;
  const match = String(value).match(/\/chat\/conversation\/([0-9a-f-]{36})(?:[/?#]|$)/i);
  return match ? match[1] : null;
}

function pageStateInBrowser() {
  const visible = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const text = (el) => (el ? (el.innerText || el.textContent || '').trim() : '');

  const editors = [...document.querySelectorAll('[contenteditable="true"][role="textbox"]')].filter(visible);
  const editor = editors[0] || null;
  const nav = document.querySelector('[data-testid="nav-toggle-button"]');
  const modelButton = [...document.querySelectorAll('button[aria-label]')].find(
    (el) => visible(el) && /model selector/i.test(el.getAttribute('aria-label') || ''),
  );
  const workSwitch = [...document.querySelectorAll('button[role="switch"]')].find(
    (el) => visible(el) && /^work iq$/i.test((el.getAttribute('aria-label') || text(el)).trim()),
  );
  const footer = document.querySelector('[data-testid="nav-footer"]');
  const footerCta = footer ? footer.querySelector('[data-testid="nav-footer-cta"]') : null;
  const footerText = text(footerCta || footer);
  const accountNode = [...document.querySelectorAll('[aria-label]')]
    .filter(visible)
    .find((el) => /,\s*Work account\s*$/i.test(el.getAttribute('aria-label') || ''));
  const avatar = document.querySelector('#user-account-avatar');
  const account = accountNode
    ? accountNode.getAttribute('aria-label').replace(/,\s*Work account\s*$/i, '').trim()
    : (avatar && (avatar.getAttribute('aria-label') || text(avatar)).trim()) ||
      (footerText.split(/\n+/).map((line) => line.trim()).filter(Boolean)[0] || null);
  const plan =
    footerText
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .find((line) => /copilot|premium|basic|m365/i.test(line)) || null;

  const lastMessages = [...document.querySelectorAll('[data-testid="lastChatMessage"]')].filter(visible);
  const last = lastMessages[lastMessages.length - 1] || null;
  const markdown = last ? last.querySelector('[data-testid="markdown-reply"]') : null;
  const replyHtml = markdown ? markdown.innerHTML : '';
  const replyText = text(last);

  const stopButton = [...document.querySelectorAll('button')].find((el) => {
    if (!visible(el)) return false;
    const label = `${el.getAttribute('aria-label') || ''} ${text(el)}`.trim();
    return /^stop\b/i.test(label) && /generat|respond|answer/i.test(label);
  });
  const alerts = [...document.querySelectorAll('[role="alert"]')]
    .filter(visible)
    .map(text)
    .filter(Boolean)
    .slice(-3);
  const signIn = [...document.querySelectorAll('button, a, [role="button"]')].find(
    (el) => visible(el) && /^sign in$/i.test(text(el)),
  );

  return {
    url: location.href,
    title: document.title,
    host: location.hostname,
    onLoginHost: /(^|\.)(login\.microsoftonline\.com|login\.live\.com|login\.microsoft\.com)$/i.test(location.hostname),
    signedIn: !!(nav && visible(nav)) || !!(modelButton && editor),
    hasEditor: !!editor,
    editorLabel: editor ? editor.getAttribute('aria-label') : null,
    signInVisible: !!signIn,
    account,
    plan,
    workIq: workSwitch ? workSwitch.getAttribute('aria-checked') === 'true' : null,
    workIqAvailable: !!workSwitch,
    model: modelButton
      ? text(modelButton).split(/\n+/)[0] || (modelButton.getAttribute('aria-label') || '').split(',')[0]
      : null,
    lastMessageId: markdown ? markdown.getAttribute('data-message-id') : null,
    replyHtml,
    replyText,
    stopVisible: !!stopButton,
    stopLabel: stopButton ? stopButton.getAttribute('aria-label') || text(stopButton) : null,
    alerts,
  };
}

export async function readPageState(page) {
  return page.evaluate(pageStateInBrowser);
}

async function safeReadPageState(page) {
  try {
    return await readPageState(page);
  } catch {
    return null;
  }
}

export async function waitForSignedIn(
  page,
  { timeoutMs = 30_000, landingGraceMs = 2500, loginHostGraceMs = landingGraceMs } = {},
) {
  const start = Date.now();
  let landingSince = null;
  let loginHostSince = null;
  while (Date.now() - start < timeoutMs) {
    const state = await safeReadPageState(page);
    if (state && state.signedIn && state.hasEditor) return state;
    if (state && state.onLoginHost) {
      landingSince = null;
      if (loginHostSince === null) loginHostSince = Date.now();
      if (Date.now() - loginHostSince > loginHostGraceMs) throw authError();
    } else if (state && state.signInVisible) {
      loginHostSince = null;
      if (landingSince === null) landingSince = Date.now();
      if (Date.now() - landingSince > landingGraceMs) throw authError();
    } else {
      landingSince = null;
      loginHostSince = null;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  const state = await safeReadPageState(page);
  if (state && (state.onLoginHost || state.signInVisible)) throw authError();
  throw timeoutError(`Copilot did not become ready within ${Math.round(timeoutMs / 1000)}s.`);
}

export async function clickSignIn(page) {
  const button = page
    .locator('button, a, [role="button"]')
    .filter({ hasText: /^Sign in$/ })
    .filter({ visible: true })
    .first();
  let available = false;
  try {
    available = (await button.count()) > 0;
  } catch {
    available = false;
  }
  if (!available) return false;
  await button.click({ timeout: 8000 }).catch(() => {});
  return true;
}

export async function gotoHome(page, { timeoutMs = 45_000, launchTimeoutMs = 60_000 } = {}) {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: launchTimeoutMs });
  try {
    await waitForSignedIn(page, { timeoutMs: Math.min(timeoutMs, 15_000), landingGraceMs: 1200 });
  } catch (error) {
    if (!(error instanceof CliError) || error.exitCode !== EXIT.AUTH) throw error;
    const clicked = await clickSignIn(page);
    if (!clicked) throw error;
    // The browser's persistent Microsoft sign-in cookie often completes this
    // silently. If interactive auth is required this throws a clear auth error.
    await waitForSignedIn(page, {
      timeoutMs: Math.min(timeoutMs, 20_000),
      landingGraceMs: 12_000,
      loginHostGraceMs: 12_000,
    });
  }
  return waitForShellHydrated(page);
}

async function waitForShellHydrated(page, { timeoutMs = 15_000, fallbackAfterMs = 8000 } = {}) {
  const startedAt = Date.now();
  let latest = null;
  while (Date.now() - startedAt < timeoutMs) {
    const state = await safeReadPageState(page);
    if (state && state.signedIn && state.hasEditor) {
      latest = state;
      // The plan label is populated by the shell after the composer first
      // paints. Waiting for it avoids typing into a half-initialized editor.
      if (state.plan) return state;
      if (Date.now() - startedAt >= fallbackAfterMs) return state;
    }
    await sleep(200);
  }
  return latest || readPageState(page);
}

async function waitForConversationReady(page, { timeoutMs = 60_000 } = {}) {
  const start = Date.now();
  let lastState = null;
  while (Date.now() - start < timeoutMs) {
    const state = await safeReadPageState(page);
    if (state) {
      lastState = state;
      if (state.signedIn && state.hasEditor && state.lastMessageId && state.replyText.trim() && !state.stopVisible) {
        return state;
      }
      if (state.onLoginHost || state.signInVisible) throw authError();
    }
    await sleep(POLL_INTERVAL_MS);
  }
  const detail = lastState && lastState.alerts.length ? ` Page message: ${lastState.alerts.join(' ')}` : '';
  throw timeoutError(`The conversation did not finish loading within ${Math.round(timeoutMs / 1000)}s.${detail}`);
}

export async function gotoConversation(page, conversationId, { timeoutMs = 60_000, navigationTimeoutMs = 60_000 } = {}) {
  const url = conversationUrl(conversationId);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: navigationTimeoutMs });
  await waitForSignedIn(page, { timeoutMs: 30_000 });
  await waitForShellHydrated(page);
  const state = await waitForConversationReady(page, { timeoutMs });
  if (conversationIdFromUrl(page.url()) !== conversationId) {
    throw new CliError(
      `Copilot did not open conversation ${conversationId}. It may have been deleted or belong to another account.`,
      { exitCode: EXIT.BROWSER },
    );
  }
  return state;
}

/**
 * Continue a conversation the way a person would: reuse the live tab when it
 * is already there, otherwise open it from the Recent sidebar. Copilot keeps
 * the same thread when resumed inside the app, while a cold reload can fork a
 * new thread; the sidebar click is therefore tried before a direct URL.
 */
export async function openConversation(page, conversationId, options = {}) {
  const timeoutMs = options.timeoutMs ?? 60_000;
  if (conversationIdFromUrl(page.url()) === conversationId) {
    await waitForShellHydrated(page, { timeoutMs: 5000 });
    return waitForConversationReady(page, { timeoutMs });
  }

  await gotoHome(page);
  const link = page.locator(`a[href*="/chat/conversation/${conversationId}"]:visible`).first();
  let linkAvailable = false;
  for (let i = 0; i < 15; i++) {
    try {
      linkAvailable = (await link.count()) > 0;
    } catch {
      linkAvailable = false;
    }
    if (linkAvailable) break;
    await sleep(200);
  }
  if (linkAvailable) {
    try {
      await link.click({ timeout: 8000 });
      await page.waitForFunction(
        (expected) => {
          const match = location.pathname.match(/\/chat\/conversation\/([0-9a-f-]{36})(?:\/|$)/i);
          return !!match && match[1].toLowerCase() === expected;
        },
        conversationId.toLowerCase(),
        { timeout: 15_000 },
      );
      if (conversationIdFromUrl(page.url()) === conversationId) {
        await waitForShellHydrated(page);
        return await waitForConversationReady(page, { timeoutMs });
      }
    } catch (error) {
      if (error instanceof CliError && error.exitCode === EXIT.AUTH) throw error;
      // Fall back to opening the saved URL directly.
    }
  }
  return gotoConversation(page, conversationId, options);
}

export async function setWorkIq(page, desired) {
  const toggle = page.getByRole('switch', { name: 'Work IQ' });
  let count = 0;
  try {
    count = await toggle.count();
  } catch {
    count = 0;
  }
  if (count === 0) {
    throw new CliError('Could not find the Work IQ switch on the Copilot page. The site UI may have changed.', {
      exitCode: EXIT.BROWSER,
    });
  }
  const control = toggle.first();
  const read = async () => (await control.getAttribute('aria-checked')) === 'true';
  if ((await read()) === desired) return desired;
  await control.click({ timeout: 10_000 });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if ((await read()) === desired) return desired;
    await sleep(POLL_INTERVAL_MS);
  }
  throw new CliError(`Copilot did not switch Work IQ ${desired ? 'on' : 'off'}.`, { exitCode: EXIT.BROWSER });
}

export async function getRecentConversations(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!el) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const result = [];
    const seen = new Set();
    const anchors = [...document.querySelectorAll('a[href*="/chat/conversation/"]')].filter(visible);
    for (const anchor of anchors) {
      const href = anchor.getAttribute('href') || '';
      const match = href.match(/\/chat\/conversation\/([0-9a-f-]{36})(?:[/?#]|$)/i);
      if (!match || seen.has(match[1])) continue;
      seen.add(match[1]);
      const title =
        (anchor.innerText || '')
          .split(/\n+/)
          .map((line) => line.trim())
          .filter((line) => line && !/^press tab to access/i.test(line))[0] ||
        anchor.getAttribute('aria-label') ||
        anchor.getAttribute('title') ||
        '(untitled)';
      result.push({ id: match[1], title, url: `https://copilot.cloud.microsoft/chat/conversation/${match[1]}` });
    }
    return result;
  });
}

export async function sendPrompt(
  page,
  prompt,
  {
    timeoutMs = DEFAULT_RESPONSE_TIMEOUT_MS,
    onUpdate = null,
    converter = createMarkdownConverter(),
    pollIntervalMs = POLL_INTERVAL_MS,
  } = {},
) {
  const cleanPrompt = String(prompt ?? '').replace(/\r\n?/g, '\n').trim();
  if (!cleanPrompt) throw usageError('The prompt is empty.');

  const editor = page.locator('[contenteditable="true"][role="textbox"]:visible').first();
  try {
    await editor.waitFor({ state: 'visible', timeout: 30_000 });
  } catch {
    const state = await safeReadPageState(page);
    if (state && (state.signInVisible || state.onLoginHost || !state.signedIn)) throw authError();
    throw new CliError('Could not find the Copilot message box. The page may still be loading or its UI may have changed.', {
      exitCode: EXIT.BROWSER,
    });
  }

  const before = await readPageState(page);
  if (!before.signedIn) throw authError();
  const previousMessageId = before.lastMessageId || null;

  await editor.click({ timeout: 10_000 });
  await editor.fill(cleanPrompt);
  const sendButton = page.getByRole('button', { name: 'Send', exact: true }).first();
  let sentWithClick = false;
  try {
    await sendButton.waitFor({ state: 'visible', timeout: 4000 });
    if (await sendButton.isEnabled()) {
      await sendButton.click({ timeout: 5000 });
      sentWithClick = true;
    }
  } catch {
    sentWithClick = false;
  }
  if (!sentWithClick) {
    await page.waitForTimeout(150);
    await page.keyboard.press('Enter');
  }
  const startedAt = Date.now();

  let lastHtml = null;
  let lastMarkdown = '';
  let latestState = before;
  let completePolls = 0;
  let sawStop = false;
  let sawNewReply = false;

  const report = async (markdown) => {
    if (typeof onUpdate === 'function') {
      try {
        await onUpdate(markdown);
      } catch {
        // Rendering output must never abort the Copilot request.
      }
    }
  };

  while (true) {
    const state = await safeReadPageState(page);
    if (state) {
      latestState = state;
      if (state.stopVisible) sawStop = true;
      const isNew = !!state.lastMessageId && state.lastMessageId !== previousMessageId;
      if (isNew) {
        sawNewReply = true;
        let markdown = lastMarkdown;
        if (state.replyHtml && state.replyHtml !== lastHtml) {
          lastHtml = state.replyHtml;
          markdown = htmlToMarkdown(state.replyHtml, converter);
        } else if (!state.replyHtml && state.replyText && state.replyText !== lastMarkdown) {
          markdown = normalizeMarkdown(state.replyText);
        }
        if (markdown && markdown !== lastMarkdown) {
          lastMarkdown = markdown;
          await report(markdown);
        }
        if (markdown && !state.stopVisible) {
          completePolls += 1;
          if (completePolls >= 2) break;
        } else {
          completePolls = 0;
        }
      }
    }
    if (Date.now() - startedAt > timeoutMs) {
      const partialState = latestState || {};
      const id = conversationIdFromUrl(partialState.url || page.url());
      const alertText = partialState.alerts && partialState.alerts.length ? ` Copilot showed: ${partialState.alerts.join(' ')}` : '';
      throw timeoutError(
        `Copilot did not finish replying within ${Math.round(timeoutMs / 1000)}s.${alertText}`,
        {
          conversationId: id,
          partialText: lastMarkdown,
          conversationUrl: id ? conversationUrl(id) : undefined,
        },
      );
    }
    await sleep(pollIntervalMs);
  }

  let finalState = latestState;
  const titleDeadline = Date.now() + 2500;
  while (true) {
    try {
      finalState = await readPageState(page);
    } catch {
      // Keep the last successful snapshot if the page is still settling.
    }
    if (finalState.title && finalState.title !== 'Microsoft Copilot') break;
    if (Date.now() >= titleDeadline) break;
    await sleep(250);
  }
  if (finalState.lastMessageId && finalState.lastMessageId !== previousMessageId && finalState.replyHtml) {
    const finalMarkdown = htmlToMarkdown(finalState.replyHtml, converter);
    if (finalMarkdown && finalMarkdown !== lastMarkdown) {
      lastMarkdown = finalMarkdown;
      await report(lastMarkdown);
    }
  }
  if (!lastMarkdown && finalState.replyText) {
    lastMarkdown = normalizeMarkdown(finalState.replyText);
  }

  const conversationId = conversationIdFromUrl(finalState.url) || conversationIdFromUrl(page.url());
  return {
    text: lastMarkdown,
    conversationId,
    conversationUrl: conversationId ? conversationUrl(conversationId) : finalState.url,
    title: finalState.title && finalState.title !== 'Microsoft Copilot' ? finalState.title : null,
    account: finalState.account,
    plan: finalState.plan,
    workIq: finalState.workIq,
    model: finalState.model,
    messageId: finalState.lastMessageId,
    elapsedMs: Date.now() - startedAt,
    sawGeneratingIndicator: sawStop,
    sawNewReply,
  };
}
