import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { findChrome, getPaths } from './config.js';
import { browserError } from './errors.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function parseEndpointFile(text) {
  const [rawPort, wsPath] = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !wsPath || !wsPath.startsWith('/')) return null;
  return { port, wsPath, url: `ws://127.0.0.1:${port}${wsPath}` };
}

function readEndpoint(paths) {
  try {
    return parseEndpointFile(fs.readFileSync(paths.endpointFile, 'utf8'));
  } catch {
    return null;
  }
}

function readPid(paths) {
  try {
    const pid = Number(fs.readFileSync(paths.pidFile, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function processName(pid) {
  try {
    if (process.platform === 'win32') {
      const result = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
      });
      if (result.status !== 0) return null;
      const match = result.stdout.match(/^"([^"]+)"/);
      return match ? match[1].toLowerCase() : null;
    }
    const result = spawnSync('ps', ['-p', String(pid), '-o', 'comm='], {
      encoding: 'utf8',
      timeout: 4000,
    });
    if (result.status !== 0) return null;
    return result.stdout.trim().toLowerCase();
  } catch {
    return null;
  }
}

function isOurChromeProcess(pid) {
  if (!pid) return false;
  const name = processName(pid);
  if (name) return /^(chrome|msedge|chromium)(\.exe)?$/.test(name);
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killProcessTree(pid) {
  if (!isOurChromeProcess(pid)) return false;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 8000,
      });
    } else {
      process.kill(pid, 'SIGTERM');
    }
    return true;
  } catch {
    return false;
  }
}

async function connectEndpoint(endpoint, timeout = 8000) {
  const browser = await chromium.connectOverCDP(endpoint.url, { timeout });
  if (!browser.isConnected()) {
    await browser.close().catch(() => {});
    throw new Error('CDP connection closed immediately');
  }
  return browser;
}

async function connectIfRunning(paths) {
  const endpoint = readEndpoint(paths);
  if (!endpoint) return null;
  try {
    return { browser: await connectEndpoint(endpoint), endpoint: endpoint.url, launched: false };
  } catch {
    return null;
  }
}

function chromeArgs(paths) {
  return [
    '--remote-debugging-port=0',
    `--user-data-dir=${paths.profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-mode',
    '--disable-session-crashed-bubble',
    '--hide-crash-restore-bubble',
    '--start-maximized',
    '--window-size=1500,980',
    '--lang=en-US',
    'about:blank',
  ];
}

async function launchAndConnect(paths, chromePath) {
  fs.mkdirSync(paths.profileDir, { recursive: true });
  fs.rmSync(paths.endpointFile, { force: true });

  let child;
  try {
    child = spawn(chromePath, chromeArgs(paths), {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
    fs.writeFileSync(paths.pidFile, `${child.pid}\n`, 'utf8');
  } catch (error) {
    throw browserError(`Could not start Chrome (${chromePath}): ${error.message}`, error);
  }

  let exited = false;
  let exitCode = null;
  child.once('exit', (code) => {
    exited = true;
    exitCode = code;
  });

  const deadline = Date.now() + 25_000;
  let lastConnectError = null;
  while (Date.now() < deadline) {
    const endpoint = readEndpoint(paths);
    if (endpoint) {
      try {
        const browser = await connectEndpoint(endpoint, 8000);
        return { browser, endpoint: endpoint.url, launched: true, pid: child.pid };
      } catch (error) {
        lastConnectError = error;
      }
    }
    if (exited && !readEndpoint(paths)) {
      // The initial process may have handed off to an already-running browser
      // for this same profile. Give the existing endpoint one more chance.
      await sleep(500);
      const handedOff = await connectIfRunning(paths);
      if (handedOff) return handedOff;
      throw browserError(
        `Chrome exited before Copilot 365 could attach (exit code ${exitCode ?? 'unknown'}). ` +
          'If you are running inside a restricted sandbox, run the CLI from a normal PowerShell or terminal window.',
      );
    }
    await sleep(200);
  }

  throw browserError(
    'Chrome did not open a local automation endpoint in time. ' +
      'Close any stuck copilot365 Chrome window with "copilot365 stop" and try again' +
      (lastConnectError ? ` (${lastConnectError.message})` : '.'),
  );
}

/**
 * Reuse the CLI's dedicated Chrome if it is running, otherwise launch it.
 * The browser stays alive after the returned connection is closed.
 */
export async function ensureBrowser(env = process.env) {
  const paths = getPaths(env);
  const existing = await connectIfRunning(paths);
  if (existing) return { ...existing, paths };

  const oldPid = readPid(paths);
  if (oldPid && isOurChromeProcess(oldPid)) {
    // The CLI's own browser can be left with a missing/stale port file after
    // an unclean shutdown. Wait briefly, then recover by restarting just that
    // dedicated process (never the user's normal Chrome).
    for (let i = 0; i < 10; i++) {
      await sleep(300);
      const connected = await connectIfRunning(paths);
      if (connected) return { ...connected, paths };
    }
    killProcessTree(oldPid);
    await sleep(800);
  }
  fs.rmSync(paths.endpointFile, { force: true });
  fs.rmSync(paths.pidFile, { force: true });

  const chromePath = findChrome(env);
  if (!chromePath) {
    throw browserError(
      'Google Chrome or Microsoft Edge was not found. Install Chrome, or set COPILOT365_CHROME to its executable path.',
    );
  }
  const launched = await launchAndConnect(paths, chromePath);
  return { ...launched, paths };
}

/** Open the dedicated Chrome without needing a connection (used by `login`). */
export async function launchIdle(env = process.env) {
  const connection = await ensureBrowser(env);
  await connection.browser.close().catch(() => {});
  return { paths: connection.paths, launched: connection.launched };
}

export async function disconnect(browser) {
  if (!browser) return;
  try {
    await browser.close();
  } catch {
    // A disconnected or already-closed browser is fine here.
  }
}

export async function stopBrowser(env = process.env) {
  const paths = getPaths(env);
  let stopped = false;
  const connected = await connectIfRunning(paths);
  if (connected) {
    try {
      const session = connected.browser.newBrowserCDPSession
        ? await connected.browser.newBrowserCDPSession()
        : null;
      if (session) {
        await Promise.race([
          session.send('Browser.close').catch(() => {}),
          sleep(3000),
        ]);
      }
    } catch {
      // Fall back to terminating the dedicated process below.
    }
    await connected.browser.close().catch(() => {});
    stopped = true;
    await sleep(700);
  }

  const pid = readPid(paths);
  if (pid && isOurChromeProcess(pid)) {
    // If a graceful close has not exited yet (or the endpoint was stale), stop
    // only the dedicated browser process tree.
    for (let i = 0; i < 8; i++) {
      if (!isOurChromeProcess(pid)) break;
      await sleep(300);
    }
    if (isOurChromeProcess(pid)) stopped = killProcessTree(pid) || stopped;
    await sleep(500);
  }

  fs.rmSync(paths.endpointFile, { force: true });
  fs.rmSync(paths.pidFile, { force: true });
  return { stopped, paths };
}

export async function currentPageUrl(page) {
  try {
    return page.url();
  } catch {
    return null;
  }
}
