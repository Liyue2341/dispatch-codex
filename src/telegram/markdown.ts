import { decodeHTML } from 'entities';
import { Lexer, type MarkedToken, type Token } from 'marked';
import { TELEGRAM_MESSAGE_LIMIT } from './text.js';

interface Tag {
  name: string;
  open: string;
  close: string;
}

interface Run {
  text: string;
  tags: Tag[];
}

export interface TelegramMarkdownChunk {
  text: string;
  html: string;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function tag(name: string): Tag {
  return { name, open: `<${name}>`, close: `</${name}>` };
}

function addTag(tags: Tag[], next: Tag): Tag[] {
  return [...tags.filter(existing => existing.name !== next.name), next];
}

function isWebLink(href: string): boolean {
  if ([...href].some(char => char.charCodeAt(0) <= 32)) return false;
  try {
    const url = new URL(href);
    return ((url.protocol === 'https:' || url.protocol === 'http:') && Boolean(url.hostname))
      || (url.protocol === 'mailto:' && Boolean(url.pathname));
  } catch {
    return false;
  }
}

function markdownRuns(markdown: string): Run[] {
  const runs: Run[] = [];
  const append = (text: string, tags: Tag[] = []) => {
    if (text) runs.push({ text, tags });
  };
  const visit = (tokens: Token[], tags: Tag[] = [], depth = 0): void => {
    for (const entry of tokens) {
      // The lexer has no extensions, so only built-in token types are possible.
      const token = entry as MarkedToken;
      switch (token.type) {
        case 'space':
        case 'def':
        case 'checkbox':
          break;
        case 'paragraph':
        case 'heading':
          visit(token.tokens, token.type === 'heading' ? addTag(tags, tag('b')) : tags, depth);
          append('\n\n', tags);
          break;
        case 'text':
          if (token.tokens) visit(token.tokens, tags, depth);
          else append(decodeHTML(token.text), tags);
          break;
        case 'strong':
        case 'em':
        case 'del':
          visit(token.tokens, addTag(tags, tag({ strong: 'b', em: 'i', del: 's' }[token.type]!)), depth);
          break;
        case 'codespan':
          // Telegram forbids other entities inside code/pre, including inherited emphasis.
          append(token.text, [tag('code')]);
          break;
        case 'code': {
          const language = (token.lang ?? '').split(/\s/)[0] ?? '';
          const pre = /^[\w+-]+$/.test(language)
            ? { name: 'pre', open: `<pre><code class="language-${language}">`, close: '</code></pre>' }
            : tag('pre');
          append(token.text, [pre]);
          append('\n\n', tags);
          break;
        }
        case 'blockquote':
          // Flatten nested quotes; Telegram does not allow nested blockquote entities.
          visit(token.tokens, addTag(tags, tag('blockquote')), depth);
          break;
        case 'list':
          if (runs.length && !runs.at(-1)!.text.endsWith('\n')) append('\n', tags);
          for (const [index, item] of token.items.entries()) {
            const marker = item.task ? (item.checked ? '☑ ' : '☐ ')
              : token.ordered ? `${Number(token.start) + index}. ` : '• ';
            append(`${'  '.repeat(depth)}${marker}`, tags);
            visit(item.tokens, tags, depth + 1);
            append('\n', tags);
          }
          append('\n', tags);
          break;
        case 'link':
        case 'image': {
          const href = decodeHTML(token.href);
          // Local file paths and app-specific links cannot be opened by Telegram.
          if (isWebLink(href)) {
            const link = { name: 'a', open: `<a href="${escapeHtml(href)}">`, close: '</a>' };
            visit(token.tokens, addTag(tags.filter(existing => existing.name !== 'blockquote'), link), depth);
          } else {
            visit(token.tokens, tags, depth);
            if (href !== token.text) {
              append(' (', tags);
              append(href, [tag('code')]);
              append(')', tags);
            }
          }
          break;
        }
        case 'br':
          append('\n', tags);
          break;
        case 'hr':
          append('—\n\n', tags);
          break;
        case 'table':
          // Telegram has no table entity; preserve the source in a monospace block.
          append(token.raw.trimEnd(), [tag('pre')]);
          append('\n\n', tags);
          break;
        default:
          // Raw HTML is text, never trusted Telegram markup.
          append(token.text, tags);
      }
    }
  };
  visit(Lexer.lex(markdown, { gfm: true }));
  return runs;
}

function runsToHtml(runs: Run[]): string {
  let html = '';
  let open: Tag[] = [];
  for (const run of runs) {
    let shared = 0;
    while (shared < open.length && open[shared]?.open === run.tags[shared]?.open) shared += 1;
    html += open.slice(shared).reverse().map(value => value.close).join('');
    html += run.tags.slice(shared).map(value => value.open).join('');
    html += escapeHtml(run.text);
    open = run.tags;
  }
  return html + [...open].reverse().map(value => value.close).join('');
}

/** Parse the entire segment before splitting, so code fences and links can span chunks. */
export function renderTelegramMarkdown(markdown: string, limit = TELEGRAM_MESSAGE_LIMIT): TelegramMarkdownChunk[] {
  if (!Number.isInteger(limit) || limit < 2 || limit > TELEGRAM_MESSAGE_LIMIT) {
    throw new RangeError(`Telegram chunk limit must be between 2 and ${TELEGRAM_MESSAGE_LIMIT}`);
  }
  if (!markdown.trim()) return [];
  const runs = markdownRuns(markdown);
  const text = runs.map(run => run.text).join('').trimEnd();
  const chunks: TelegramMarkdownChunk[] = [];
  let start = 0;
  let runIndex = 0;
  let runStart = 0;
  while (start < text.length) {
    let end = Math.min(start + limit, text.length);
    if (end < text.length) {
      const newline = text.lastIndexOf('\n', end - 1);
      if (newline >= start + Math.floor(limit / 2)) end = newline + 1;
      // JS and Telegram offsets are UTF-16; never split a surrogate pair.
      if (/[\uD800-\uDBFF]/.test(text[end - 1]!) && /[\uDC00-\uDFFF]/.test(text[end]!)) end -= 1;
    }
    const chunkRuns: Run[] = [];
    while (runIndex < runs.length && runStart < end) {
      const run = runs[runIndex]!;
      const runEnd = runStart + run.text.length;
      const piece = run.text.slice(Math.max(0, start - runStart), Math.min(run.text.length, end - runStart));
      if (piece) chunkRuns.push({ text: piece, tags: run.tags });
      if (runEnd > end) break;
      runIndex += 1;
      runStart = runEnd;
    }
    const chunkText = text.slice(start, end);
    if (chunkText.trim()) chunks.push({ text: chunkText, html: runsToHtml(chunkRuns) });
    start = end;
  }
  return chunks;
}
