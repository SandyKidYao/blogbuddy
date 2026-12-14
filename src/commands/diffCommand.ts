import * as vscode from 'vscode';
import * as path from 'path';
import type { DiffMessage, DiffSide, WebviewReadyMessage } from '../services/webviewProtocol';

/** Small subset of the built-in Git extension's version 1 API. */
interface GitExtension {
    enabled: boolean;
    getAPI(version: 1): { toGitUri(uri: vscode.Uri, ref: string): vscode.Uri };
}

/** Keep the source comparison open. Its URIs identify the revisions, including Git's virtual documents. */
export class DiffPreview implements vscode.Disposable {
    private readonly panels = new Map<string, vscode.WebviewPanel>();

    constructor(
        private readonly extensionUri: vscode.Uri,
        private readonly html: (webview: vscode.Webview) => string,
    ) {}

    dispose(): void {
        for (const panel of this.panels.values()) { panel.dispose(); }
    }

    async open(): Promise<void> {
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
        const input = tab?.input;
        if (!tab || !(input instanceof vscode.TabInputTextDiff) || !/\.md$/i.test(input.modified.path)) {
            void vscode.window.showInformationMessage(vscode.l10n.t('Open a Markdown comparison first.'));
            return;
        }
        try {
            await this.show([input.original, input.modified], tab.label, tab.group.viewColumn);
        } catch (error) {
            void vscode.window.showErrorMessage(vscode.l10n.t('Could not preview this comparison. {0}', String(error)));
        }
    }

    async compareWithHead(): Promise<void> {
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
        const input = tab?.input;
        if (!tab || !(input instanceof vscode.TabInputCustom) || input.viewType !== 'blogbuddy.editor' || input.uri.scheme !== 'file') {
            void vscode.window.showInformationMessage(vscode.l10n.t('Open a local Markdown file in BB Editor first.'));
            return;
        }
        try {
            const git = await vscode.extensions.getExtension<GitExtension>('vscode.git')?.activate();
            if (!git?.enabled) {
                void vscode.window.showWarningMessage(vscode.l10n.t('Enable the built-in Git extension to compare with HEAD.'));
                return;
            }
            const uri = input.uri;
            const head = git.getAPI(1).toGitUri(uri, 'HEAD');
            await this.show([head, uri], `${path.basename(uri.path)} (HEAD)`, tab.group.viewColumn);
        } catch {
            void vscode.window.showWarningMessage(vscode.l10n.t('Could not read this file at HEAD. Check that it has been committed at this path.'));
        }
    }

    private async show(uris: [vscode.Uri, vscode.Uri], label: string, column: vscode.ViewColumn): Promise<void> {
        const key = JSON.stringify(uris.map(uri => uri.toString()));
        const documents = await Promise.all(uris.map(uri => vscode.workspace.openTextDocument(uri)));
        const existing = this.panels.get(key);
        if (existing) { existing.reveal(); return; }

        const folders = uris.map(uri => uri.scheme === 'file' ? vscode.Uri.joinPath(uri, '..') : undefined);
        const roots = [vscode.Uri.joinPath(this.extensionUri, 'dist')];
        for (const folder of folders) {
            if (folder) { roots.push(vscode.workspace.getWorkspaceFolder(folder)?.uri ?? folder); }
        }
        const panel = vscode.window.createWebviewPanel('blogbuddy.diff', vscode.l10n.t('BB Diff · {0}', label),
            column, { enableScripts: true, localResourceRoots: roots, retainContextWhenHidden: true });
        this.panels.set(key, panel);
        const side = (index: number): DiffSide => {
            const folder = folders[index];
            return {
                name: path.basename(uris[index].path),
                text: documents[index].getText().replace(/\r\n?/g, '\n'),
                baseUri: folder && panel.webview.asWebviewUri(folder).toString(),
            };
        };
        let timer: ReturnType<typeof setTimeout> | undefined;
        let pending = false;
        const send = (): void => {
            clearTimeout(timer);
            pending = !panel.visible;
            if (pending) { return; }
            const msg: DiffMessage = { type: 'diff', original: side(0), modified: side(1) };
            void panel.webview.postMessage(msg);
        };
        const listeners = [
            panel.webview.onDidReceiveMessage((msg: WebviewReadyMessage) => {
                if (msg?.type === 'ready') { send(); }
            }),
            panel.onDidChangeViewState(() => { if (pending && panel.visible) { send(); } }),
            vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
                if (contentChanges.length && documents.includes(document)) {
                    clearTimeout(timer);
                    timer = setTimeout(send, 200);
                }
            }),
            vscode.workspace.onDidOpenTextDocument(document => {
                const index = uris.findIndex(uri => uri.toString() === document.uri.toString());
                if (index >= 0) { documents[index] = document; send(); }
            }),
        ];
        panel.onDidDispose(() => {
            clearTimeout(timer);
            this.panels.delete(key);
            listeners.forEach(listener => listener.dispose());
        });
        panel.webview.html = this.html(panel.webview);
    }
}
