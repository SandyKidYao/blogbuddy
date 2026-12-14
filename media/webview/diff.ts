import './l10n';
import * as l10n from '@vscode/l10n';
import { diffText, documentRows } from '../../src/core/blockDiff';
import type { DiffMessage, DiffSide, WebviewReadyMessage } from '../../src/services/webviewProtocol';
import { highlightChanges, renderMarkdown } from './md-render';

declare function acquireVsCodeApi(): { postMessage(message: WebviewReadyMessage): void };

interface Block {
    source: string;
    leading: string;
    cell: HTMLElement;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
}

function blocks(side: DiffSide): { items: Block[]; trailing: string } {
    const result: Block[] = [];
    let end = 0;
    const resolve = (url: string): string => {
        if (/^(?:https:|data:)/i.test(url)) { return url; }
        if (!side.baseUri || /^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(url)) { return ''; }
        return `${side.baseUri}/${url.replace(/^\.\//, '')}`;
    };
    renderMarkdown(side.text, resolve, undefined, (from, to, content) => {
        const cell = element('div', 'bb-md diff-cell');
        // Keep indentation (including indented code), even when outside a syntax node.
        const start = Math.max(end, side.text.lastIndexOf('\n', from - 1) + 1);
        const source = side.text.slice(start, to);
        const leading = side.text.slice(end, start);
        end = to;
        for (const link of content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
            link.title = link.getAttribute('href')!;
            link.removeAttribute('href');
        }
        // A virtual revision may have no file system from which to read an image.
        for (const image of content.querySelectorAll('img')) {
            if (!image.getAttribute('src')) { image.replaceWith(image.alt || source); }
        }
        cell.append(content.hasChildNodes() ? content : element('pre', 'diff-source', source));
        result.push({ source, leading, cell });
    });
    return { items: result, trailing: side.text.slice(end) };
}

function visibleSpaces(text: string): string {
    return text.replace(/ /g, '·').replace(/\t/g, '→').replace(/\n/g, '↵\n');
}

function markPair(left: HTMLElement, right: HTMLElement): void {
    const segments = diffText(left.textContent ?? '', right.textContent ?? '');
    highlightChanges(left, segments, '-');
    highlightChanges(right, segments, '+');
}

function compare(left: Block, right: Block): void {
    const a = left.cell, b = right.cell;
    const destinations = (cell: HTMLElement): string => JSON.stringify(Array.from(cell.querySelectorAll('a'), link => link.title));
    const whitespaceOnly = left.source.replace(/\s/g, '') === right.source.replace(/\s/g, '');
    const hidden = whitespaceOnly || a.textContent === b.textContent || destinations(a) !== destinations(b)
        || !!a.querySelector('img') || !!b.querySelector('img');
    markPair(a, b);
    if (hidden && !a.querySelector('.diff-source') && !b.querySelector('.diff-source')) {
        const source = (text: string) => element('pre', 'diff-source', whitespaceOnly ? visibleSpaces(text) : text);
        const oldSource = source(left.source);
        const newSource = source(right.source);
        markPair(oldSource, newSource);
        a.append(oldSource);
        b.append(newSource);
    }
}

const root = document.getElementById('diff')!;
const toolbar = element('header', 'diff-toolbar');
const original = element('span', 'diff-original');
const modified = element('span', 'diff-modified');
const count = element('span', 'diff-count');
count.setAttribute('role', 'status');
const main = element('main', 'diff-content');
main.tabIndex = 0;
const narrow = matchMedia('(max-width: 760px)');
let changes: HTMLElement[] = [];
let current = 0;
let first = true;

function button(label: string, title: string, run: () => void): HTMLButtonElement {
    const btn = element('button', '', label);
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.onclick = run;
    return btn;
}

function select(index: number, scroll: boolean): void {
    changes[current]?.classList.remove('is-current');
    current = changes.length ? (index + changes.length) % changes.length : 0;
    count.textContent = changes.length ? `${current + 1} / ${changes.length}` : l10n.t('No changes');
    prev.disabled = next.disabled = !changes.length;
    const row = changes[current];
    row?.classList.add('is-current');
    if (scroll && row) {
        main.scrollTop += row.getBoundingClientRect().top - main.getBoundingClientRect().top - main.clientHeight * 0.25;
    }
}

const prev = button('↑', l10n.t('Previous change'), () => select(current - 1, true));
const next = button('↓', l10n.t('Next change'), () => select(current + 1, true));
const layout = button('', '', () => setLayout(!root.classList.contains('is-inline')));
function setLayout(inline: boolean): void {
    root.classList.toggle('is-inline', inline);
    layout.textContent = inline ? l10n.t('Side by side') : l10n.t('Inline');
    layout.title = layout.textContent;
    layout.setAttribute('aria-label', layout.title);
    select(current, true);
}
toolbar.append(original, modified, count, prev, next, layout);
root.append(toolbar, main);
setLayout(narrow.matches);
narrow.addEventListener('change', () => setLayout(narrow.matches));
document.addEventListener('keydown', event => {
    if (event.key !== 'F7' || event.altKey || event.ctrlKey || event.metaKey) { return; }
    event.preventDefault();
    select(current + (event.shiftKey ? -1 : 1), true);
});

function render(message: DiffMessage): void {
    original.textContent = l10n.t('Original · {0}', message.original.name);
    modified.textContent = l10n.t('Modified · {0}', message.modified.name);
    const { items: before, trailing: oldEnd } = blocks(message.original);
    const { items: after, trailing: newEnd } = blocks(message.modified);
    const rows = documentRows(before.map(b => b.source), after.map(b => b.source));
    const out = document.createDocumentFragment();
    const scrollTop = main.scrollTop;
    changes = [];
    const append = (left: HTMLElement | undefined, right: HTMLElement | undefined, changed: boolean): void => {
        const row = element('div', 'diff-row');
        if (changed) { changes.push(row); }
        for (const [side, cell] of [left, right].entries()) {
            const value = cell ?? element('div', 'diff-gap');
            if (changed && cell) { value.classList.add(side ? 'is-added' : 'is-removed'); }
            if (!changed && !side) { value.classList.add('diff-duplicate'); }
            row.append(value);
        }
        out.append(row);
    };
    const whitespace = (a: string, b: string): void => {
        if (a === b) { return; }
        const show = (s: string) => s ? element('div', 'diff-cell diff-space', visibleSpaces(s).replace(/\n/g, '')) : undefined;
        append(show(a), show(b), true);
    };
    rows.forEach(({ original: i, modified: j }, index) => {
        const left = i === undefined ? undefined : before[i];
        const right = j === undefined ? undefined : after[j];
        if (left && right) {
            const previous = rows[index - 1];
            if (!previous || (previous.original !== undefined && previous.modified !== undefined)) {
                whitespace(left.leading, right.leading);
            }
            if (left.source !== right.source) { compare(left, right); }
        }
        append(left?.cell, right?.cell, left?.source !== right?.source);
    });
    if (before.length === after.length) { whitespace(oldEnd, newEnd); }
    main.replaceChildren(out);
    main.scrollTop = scrollTop;
    select(Math.min(current, changes.length - 1), first);
    first = false;
}

window.addEventListener('message', (event: MessageEvent<DiffMessage>) => {
    if (event.data?.type === 'diff') { render(event.data); }
});
acquireVsCodeApi().postMessage({ type: 'ready' });
