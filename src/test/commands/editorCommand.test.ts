import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

/** Switching between the text editor and BB Editor (⌘⇧B both ways) with unsaved changes. */
suite('Switching editors', () => {
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    /** The tabs showing one file: "bb" for BB Editor, "text" for a text editor. */
    const tabs = (uri: vscode.Uri): string[] => vscode.window.tabGroups.all.flatMap(group => group.tabs)
        .filter(tab => (tab.input as { uri?: vscode.Uri }).uri?.toString() === uri.toString())
        .map(tab => tab.input instanceof vscode.TabInputCustom ? `bb:${tab.input.viewType}` : tab.input instanceof vscode.TabInputText ? 'text' : 'other');
    let dir: string;

    setup(async () => {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bb-switch-'));
    });
    teardown(async () => {
        await vscode.commands.executeCommand('workbench.action.files.revert');
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await fs.rm(dir, { recursive: true, force: true });
    });

    test('unsaved changes go along both ways, in place, and nothing is saved', async function () {
        this.timeout(20000);
        const file = path.join(dir, 'post.md');
        await fs.writeFile(file, 'hello\n');
        const editor = await vscode.window.showTextDocument(vscode.Uri.file(file));
        await editor.edit(edit => edit.insert(new vscode.Position(0, 5), ' typed in text'));
        const document = editor.document;

        await vscode.commands.executeCommand('blogbuddy.openEditor');
        await wait(1500);
        assert.deepStrictEqual(tabs(document.uri), ['bb:blogbuddy.editor'], 'BB Editor took the text editor\'s place');
        assert.ok(document.isDirty && document.getText() === 'hello typed in text\n');

        const edit = new vscode.WorkspaceEdit();
        edit.insert(document.uri, new vscode.Position(1, 0), 'typed in BB\n');
        assert.ok(await vscode.workspace.applyEdit(edit));
        await vscode.commands.executeCommand('blogbuddy.openSource');
        await wait(500);
        assert.deepStrictEqual(tabs(document.uri), ['text'], 'the text editor took BB Editor\'s place');
        assert.ok(document.isDirty && document.getText() === 'hello typed in text\ntyped in BB\n');
        assert.strictEqual(await fs.readFile(file, 'utf8'), 'hello\n', 'nothing was saved on the writer\'s behalf');
    });

    async function expectPreview(): Promise<void> {
        for (let i = 0; i < 50; i++) {
            const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
            if (tab?.input instanceof vscode.TabInputWebview && tab.input.viewType.includes('blogbuddy.diff')) { return; }
            await wait(100);
        }
        assert.fail('Expected the BB Diff preview to be active');
    }

    test('previewing a text diff keeps the original comparison open', async function () {
        this.timeout(15000);
        const before = vscode.Uri.file(path.join(dir, 'before.md'));
        const after = vscode.Uri.file(path.join(dir, 'after.md'));
        await fs.writeFile(before.fsPath, 'before');
        await fs.writeFile(after.fsPath, 'after');
        await vscode.commands.executeCommand('vscode.diff', before, after);
        await wait(300);
        await vscode.commands.executeCommand('blogbuddy.openDiff');
        await expectPreview();
        const inputs = vscode.window.tabGroups.activeTabGroup.tabs.map(tab => tab.input);
        assert.ok(inputs.some(input => input instanceof vscode.TabInputTextDiff));
        assert.ok(!inputs.some(input => input instanceof vscode.TabInputCustom));
    });

    test('BB Editor compares a dirty file with HEAD without saving', async function () {
        this.timeout(20000);
        const git = (...args: string[]) => execFileSync('git', args, { cwd: dir });
        const uri = vscode.Uri.file(path.join(dir, 'post.md'));
        await fs.writeFile(uri.fsPath, 'committed');
        git('init', '-q');
        git('add', 'post.md');
        git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'initial', '--no-gpg-sign');
        const extension = vscode.extensions.getExtension<{
            getAPI(version: 1): { openRepository(root: vscode.Uri): Promise<unknown> };
        }>('vscode.git');
        assert.ok(extension);
        await (await extension.activate()).getAPI(1).openRepository(vscode.Uri.file(dir));
        await vscode.commands.executeCommand('blogbuddy.openEditor', uri);
        await wait(500);
        const document = await vscode.workspace.openTextDocument(uri);
        const edit = new vscode.WorkspaceEdit();
        edit.insert(uri, new vscode.Position(0, 0), 'un');
        assert.ok(await vscode.workspace.applyEdit(edit));
        try {
            await vscode.commands.executeCommand('blogbuddy.compareWithHead');
            await expectPreview();
            assert.ok(vscode.workspace.textDocuments.some(doc => doc.uri.scheme === 'git' && doc.getText() === 'committed'));
            assert.ok(document.isDirty && document.getText() === 'uncommitted');
            assert.strictEqual(await fs.readFile(uri.fsPath, 'utf8'), 'committed');
        } finally {
            // The suite's teardown reverts the active document.
            await vscode.window.showTextDocument(document);
        }
    });
});
