import assert from 'node:assert/strict';
import test from 'node:test';
import { renderTelegramMarkdown } from './markdown.js';

test('formats assistant code, quotes, emphasis and web links as Telegram HTML', () => {
  const source = '**Ready** _now_ ~~later~~. Run `pwd`.\n\n'
    + '> A **quoted** result\n\n'
    + '```text\nApproved from Telegram\n```\n\n'
    + '[Docs](https://example.com/?a=1&b=2)';
  assert.deepEqual(renderTelegramMarkdown(source), [{
    text: 'Ready now later. Run pwd.\n\nA quoted result\n\nApproved from Telegram\n\nDocs',
    html: '<b>Ready</b> <i>now</i> <s>later</s>. Run <code>pwd</code>.\n\n'
      + '<blockquote>A <b>quoted</b> result\n\n</blockquote>'
      + '<pre><code class="language-text">Approved from Telegram</code></pre>\n\n'
      + '<a href="https://example.com/?a=1&amp;b=2">Docs</a>',
  }]);
});

test('keeps local paths readable and never treats raw HTML as markup', () => {
  assert.deepEqual(renderTelegramMarkdown('[probe.txt](</Users/test/My Project/probe.txt>)'), [{
    text: 'probe.txt (/Users/test/My Project/probe.txt)',
    html: 'probe.txt (<code>/Users/test/My Project/probe.txt</code>)',
  }]);
  assert.equal(renderTelegramMarkdown('<b>literal</b> &amp; &copy; `a < b && c`')[0]?.html,
    '&lt;b&gt;literal&lt;/b&gt; &amp; © <code>a &lt; b &amp;&amp; c</code>');
  assert.equal(renderTelegramMarkdown('[x](javascript:alert)')[0]?.html,
    'x (<code>javascript:alert</code>)');
});

test('renders lists and headings without unsupported HTML tags', () => {
  assert.equal(renderTelegramMarkdown('# Title\n\n1. one\n2. two\n   - nested')[0]?.html,
    '<b>Title</b>\n\n1. one\n2. two\n  • nested');
  assert.equal(renderTelegramMarkdown('- [x] done\n- [ ] todo')[0]?.text, '☑ done\n☐ todo');
});

test('splits long code after parsing and preserves emoji and escaped characters', () => {
  const code = 'a'.repeat(38) + '🚀<&'.repeat(40);
  const chunks = renderTelegramMarkdown('```js\n' + code + '\n```', 39);
  assert.equal(chunks.map(chunk => chunk.text).join(''), code);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.ok(chunk.text.length <= 39);
    assert.ok(chunk.text.isWellFormed());
    assert.equal(chunk.html,
      '<pre><code class="language-js">'
      + chunk.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
      + '</code></pre>');
  }
});

test('keeps link targets intact when the label crosses message boundaries', () => {
  const chunks = renderTelegramMarkdown('[' + 'label '.repeat(20).trim() + '](https://example.com)', 30);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.equal(chunk.html, `<a href="https://example.com">${chunk.text}</a>`);
  }
});

test('reparses incomplete streaming markdown and emits only valid nested entities', () => {
  assert.equal(renderTelegramMarkdown('**Ready')[0]?.html, '**Ready');
  assert.equal(renderTelegramMarkdown('**Ready**')[0]?.html, '<b>Ready</b>');
  assert.equal(renderTelegramMarkdown('```js\nx < 1')[0]?.html,
    '<pre><code class="language-js">x &lt; 1</code></pre>');
  assert.equal(renderTelegramMarkdown('**a `b` c**')[0]?.html,
    '<b>a </b><code>b</code><b> c</b>');
  assert.equal(renderTelegramMarkdown('> > quote')[0]?.html, '<blockquote>quote</blockquote>');
});

test('uses the visible text limit rather than the escaped HTML length', () => {
  const chunks = renderTelegramMarkdown('`' + '<'.repeat(4000) + '`');
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0]?.text.length, 4000);
  assert.ok(chunks[0]!.html.length > 4000);
  assert.deepEqual(renderTelegramMarkdown(' \n'), []);
});
