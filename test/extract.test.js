import test from 'node:test';
import assert from 'node:assert/strict';
import { htmlToMarkdown, markdownToPlain, normalizeMarkdown } from '../src/extract.js';

const CODE = [
  '<pre><code>',
  'function add(a, b) {',
  '  return a + b;',
  '}',
  '</code></pre>',
].join('\n');

test('headings, emphasis, compact bullets, and tables become Markdown', () => {
  const html = [
    '<h2>Formatting Test</h2>',
    '<ul><li>This is a <strong>bold</strong> word.</li><li>Second item</li></ul>',
    '<table><thead><tr><th>Name</th><th>Value</th></tr></thead>',
    '<tbody><tr><td>First</td><td>1</td></tr><tr><td>Second</td><td>2</td></tr></tbody></table>',
  ].join('');
  const markdown = htmlToMarkdown(html);
  assert.match(markdown, /^## Formatting Test$/m);
  assert.match(markdown, /^- This is a \*\*bold\*\* word\.$/m);
  assert.match(markdown, /^- Second item$/m);
  assert.match(markdown, /^\| Name \| Value \|$/m);
  assert.match(markdown, /^\| First \| 1 \|$/m);
});

test('ordinary code fences, links, inline code, and underscores stay readable', () => {
  const html = `<p>See <a href="https://example.com/docs">docs</a> and <code>foo_bar</code>.</p>${CODE}`;
  const markdown = htmlToMarkdown(html);
  assert.match(markdown, /See \[docs\]\(https:\/\/example\.com\/docs\) and `foo_bar`\./);
  assert.match(markdown, /```\nfunction add\(a, b\) \{/);
  assert.equal(markdown.includes('\\_'), false);
  assert.equal(markdown.includes('\\*'), false);
});

test('Copilot syntax-widget code blocks use their hidden source and aria language', () => {
  const html = [
    '<p>Example:</p>',
    '<div class="widget">',
    '  <span id="code-block-text-_r_1_" hidden="">const x = 1;\nconsole.log(x);</span>',
    '  <div id="code-block-host-_r_1_" role="group" aria-label="JavaScript code block">',
    '    <button aria-label="Copy code">Copy code</button><span>const</span><span>x</span>',
    '  </div>',
    '</div>',
    '<p>Done.</p>',
  ].join('');
  const markdown = htmlToMarkdown(html);
  assert.match(markdown, /```javascript\nconst x = 1;\nconsole\.log\(x\);\n```/);
  assert.equal(markdown.includes('Copy code'), false);
});

test('a code block containing backticks gets a longer fence', () => {
  const html = [
    '<div>',
    '<span id="code-block-text-a" hidden="">line one\n```\nline three</span>',
    '<div id="code-block-host-a" aria-label="Markdown code block"></div>',
    '</div>',
  ].join('');
  const markdown = htmlToMarkdown(html);
  assert.match(markdown, /^````markdown\nline one\n```\nline three\n````$/m);
});

test('UI buttons and SVG icons do not leak into the answer', () => {
  const html = '<p>Answer <button>Copy Response</button><svg><text>icon</text></svg>text.</p>';
  assert.equal(htmlToMarkdown(html), 'Answer text.');
});

test('plain output removes common Markdown syntax and keeps code/table text', () => {
  const markdown = '## Title\n\n- **Bold** and `code`\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```js\nlet x = 1;\n```';
  const plain = markdownToPlain(markdown);
  assert.match(plain, /^Title$/m);
  assert.match(plain, /^- Bold and code$/m);
  assert.match(plain, /^A \| B$/m);
  assert.match(plain, /^1 \| 2$/m);
  assert.match(plain, /let x = 1;/);
  assert.equal(plain.includes('**'), false);
});

test('normalization trims trailing whitespace and excess blank lines', () => {
  assert.equal(normalizeMarkdown('a  \r\n\r\n\r\n\r\nb \r\n'), 'a\n\nb');
  assert.equal(normalizeMarkdown(''), '');
});
