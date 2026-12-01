import * as assert from 'assert';
import { GFM, parser as markdownParser } from '@lezer/markdown';
import { bareUrl, fencedCodeText, headingFor, headingSlug, linkAt, linkTarget } from '../../utils/markdownLinks';
import { bbMarkdownSyntax, linkReferences } from '../../utils/markdownSyntax';

suite('following links and copying code', () => {
    const parser = markdownParser.configure([GFM, ...bbMarkdownSyntax]);
    /** The link under the first character of `at` in `doc`. */
    const link = (doc: string, at: string, offset = 0): string | undefined => {
        const tree = parser.parse(doc);
        const read = (from: number, to: number): string => doc.slice(from, to);
        const pos = doc.indexOf(at) + offset;
        assert.ok(pos >= offset, `"${at}" is in the document`);
        return linkAt(tree, pos, read, linkReferences(tree, read));
    };

    test('inline, reference, auto and bare links', () => {
        assert.strictEqual(link('see [the docs](https://a.dev/x "T") now', 'docs'), 'https://a.dev/x');
        assert.strictEqual(link('see [the docs](<my file.md>) now', 'the'), 'my file.md');
        assert.strictEqual(link('see [the docs](https://a.dev) now', 'https'), 'https://a.dev');
        assert.strictEqual(link('a [ref][r] b\n\n[r]: http://r.dev', 'ref'), 'http://r.dev');
        assert.strictEqual(link('a [R] b\n\n[r]: http://r.dev', 'R'), 'http://r.dev');
        assert.strictEqual(link('a [gone][nowhere] b', 'gone'), undefined);
        assert.strictEqual(link('go <https://x.y/z> now', 'x.y'), 'https://x.y/z');
        assert.strictEqual(link('mail <me@x.dev> now', 'me@'), 'mailto:me@x.dev');
        assert.strictEqual(link('visit www.a.com today', 'a.com'), 'http://www.a.com');
        assert.strictEqual(link('visit https://b.org/p today', 'b.org'), 'https://b.org/p');
    });

    test('a badge image inside a link follows the link', () => {
        assert.strictEqual(link('[![build](https://img/b.svg)](https://ci/run)', 'build'), 'https://ci/run');
        assert.strictEqual(link('![alone](https://img/b.svg)', 'alone'), undefined);
    });

    test('inline <a href>, on its tag or its words', () => {
        const doc = 'x <a href="https://h.dev">the <b>words</b></a> y';
        assert.strictEqual(link(doc, 'href'), 'https://h.dev');
        assert.strictEqual(link(doc, 'the'), 'https://h.dev');
        assert.strictEqual(link(doc, 'words'), 'https://h.dev');
        assert.strictEqual(link(doc, ' y', 1), undefined);
    });

    test('nothing to follow in plain text or code', () => {
        assert.strictEqual(link('just words here', 'words'), undefined);
        assert.strictEqual(link('a `[x](y)` b', 'x'), undefined);
        assert.strictEqual(link('```\n[x](https://y)\n```', 'x'), undefined);
    });

    test('headings by their GitHub anchors', () => {
        const doc = '# Getting *Started*\n\n## What’s `new`?\n\ntext\n\n## Notes\n\n## Notes\n\n中文 标题\n---\n';
        const read = (from: number, to: number): string => doc.slice(from, to);
        const tree = parser.parse(doc);
        const at = (fragment: string): string | undefined => {
            const pos = headingFor(tree, fragment, read);
            return pos === undefined ? undefined : doc.slice(pos, doc.indexOf('\n', pos));
        };
        assert.strictEqual(at('getting-started'), '# Getting *Started*');
        assert.strictEqual(at('Getting-Started'), '# Getting *Started*');
        assert.strictEqual(at('whats-new'), '## What’s `new`?');
        assert.strictEqual(at('notes'), '## Notes');
        assert.strictEqual(doc.indexOf('## Notes', doc.indexOf('## Notes') + 1), headingFor(tree, 'notes-1', read));
        assert.strictEqual(at(encodeURIComponent('中文-标题')), '中文 标题');
        assert.strictEqual(at('missing'), undefined);
        assert.strictEqual(headingSlug(' A  b_c-d! '), 'a--b_c-d');
    });

    test('a fenced block copies its code only', () => {
        const code = (doc: string): string => {
            let found = '';
            parser.parse(doc).iterate({ enter: n => { if (n.name === 'FencedCode') { found = fencedCodeText(n.node, (a, b) => doc.slice(a, b)); return false; } return undefined; } });
            return found;
        };
        assert.strictEqual(code('```js\nconst a = 1;\n  b();\n```\n'), 'const a = 1;\n  b();');
        assert.strictEqual(code('~~~\nx\n\ny\n~~~'), 'x\n\ny');
        assert.strictEqual(code('> ```\n> a\n>   b\n>\n> c\n> ```'), 'a\n  b\n\nc');
        assert.strictEqual(code('- item\n\n  ```\n  x\n    y\n  ```'), 'x\n  y');
        assert.strictEqual(code('```\nunclosed\n'), 'unclosed');
        assert.strictEqual(code('```\n```'), '');
    });

    test('where a link goes', () => {
        assert.deepStrictEqual(linkTarget('#Intro'), { kind: 'heading', fragment: 'Intro' });
        assert.deepStrictEqual(linkTarget(' https://a.dev '), { kind: 'external', url: 'https://a.dev' });
        assert.deepStrictEqual(linkTarget('mailto:me@x.dev'), { kind: 'external', url: 'mailto:me@x.dev' });
        assert.deepStrictEqual(linkTarget('file:///tmp/a.md'), { kind: 'file', uri: 'file:///tmp/a.md' });
        assert.deepStrictEqual(linkTarget('./other%20post.md#part'), { kind: 'file', path: './other post.md' });
        assert.deepStrictEqual(linkTarget('/images/a.png?v=2'), { kind: 'file', path: '/images/a.png' });
        assert.deepStrictEqual(linkTarget('C:\\notes\\a.md'), { kind: 'file', path: 'C:\\notes\\a.md' });
        assert.deepStrictEqual(linkTarget('command:workbench.action.quit'), { kind: 'unsupported', scheme: 'command' });
        assert.deepStrictEqual(linkTarget('javascript:alert(1)'), { kind: 'unsupported', scheme: 'javascript' });
        assert.strictEqual(bareUrl('a@b.co'), 'mailto:a@b.co');
    });
});
