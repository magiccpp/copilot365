import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APP_NAME = 'copilot365';
export const VERSION = '0.1.0';
export const ORIGIN = 'https://copilot.cloud.microsoft';
export const HOME_URL = `${ORIGIN}/home`;
export const BASE_URL = `${ORIGIN}/`;
export const DEFAULT_RESPONSE_TIMEOUT_MS = 180_000;
export const DEFAULT_LOGIN_TIMEOUT_MS = 15 * 60_000;
export const POLL_INTERVAL_MS = 350;

export function getDataDir(env = process.env) {
  if (env.COPILOT365_HOME) return path.resolve(env.COPILOT365_HOME);
  if (process.platform === 'win32') {
    const base = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, APP_NAME);
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', APP_NAME);
  }
  return path.join(env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), APP_NAME);
}

export function getPaths(env = process.env) {
  const home = getDataDir(env);
  const profileDir = path.join(home, 'chrome-profile');
  return {
    home,
    profileDir,
    endpointFile: path.join(profileDir, 'DevToolsActivePort'),
    pidFile: path.join(home, 'chrome.pid'),
    stateFile: path.join(home, 'state.json'),
  };
}

export function getChromeCandidates(env = process.env) {
  const candidates = [];
  if (env.COPILOT365_CHROME) candidates.push(env.COPILOT365_CHROME);
  if (process.platform === 'win32') {
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(
      path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
      '/usr/bin/microsoft-edge-stable',
    );
  }
  return candidates;
}

export function findChrome(env = process.env) {
  if (env.COPILOT365_CHROME) {
    const explicit = path.resolve(env.COPILOT365_CHROME);
    if (!fs.existsSync(explicit)) {
      throw new Error(`COPILOT365_CHROME points to a file that does not exist: ${explicit}`);
    }
    return explicit;
  }
  for (const candidate of getChromeCandidates(env)) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function conversationUrl(id) {
  return `${ORIGIN}/chat/conversation/${encodeURIComponent(id)}`;
}
