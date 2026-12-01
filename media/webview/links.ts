import { syntaxTree } from '@codemirror/language';
import type { EditorState, Extension } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import * as l10n from '@vscode/l10n';
import type { WebviewMessage } from '../../src/services/webviewProtocol';
import { headingFor, linkAt, linkTarget } from '../../src/utils/markdownLinks';

/**
 * Links are followed with Cmd-click (Ctrl-click off the Mac), as in VS Code's
 * own editor; a plain click only places the caret. A `#heading` link scrolls
 * this document; everything else goes to the host, which opens it. Holding
 * the key shows which text is a link. Rendered links (tables, margin-note
 * answers) follow the same rule instead of the webview's default navigation.
 */

interface LinkHost {
    post(message: WebviewMessage): void;
    notice(text: string): void;
    /** The document's link reference definitions: normalized label → URL. */
    links(state: EditorState): ReadonlyMap<string, string>;
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const followKey = (event: MouseEvent | KeyboardEvent): boolean => isMac ? event.metaKey : event.ctrlKey;

/** The tooltip on a link. Looked up when used, so the translation is in place. */
export function followHint(): string {
    return isMac ? l10n.t('Follow link (⌘ + click)') : l10n.t('Follow link (Ctrl + click)');
}

/** Where a click landed, as a link's URL as written; undefined when it is not on a link. */
function hrefAt(view: EditorView, host: LinkHost, event: MouseEvent, target: Element): string | undefined {
    const anchor = target.closest('a[href]');
    if (anchor) { return anchor.getAttribute('href') ?? undefined; }
    // Link text, its marks on the caret's line, or an image inside a link (a badge).
    const piece = target.closest('.md-link, .md-mk, .md-img');
    if (!piece) { return undefined; }
    const pos = piece.classList.contains('md-img') ? view.posAtDOM(piece) : view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos === null) { return undefined; }
    const { state } = view;
    return linkAt(syntaxTree(state), pos, (from, to) => state.sliceDoc(from, to), host.links(state));
}

function follow(view: EditorView, host: LinkHost, href: string): void {
    const target = linkTarget(href);
    if (target.kind !== 'heading') {
        host.post({ type: 'open-link', href });
        return;
    }
    const { state } = view;
    const pos = headingFor(syntaxTree(state), target.fragment, (from, to) => state.sliceDoc(from, to));
    if (pos === undefined) {
        host.notice(l10n.t('No heading matches #{0}.', target.fragment));
        return;
    }
    view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 48 }) });
    view.focus();
}

export function followLinks(host: LinkHost): Extension {
    return ViewPlugin.fromClass(class {
        private readonly listeners: [string, (event: Event) => void][];

        constructor(readonly view: EditorView) {
            const inEditor = (event: Event): Element | null =>
                event.target instanceof Element && view.dom.contains(event.target) ? event.target : null;
            const showLinks = (on: boolean): void => { document.body.classList.toggle('bb-follow', on); };
            this.listeners = [
                // Before the editor (and a table's own mousedown) moves the caret.
                ['mousedown', (event: Event) => {
                    const target = inEditor(event);
                    if (!target || !(event instanceof MouseEvent) || event.button !== 0 || !followKey(event)) { return; }
                    const href = hrefAt(view, host, event, target);
                    if (!href) { return; }
                    event.preventDefault();
                    event.stopPropagation();
                    follow(view, host, href);
                }],
                // A rendered <a> never navigates the webview; the mousedown above follows it.
                ['click', (event: Event) => {
                    const target = inEditor(event);
                    if (target?.closest('a[href]')) { event.preventDefault(); event.stopPropagation(); }
                }],
                ['auxclick', (event: Event) => {
                    const target = inEditor(event);
                    if (target?.closest('a[href]')) { event.preventDefault(); event.stopPropagation(); }
                }],
                ['keydown', (event: Event) => { if (event instanceof KeyboardEvent) { showLinks(followKey(event)); } }],
                ['keyup', (event: Event) => { if (event instanceof KeyboardEvent) { showLinks(followKey(event)); } }],
                ['mousemove', (event: Event) => { if (event instanceof MouseEvent) { showLinks(followKey(event)); } }],
                ['blur', () => showLinks(false)],
            ];
            for (const [type, listener] of this.listeners) {
                (type === 'blur' ? window : document).addEventListener(type, listener, true);
            }
        }

        destroy(): void {
            for (const [type, listener] of this.listeners) {
                (type === 'blur' ? window : document).removeEventListener(type, listener, true);
            }
            document.body.classList.remove('bb-follow');
        }
    });
}
