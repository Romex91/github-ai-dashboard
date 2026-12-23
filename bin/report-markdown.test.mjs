// The Formatted view of a Markdown diff (assets/report.html): each source line drawn on its own row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../skills/github-ai-dashboard-superpowers/assets/report.html', import.meta.url), 'utf8');
const esc = page.match(/^ *const esc = .*$/m)[0];
const code = page.slice(page.indexOf('  function blocksOf('), page.indexOf('  /** The Raw / Formatted switch'));
const { mdLine, blocksOf } = new Function(`${esc}\n${code}\nreturn { mdLine, blocksOf };`)();
const drawn = (text) => { const lines = text.split('\n'), blocks = blocksOf(lines); return lines.map((l, i) => mdLine(l, blocks, i + 1)); };
// How a thing was written is there for the marks (data-source), not for the reader.
const draw = (text) => drawn(text).map((html) => html.replace(/ data-source="[^"]*"/g, '').replace(/<span>([^<]*|<a .*?<\/a>)<\/span>/g, (all, inner) => (text.includes('|') ? all : inner)));
const a = (href, html = href) => `<a href="${href}" data-target="${href}" title="${href}" target="_blank" rel="noopener">${html}</a>`;
const rule = '<span class="hr"></span>', quote = (html) => `<span class="quote">${html}</span>`, pre = (text) => `<span class="pre">${text}</span>`;

for (const [source, html] of [
  ['**bold with *it* in**', '<b>bold with <i>it</i> in</b>'],
  ['***both***', '<b><i>both</i></b>'],
  ['**a*b** and __c__', '<b>a*b</b> and <b>c</b>'],
  ['`**not bold**`', '<code>**not bold**</code>'],
  ['`` a`b ``', '<code>a`b</code>'],
  ['**a `x**y` b**', '<b>a <code>x**y</code> b</b>'],
  ['~~old~~', '<s>old</s>'],
  ['snake_case_name, 2 * 3 * 4, __init__.py', 'snake_case_name, 2 * 3 * 4, <b>init</b>.py'],
  ['src/**/*.ts and lib/**/*.js', 'src/**/*.ts and lib/**/*.js'],
  ['see https://x.y/a_b_c.', `see ${a('https://x.y/a_b_c')}.`],
  ['[t](https://x.y/a_(b))', a('https://x.y/a_(b)', 't')],
  ['[https://x.y](https://x.y)', a('https://x.y')],
  ['[x](javascript:alert(1))', '<span class="link" data-target="javascript:alert(1)" title="javascript:alert(1)">x</span>'],
  ['<b>hi</b> <!-- **no** -->', '<b>hi</b> <span class="cmt">&lt;!-- **no** --&gt;</span>'],
  ['- [x] done', '<span class="li">☑</span>done'],
  ['1. [ ] open', '<span class="li">1. ☐</span>open'],
  ['1) one', '<span class="li">1)</span>one'],
  ['* * *', rule],
  ['\\*literal\\* &copy;', '*literal* &copy;'],
  ['![shot](a.png)', '<span class="img"><span class="caption">shot <span class="target">a.png</span> (no picture at this path)</span></span>'],
  ['<kbd>Esc</kbd> <img onerror="x">', '<kbd>Esc</kbd> <span class="cmt">&lt;img onerror=&quot;x&quot;&gt;</span>'],
  ['<https://x.y>', a('https://x.y')],
  ['[t](https://x.y "T")', '<a href="https://x.y" data-target="https://x.y &quot;T&quot;" title="https://x.y" target="_blank" rel="noopener">t</a>'],
  ['text[^1]', 'text<sup>1</sup>'],
  ['array[0] and [undefined][x]', 'array[0] and [undefined][x]'],
  ['# H #', '<span class="h h1">H</span>'],
  ['a | b', 'a | b'],
]) test(source, () => assert.equal(draw(source)[0], html));

test('a table: every row has the same columns, an escaped pipe stays in its cell', () => {
  const [head, rule, row, after] = draw('| a | b |\n|---|:-:|\n| `x\\|y` | **z** |\n\ntext | here');
  const cols = 'style="grid-template-columns:minmax(0,8ch) minmax(0,8ch)"';
  assert.equal(head, `<span class="tr th" ${cols}><span>a</span><span style="text-align:center">b</span></span>`);
  assert.equal(rule, '<span class="hr"></span>');
  assert.equal(row, `<span class="tr" ${cols}><span><code>x|y</code></span><span style="text-align:center"><b>z</b></span></span>`);
  assert.equal(after, ' ');
});
for (const [name, source, html] of [
  ['a table in a code fence stays code', '```\n| a |\n|---|\n```', ['```', '| a |', '|---|', '```'].map(pre)],
  ['a longer fence holds a shorter one', '````\n```\n**a**\n````\n**b**', [...['````', '```', '**a**', '````'].map(pre), '<b>b</b>']],
  ['front matter', '---\nname: a_b_c\n---\n*x*', [...['---', 'name: a_b_c', '---'].map(pre), '<i>x</i>']],
  ['underlined headings', 'One\n===\nTwo\n---', ['<span class="h h1">One</span>', rule, '<span class="h h2">Two</span>', rule]],
  ['a comment of several lines', 'a <!-- **b**\n**c**\nd --> **e**', ['a <span class="cmt">&lt;!-- **b**</span>', '<span class="cmt">**c**</span>', '<span class="cmt">d --&gt;</span> <b>e</b>']],
  ['quotes hold every other layout', '> > a\n> - b\n> ```\n> *c*\n> ```\n> [!NOTE]', [quote(quote('a')), quote('<span class="li">•</span>b'), quote(pre('```')), quote(pre('*c*')), quote(pre('```')), quote('<b>NOTE</b>')]],
  ['indented code, but not in a list', 'a\n\n    *b*\n\n- c\n\n    *d*', ['a', ' ', pre('    *b*'), ' ', '<span class="li">•</span>c', ' ', '    <i>d</i>']],
  ['bold, code and a link over a line end', 'a **b\nc** `d\ne` [f\ng](https://x.y)', ['a <b>b</b>', `<b>c</b> <code>d</code>`, `<code>e</code> ${a('https://x.y', 'f')}`, a('https://x.y', 'g')]],
  ['bold over the lines of an item, never into the next', '- **a\n  b**\n- **c\n- d**', ['<span class="li">•</span><b>a</b>', '<b>  b</b>', '<span class="li">•</span>**c', '<span class="li">•</span>d**']],
  ['a link defined elsewhere', '[t][R] [r]\n\n[r]: https://x.y', [`${a('https://x.y', 't')} ${a('https://x.y', 'r')}`, ' ', `<span class="cmt">[r]:</span> ${a('https://x.y')}`]],
]) test(name, () => assert.deepEqual(draw(source), html));
test('a long line of stray marks is drawn at once', () => {
  const start = performance.now();
  draw('**a ' + '`x` '.repeat(400) + '_b *c ~~d [e <b> '.repeat(200));
  assert.ok(performance.now() - start < 1000);
});
test('the same look written in two ways is told apart', () => {
  for (const [one, two] of [['_a_', '*a*'], ['__a__', '**a**'], ['* a', '- a'], ['&copy;', '\\&copy;'], ['<b>a</b>', '**a**'], ['``a``', '`a`']]) assert.notDeepEqual(drawn(one), drawn(two));
});

const { pairs } = new Function(`${page.slice(page.indexOf('  /**\n   * Which removed line became'), page.indexOf('  // Git patches and saved file versions'))}\nreturn { pairs };`)();
test('an edited line stands next to its own old version, not next to a line added above it', () => {
  const lines = ['-- Copy the file', '+- Install the tool first', '+- Move the file', ' ', '-| Lint | failing |', '-gone', '+| Types | passing |', '+| Lint | **passing** |', '+new text here']
    .map((l) => ({ t: l[0], s: l.slice(1) }));
  const rows = (byWords) => pairs(lines, byWords).map(([a, b]) => [a?.s ?? null, b?.s ?? null]);
  assert.deepEqual(rows(true).slice(0, 3), [[null, '- Install the tool first'], ['- Copy the file', '- Move the file'], ['', '']]);
  assert.ok(rows(true).some(([a, b]) => a === '| Lint | failing |' && b === '| Lint | **passing** |'));
  for (const side of [0, 1]) assert.deepEqual(rows(true).map((r) => r[side]).filter((x) => x !== null), rows(false).map((r) => r[side]).filter((x) => x !== null));
});
