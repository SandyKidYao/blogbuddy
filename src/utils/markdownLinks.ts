import type { SyntaxNode, Tree } from '@lezer/common';
import { linkHref, pairedTag, parseTag, type Read } from './markdownHtml';
import { referenceLabel, unbracket } from './markdownSyntax';

/**
 * Links and code blocks as BB Editor follows and copies them: where the link
 * under a position points, which heading a `#fragment` names, where a link
 * goes once it leaves the document, and what a fenced block's code is.
 * Pure: no DOM and no VS Code, so the webview and the host share it and it is
 * unit-tested.
 */

/** A bare URL as GFM finds it in text: `www.…` is a web address, `name@host` an email address. */
export function bareUrl(value: string): string {
    if (/^www\./i.test(value)) { return `http://${value}`; }
    if (!/^[a-z][\w+.-]*:/i.test(value) && /^[\w.+-]+@[\w-]+\./.test(value)) { return `mailto:${value}`; }
    return value;
}

/** An opening <a href> among `parent`'s children that encloses `pos`, as its href. */
function enclosingAnchor(parent: SyntaxNode, pos: number, read: Read): string | undefined {
    for (let child = parent.firstChild; child && child.from < pos; child = child.nextSibling) {
        if (child.name !== 'HTMLTag') { continue; }
        const tag = parseTag(read(child.from, child.to));
        if (tag?.name !== 'a' || tag.close) { continue; }
        const pair = pairedTag(child, read);
        if (pos < (pair?.to ?? child.to)) { return linkHref(tag.source) || undefined; }
    }
    return undefined;
}

/**
 * Where the link at `pos` points, as written in the document: an inline link,
 * a reference link (looked up in `links`, normalized label → URL), an
 * autolink, a bare URL, or an inline <a href>. Undefined when `pos` is in no
 * link, or the link goes nowhere (an unknown reference).
 */
export function linkAt(tree: Tree, pos: number, read: Read, links: ReadonlyMap<string, string>): string | undefined {
    for (const side of [1, -1] as const) {
        for (let node: SyntaxNode | null = tree.resolveInner(pos, side); node; node = node.parent) {
            switch (node.name) {
                case 'Link': {
                    const url = node.getChild('URL');
                    return url ? unbracket(read(url.from, url.to)) : links.get(referenceLabel(node, read));
                }
                case 'Autolink': {
                    const url = node.getChild('URL');
                    return url ? bareUrl(read(url.from, url.to)) : undefined;
                }
                case 'URL':
                    // A URL of its own (GFM finds them in text); one inside a link is that link's.
                    if (!['Link', 'Image', 'Autolink', 'LinkReference'].includes(node.parent?.name ?? '')) { return bareUrl(read(node.from, node.to)); }
                    break;
                case 'HTMLTag': {
                    const tag = parseTag(read(node.from, node.to));
                    if (tag?.name === 'a' && !tag.close) { return linkHref(tag.source) || undefined; }
                    break;
                }
                case 'FencedCode': case 'CodeBlock': case 'InlineCode': case 'Frontmatter':
                    return undefined;
            }
            const anchor = node.firstChild ? enclosingAnchor(node, pos, read) : undefined;
            if (anchor) { return anchor; }
        }
    }
    return undefined;
}

// ---- Headings, for `#fragment` links within the document ----

/** Nodes whose text a heading's anchor leaves out: Markdown's own marks, URLs, HTML tags. */
const NOT_TEXT = new Set([
    'HeaderMark', 'EmphasisMark', 'StrikethroughMark', 'CodeMark', 'LinkMark', 'URL', 'LinkTitle', 'LinkLabel',
    'HTMLTag', 'Comment', 'InlineMathMark', 'FootnoteMark',
]);

/** A heading's anchor as GitHub makes it: lower case, punctuation dropped, each space a hyphen. */
export function headingSlug(text: string): string {
    return text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}

function headingText(node: SyntaxNode, read: Read): string {
    // The ranges left out, in document order; the text is what lies between them.
    const cuts: [number, number][] = [];
    const walk = (parent: SyntaxNode): void => {
        for (let child = parent.firstChild; child; child = child.nextSibling) {
            if (NOT_TEXT.has(child.name)) { cuts.push([child.from, child.to]); }
            else if (child.name === 'Escape') { cuts.push([child.from, child.from + 1]); }
            else { walk(child); }
        }
    };
    walk(node);
    let text = '', pos = node.from;
    for (const [from, to] of cuts) { text += read(pos, from); pos = to; }
    return text + read(pos, node.to);
}

/**
 * Where the heading a `#fragment` names starts, or undefined. Headings are
 * matched by GitHub's anchors; a repeated heading's later anchors end in -1, -2…
 */
export function headingFor(tree: Tree, fragment: string, read: Read): number | undefined {
    let wanted = fragment.replace(/^#/, '');
    try { wanted = decodeURIComponent(wanted); } catch { /* keep it as written */ }
    wanted = wanted.toLowerCase();
    const seen = new Map<string, number>();
    let found: number | undefined;
    tree.iterate({
        enter: n => {
            if (found !== undefined) { return false; }
            // Headings are blocks: look inside containers only.
            if (!/^(ATX|Setext)Heading\d$/.test(n.name)) { return ['Document', 'Blockquote', 'BulletList', 'OrderedList', 'ListItem'].includes(n.name) ? undefined : false; }
            const base = headingSlug(headingText(n.node, read));
            const count = seen.get(base) ?? 0;
            seen.set(base, count + 1);
            if ((count ? `${base}-${count}` : base) === wanted) { found = n.from; }
            return false;
        },
    });
    return found;
}

// ---- Code ----

/** The code inside a fenced block: its lines without the fences, the quote marks or the list's indent, and no final line break. */
export function fencedCodeText(node: SyntaxNode, read: Read): string {
    return node.getChildren('CodeText').map(text => read(text.from, text.to)).join('').replace(/\n$/, '');
}

// ---- Where a link goes ----

export type LinkTarget =
    /** A heading in this document. */
    | { kind: 'heading'; fragment: string }
    /** Opened by the system: a web page or an email. */
    | { kind: 'external'; url: string }
    /** A file or folder: a `file:` URI, or a path relative to the document (`/` first: to the workspace). */
    | { kind: 'file'; uri?: string; path?: string }
    /** A scheme BB Editor does not hand on (command:, vscode:, javascript:…). */
    | { kind: 'unsupported'; scheme: string };

/** Sort out where a link goes, from its URL as written. */
export function linkTarget(href: string): LinkTarget {
    const url = href.trim();
    if (url.startsWith('#')) { return { kind: 'heading', fragment: url.slice(1) }; }
    // Two letters at least, so a Windows drive (C:\…) is a path.
    const scheme = /^([a-z][a-z0-9+.-]+):/i.exec(url)?.[1].toLowerCase();
    if (scheme === 'http' || scheme === 'https' || scheme === 'mailto') { return { kind: 'external', url }; }
    if (scheme === 'file') { return { kind: 'file', uri: url }; }
    if (scheme) { return { kind: 'unsupported', scheme }; }
    let path = url.replace(/[?#].*$/s, '');
    try { path = decodeURI(path); } catch { /* keep it as written */ }
    return path ? { kind: 'file', path } : { kind: 'unsupported', scheme: '' };
}
