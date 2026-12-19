import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgv, parseDurationMs, parseAsk, parseChat } from '../src/args.js';

test('a bare argument is treated as an ask prompt', () => {
  const parsed = parseArgv(['Explain', 'this']);
  assert.equal(parsed.command, 'ask');
  assert.deepEqual(parsed.args.promptParts, ['Explain', 'this']);
  assert.equal(parsed.args.options.json, false);
  assert.equal(parsed.args.options.continueChat, false);
});

test('ask parses continuation, Work IQ, JSON, and timeout flags', () => {
  const parsed = parseArgv([
    'ask',
    '--json',
    '--continue',
    '--work-iq',
    'off',
    '--timeout',
    '3m',
    'hello',
    'world',
  ]);
  assert.equal(parsed.command, 'ask');
  assert.equal(parsed.args.options.json, true);
  assert.equal(parsed.args.options.continueChat, true);
  assert.equal(parsed.args.options.workIq, false);
  assert.equal(parsed.args.options.timeoutMs, 180000);
  assert.deepEqual(parsed.args.promptParts, ['hello', 'world']);
});

test('options accept equals syntax and a conversation URL', () => {
  const parsed = parseArgv([
    'ask',
    '--conversation=https://copilot.cloud.microsoft/chat/conversation/11111111-1111-1111-1111-111111111111?x=1',
    '--work-iq=on',
    '--timeout=90s',
    'follow up',
  ]);
  assert.equal(parsed.args.options.conversationId, '11111111-1111-1111-1111-111111111111');
  assert.equal(parsed.args.options.workIq, true);
  assert.equal(parsed.args.options.timeoutMs, 90000);
});

test('-- allows prompts that begin with a dash', () => {
  const parsed = parseArgv(['ask', '--', '-not-an-option']);
  assert.deepEqual(parsed.args.promptParts, ['-not-an-option']);
});

test('conflicting conversation targets and output modes are rejected', () => {
  assert.throws(() => parseAsk(['--new', '--continue', 'x']), /not both/);
  assert.throws(() => parseAsk(['--json', '--stream', 'x']), /not both/);
  assert.throws(() => parseAsk(['--bogus', 'x']), /Unknown option/);
  assert.throws(() => parseAsk(['--conversation', 'not-a-uuid', 'x']), /Invalid conversation/);
});

test('durations and command variants parse correctly', () => {
  assert.equal(parseDurationMs('180'), 180000);
  assert.equal(parseDurationMs('500ms'), 500);
  assert.equal(parseDurationMs('2h'), 7200000);
  assert.throws(() => parseDurationMs('0'), /positive duration/);
  assert.throws(() => parseDurationMs('soon'), /Invalid duration/);
  assert.equal(parseArgv(['status', '--json']).command, 'status');
  assert.equal(parseArgv(['status', '--json']).args.options.json, true);
  assert.equal(parseArgv(['chat']).command, 'chat');
  assert.throws(() => parseChat(['unexpected']), /does not take a prompt/);
  assert.equal(parseArgv(['--help']).command, 'help');
  assert.equal(parseArgv(['--version']).command, 'version');
});
