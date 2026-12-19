import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import domino from '@mixmark-io/domino';

function cleanCodeText(raw) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/^\n/, '')
    .replace(/\n+$/, '');
}

/**
 * Copilot's code widget exposes exact source in a hidden span and its language
 * in aria-label. Turndown collapses whitespace outside <pre>, so replace the
 * widget with a normal <pre><code> tree before handing the fragment to it.
 */
function preprocessCopilotHtml(html) {
  let document;
  try {
    document = domino.createDocument(`<body>${html}</body>`);
  } catch {
    return html;
  }
  if (!document || !document.body) return html;

  const widgets = Array.from(document.querySelectorAll('div')).filter((node) => {
    const children = Array.from(node.children || []);
    return (
      children.some((child) => child.nodeName.toUpperCase() === 'SPAN' && /^code-block-text-/.test(child.id || '')) &&
      children.some((child) => /^code-block-host-/.test(child.id || ''))
    );
  });
  for (const widget of widgets) {
    const children = Array.from(widget.children || []);
    const source = children.find(
      (child) => child.nodeName.toUpperCase() === 'SPAN' && /^code-block-text-/.test(child.id || ''),
    );
    const host = children.find((child) => /^code-block-host-/.test(child.id || ''));
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    const label = (host && host.getAttribute('aria-label')) || '';
    const match = label.match(/^(.*?)\s+code block$/i);
    if (match && match[1] && !/^(code|unknown)$/i.test(match[1])) {
      const language = match[1].toLowerCase().replace(/[^a-z0-9+#.-]+/g, '');
      if (language) code.setAttribute('class', `language-${language}`);
    }
    code.textContent = cleanCodeText(source ? source.textContent : '');
    pre.appendChild(code);
    widget.parentNode.replaceChild(pre, widget);
  }
  for (const code of Array.from(document.querySelectorAll('pre > code'))) {
    code.textContent = cleanCodeText(code.textContent);
  }
  return document.body.innerHTML;
}

export function createMarkdownConverter() {
  const converter = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    fence: '```',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined',
  });
  converter.use(gfm);
  converter.remove(['script', 'style', 'noscript', 'template']);
  // Keep the raw terminal output readable: Copilot text such as file names
  // (foo_bar) or tokens (CLI_OK) should not gain visible backslashes. Block
  // structure, links, lists, and code formatting are still emitted as Markdown
  // by Turndown's node rules.
  converter.escape = (string) => string;
  // Buttons/icons inside a Copilot answer are UI (copy code, source chips,
  // etc.), not part of the answer. Links/citations rendered as anchors stay.
  converter.addRule('dropUiElements', {
    filter: (node) => ['BUTTON', 'SVG'].includes(String(node.nodeName || '').toUpperCase()),
    replacement: () => '',
  });
  return converter;
}

export function normalizeMarkdown(markdown) {
  return String(markdown || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u200B/g, '')
    .replace(/\u00A0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^([ \t]*)[-*+][ \t]{2,}(?=\S)/gm, '$1- ')
    .replace(/^([ \t]*)(\d+)\.[ \t]{2,}(?=\S)/gm, '$1$2. ')
    .trim();
}

export function htmlToMarkdown(html, converter = createMarkdownConverter()) {
  if (!html) return '';
  return normalizeMarkdown(converter.turndown(preprocessCopilotHtml(html)));
}

/** A deliberately small Markdown-to-terminal-text converter for `--plain`. */
export function markdownToPlain(markdown) {
  let text = normalizeMarkdown(markdown);
  text = text.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code) => code.trimEnd());
  text = text.replace(/^#{1,6}\s+(.*)$/gm, '$1');
  text = text.replace(/^\s*>\s?/gm, '');
  text = text.replace(/^\s*[-*+]\s+/gm, '- ');
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => (label === url ? url : `${label} (${url})`));
  text = text.replace(/`([^`\n]+)`/g, '$1');
  text = text.replace(/(\*\*|__)(.*?)\1/g, '$2');
  text = text.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '$1');
  text = text.replace(/~~(.*?)~~/g, '$1');
  text = text.replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/gm, '');
  text = text.replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_, row) => row.split('|').map((cell) => cell.trim()).filter(Boolean).join(' | '));
  return text.replace(/\n{3,}/g, '\n\n').trim();
}
