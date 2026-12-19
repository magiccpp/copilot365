import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getPaths } from '../src/config.js';
import { loadState, parseConversationId, rememberConversation, saveState } from '../src/state.js';
import { parseEndpointFile } from '../src/browser.js';

const UUID = '11111111-1111-1111-1111-111111111111';

function tempPaths() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot365-test-'));
  return { dir, paths: getPaths({ COPILOT365_HOME: dir }) };
}

test('conversation references accept UUIDs and Copilot conversation URLs', () => {
  assert.equal(parseConversationId(UUID), UUID);
  assert.equal(parseConversationId(`  ${UUID}  `), UUID);
  assert.equal(parseConversationId(`https://copilot.cloud.microsoft/chat/conversation/${UUID}?x=1`), UUID);
  assert.equal(parseConversationId(`${UUID.toUpperCase()}`), UUID.toUpperCase());
  assert.equal(parseConversationId('not a conversation'), null);
  assert.equal(parseConversationId('https://example.com/chat/conversation/123'), null);
});

test('state round-trips and the remembered title is preserved on a title-less update', () => {
  const { dir, paths } = tempPaths();
  try {
    assert.deepEqual(loadState(paths), {});
    saveState(paths, { lastConversationId: UUID });
    assert.equal(loadState(paths).lastConversationId, UUID);
    rememberConversation(paths, { id: UUID, title: 'A useful title' });
    rememberConversation(paths, { id: UUID });
    assert.equal(loadState(paths).lastTitle, 'A useful title');
    assert.equal(loadState(paths).lastConversationUrl, `https://copilot.cloud.microsoft/chat/conversation/${UUID}`);
    rememberConversation(paths, { id: '22222222-2222-2222-2222-222222222222' });
    assert.equal(loadState(paths).lastTitle, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DevToolsActivePort parsing accepts only loopback endpoint files', () => {
  assert.deepEqual(parseEndpointFile('47228\n/devtools/browser/abc\n'), {
    port: 47228,
    wsPath: '/devtools/browser/abc',
    url: 'ws://127.0.0.1:47228/devtools/browser/abc',
  });
  assert.equal(parseEndpointFile(''), null);
  assert.equal(parseEndpointFile('0\n/devtools/browser/x'), null);
  assert.equal(parseEndpointFile('not-a-port\n/devtools/browser/x'), null);
  assert.equal(parseEndpointFile('9222\nmissing-leading-slash'), null);
});
