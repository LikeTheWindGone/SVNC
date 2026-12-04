'use strict';

const vscode = require('vscode');
const {
    escapeHtml,
    formatDate,
    joinUrl,
    normalizeUrl,
    parentUrl,
    isUrlInside,
    basename
} = require('./util');
const { LogPanel } = require('./logView');

function kindLabel(kind) {
    return kind === 'dir' ? 'DIR' : 'FILE';
}

function renderHomeRows(items) {
    if (!items.length) {
        return '<div class="empty">No repositories yet. Use Add Repository URL to add one.</div>';
    }
    return items.map((item) => `
        <div class="repo-row">
            <button type="button" class="link" data-cmd="openDir" data-url="${escapeHtml(item.url)}" data-name="${escapeHtml(item.name)}">${escapeHtml(item.name)}</button>
            <span class="tag">${item.workingCopy ? 'Working copy' : 'Saved URL'}</span>
            ${item.saved ? `<button type="button" class="secondary small" data-action="remove" data-url="${escapeHtml(item.url)}">Remove</button>` : ''}
        </div>`).join('');
}

function renderEntryRows(entries) {
    if (!entries.length) {
        return '<div class="empty">This folder is empty.</div>';
    }
    return `<table>
        <thead><tr><th>Kind</th><th>Name</th><th>Revision</th><th>Author</th><th>Date</th><th>Actions</th></tr></thead>
        <tbody>${entries.map((entry) => {
            const isDir = entry.kind === 'dir';
            return `
            <tr>
                <td><span class="tag">${kindLabel(entry.kind)}</span></td>
                <td><button type="button" class="link" data-cmd="${isDir ? 'openDir' : 'openFile'}" data-url="${escapeHtml(entry.url)}" data-name="${escapeHtml(entry.name)}" data-kind="${escapeHtml(entry.kind)}">${escapeHtml(entry.name)}</button></td>
                <td>${entry.revision === undefined ? '' : `r${escapeHtml(String(entry.revision))}`}</td>
                <td>${escapeHtml(entry.author || '')}</td>
                <td>${escapeHtml(formatDate(entry.date))}</td>
                <td class="actions">
                    <button type="button" class="secondary small" data-cmd="log" data-url="${escapeHtml(entry.url)}" data-name="${escapeHtml(entry.name)}" data-kind="${escapeHtml(entry.kind)}">Log</button>
                    ${isDir ? `<button type="button" class="secondary small" data-cmd="checkout" data-url="${escapeHtml(entry.url)}" data-name="${escapeHtml(entry.name)}">Checkout</button>` : ''}
                    ${isDir ? `<button type="button" class="secondary small" data-cmd="export" data-url="${escapeHtml(entry.url)}" data-name="${escapeHtml(entry.name)}">Export</button>` : ''}
                    <button type="button" class="secondary small" data-cmd="copy" data-url="${escapeHtml(entry.url)}" data-name="${escapeHtml(entry.name)}">Copy URL</button>
                </td>
            </tr>`;
        }).join('')}</tbody>
    </table>`;
}

function buildHtml(state) {
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const home = !!state.home;
    const errorHidden = state.error ? '' : ' hidden';
    const upDisabled = state.canUp ? '' : ' disabled';
    const rootDisabled = state.canRoot ? '' : ' disabled';
    const backDisabled = state.canBack ? '' : ' disabled';
    const forwardDisabled = state.canForward ? '' : ' disabled';
    const removeDisabled = state.canRemove ? '' : ' disabled';
    const current = home ? '' : state.url;
    const repositoryRoot = state.repoRoot ? `<div class="muted">Repository root: ${escapeHtml(state.repoRoot)}</div>` : '';
    const content = home
        ? `<div class="section-title">Repositories</div>${renderHomeRows(state.homeItems)}`
        : `<div class="section-title">${escapeHtml(state.url)}</div>${repositoryRoot}${renderEntryRows(state.entries)}`;

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>SVN Repository Browser</title>
<style>
    :root { color-scheme: light dark; }
    [hidden] { display: none !important; }
    body {
        margin: 0;
        padding: 16px 20px 30px;
        background: var(--vscode-editor-background);
        color: var(--vscode-editor-foreground);
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size);
    }
    h1 { font-size: 16px; font-weight: 600; margin: 0 0 10px; }
    .url-form { display: flex; gap: 8px; margin-bottom: 10px; }
    .url-form input {
        flex: 1;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
        padding: 5px 7px;
        font-family: var(--vscode-editor-font-family);
        font-size: 12px;
    }
    .toolbar { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 14px; }
    .toolbar .spacer { flex: 1; }
    button {
        border: none;
        border-radius: 3px;
        padding: 5px 10px;
        cursor: pointer;
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        font-family: inherit;
        font-size: 12px;
    }
    button:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
    button:disabled { opacity: 0.45; cursor: default; }
    button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
    button.secondary:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground); }
    button.small { padding: 3px 8px; font-size: 11px; }
    button.link {
        background: none;
        border: none;
        padding: 0;
        color: var(--vscode-textLink-foreground);
        cursor: pointer;
        font-family: var(--vscode-editor-font-family);
        font-size: 12px;
        text-align: left;
        word-break: break-all;
    }
    button.link:hover { text-decoration: underline; }
    .muted { color: var(--vscode-descriptionForeground); font-size: 12px; margin-bottom: 10px; }
    .section-title { font-weight: 600; margin: 8px 0 10px; }
    .repo-row { display: flex; align-items: center; gap: 10px; padding: 7px 0; border-bottom: 1px solid var(--vscode-panel-border); }
    .repo-row .link { flex: 1; }
    .tag {
        display: inline-block;
        padding: 1px 6px;
        border: 1px solid var(--vscode-panel-border);
        border-radius: 3px;
        color: var(--vscode-descriptionForeground);
        font-size: 10px;
        white-space: nowrap;
    }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 6px; border-bottom: 1px solid var(--vscode-panel-border); vertical-align: top; }
    th { font-size: 11px; color: var(--vscode-descriptionForeground); font-weight: 600; }
    td { font-size: 12px; }
    td.actions { white-space: nowrap; }
    td.actions button { margin-right: 4px; }
    .empty { padding: 24px 0; color: var(--vscode-descriptionForeground); }
    .error { color: var(--vscode-errorForeground); margin: 0 0 10px; white-space: pre-wrap; }
    .status { color: var(--vscode-descriptionForeground); margin: 0 0 10px; }
</style>
</head>
<body>
    <h1>SVN Repository Browser</h1>
    <form id="url-form" class="url-form">
        <input id="url-input" type="text" value="${escapeHtml(current)}" placeholder="https://server/svn/repository" spellcheck="false">
        <button type="submit">Go</button>
    </form>
    <div class="toolbar">
        <button type="button" class="secondary" data-action="home">Home</button>
        <button type="button" class="secondary" data-action="up"${upDisabled}>Up</button>
        <button type="button" class="secondary" data-action="back"${backDisabled}>Back</button>
        <button type="button" class="secondary" data-action="forward"${forwardDisabled}>Forward</button>
        <button type="button" class="secondary" data-action="root"${rootDisabled}>Repository Root</button>
        <button type="button" class="secondary" data-action="refresh">Refresh</button>
        <span class="spacer"></span>
        <button type="button" data-action="add">Add Repository URL</button>
        <button type="button" class="secondary" data-action="remove"${removeDisabled}>Remove</button>
    </div>
    <div id="error" class="error"${errorHidden}>${escapeHtml(state.error || '')}</div>
    <div id="status" class="status" hidden></div>
    ${content}
    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        const urlForm = document.getElementById('url-form');
        const urlInput = document.getElementById('url-input');
        const statusBox = document.getElementById('status');
        const errorBox = document.getElementById('error');

        if (urlForm) {
            urlForm.addEventListener('submit', function (event) {
                event.preventDefault();
                vscode.postMessage({ command: 'go', url: urlInput.value });
            });
        }

        document.addEventListener('click', function (event) {
            const action = event.target.closest('[data-action]');
            if (action) {
                vscode.postMessage({
                    command: action.getAttribute('data-action'),
                    url: action.getAttribute('data-url') || ''
                });
                return;
            }
            const item = event.target.closest('[data-cmd]');
            if (!item) return;
            vscode.postMessage({
                command: item.getAttribute('data-cmd'),
                url: item.getAttribute('data-url') || '',
                name: item.getAttribute('data-name') || '',
                kind: item.getAttribute('data-kind') || ''
            });
        });

        window.addEventListener('message', function (event) {
            const data = event.data || {};
            if (data.command === 'busy') {
                statusBox.textContent = data.busy ? (data.text || 'Loading...') : '';
                statusBox.hidden = !data.busy;
            } else if (data.command === 'error') {
                statusBox.hidden = true;
                errorBox.textContent = data.message || 'The operation failed.';
                errorBox.hidden = !data.message;
            }
        });
    </script>
</body>
</html>`;
}

class RepoBrowserPanel {
    static current;

    static async show(deps, url, client) {
        if (RepoBrowserPanel.current) {
            const instance = RepoBrowserPanel.current;
            instance.panel.reveal(vscode.ViewColumn.Beside);
            if (url) {
                await instance.navigate(url, { client });
            } else {
                await instance.showHome();
            }
            return instance;
        }
        const panel = vscode.window.createWebviewPanel(
            'svnc.repoBrowser.view',
            'SVN Repository Browser',
            vscode.ViewColumn.Beside,
            { enableScripts: true, retainContextWhenHidden: true }
        );
        panel.webview.html = '<!DOCTYPE html><html lang="en"><body style="font-family: sans-serif; padding: 16px;">Loading repository...</body></html>';
        const instance = new RepoBrowserPanel(deps, panel);
        RepoBrowserPanel.current = instance;
        if (url) {
            await instance.navigate(url, { client });
        } else {
            await instance.showHome();
        }
        return instance;
    }

    static async refreshCurrent() {
        if (RepoBrowserPanel.current) await RepoBrowserPanel.current.refresh();
    }

    constructor(deps, panel) {
        this.deps = deps;
        this.panel = panel;
        this.disposed = false;
        this.loading = false;
        this.home = true;
        this.url = '';
        this.repoRoot = '';
        this.entries = [];
        this.homeItems = [];
        this.error = '';
        this.client = undefined;
        this.history = [];
        this.index = -1;
        this.messageDisposable = panel.webview.onDidReceiveMessage((message) => this.onMessage(message));
        panel.onDidDispose(() => this.handleDispose());
    }

    handleDispose() {
        this.disposed = true;
        try { this.messageDisposable.dispose(); } catch { /* ignore */ }
        this.messageDisposable = undefined;
        if (RepoBrowserPanel.current === this) RepoBrowserPanel.current = undefined;
    }

    dispose() {
        if (this.disposed) return;
        this.panel.dispose();
    }

    post(message) {
        if (this.disposed) return;
        this.panel.webview.postMessage(message);
    }

    async showHome() {
        if (this.disposed || this.loading) return;
        this.loading = true;
        this.post({ command: 'busy', busy: true, text: 'Loading repositories...' });
        try {
            this.home = true;
            this.url = '';
            this.repoRoot = '';
            this.entries = [];
            this.error = '';
            this.homeItems = await this.collectHomeItems();
            this.render();
        } finally {
            this.loading = false;
        }
    }

    async collectHomeItems() {
        const items = [];
        const seen = new Set();
        const saved = new Set(this.deps.repoBrowser.getSavedUrls());
        for (const client of this.deps.registry.clients) {
            try {
                const info = await client.getInfo();
                const url = normalizeUrl(info.url);
                if (!url || seen.has(url)) continue;
                seen.add(url);
                items.push({
                    url,
                    name: url,
                    workingCopy: true,
                    saved: saved.has(url)
                });
            } catch {
                // A working copy without a reachable URL is not useful here.
            }
        }
        for (const url of saved) {
            if (seen.has(url)) continue;
            seen.add(url);
            items.push({
                url,
                name: url,
                workingCopy: false,
                saved: true
            });
        }
        items.sort((a, b) => a.name.localeCompare(b.name));
        return items;
    }

    async navigate(url, options) {
        const opts = options || {};
        const target = normalizeUrl(url);
        if (!target) {
            await this.showHome();
            return;
        }
        if (this.disposed || this.loading) return;
        this.loading = true;
        this.post({ command: 'busy', busy: true, text: `Loading ${target}...` });
        const client = opts.client || this.client || this.deps.registry.defaultClient();
        let repoRoot = opts.repoRoot || this.repoRoot;
        try {
            if (!repoRoot || !isUrlInside(repoRoot, target)) {
                try {
                    const info = await client.urlInfo(target);
                    repoRoot = normalizeUrl(info.repositoryRoot || '');
                } catch {
                    repoRoot = '';
                }
            }
            const entries = await client.list(target);
            if (this.disposed) return;
            this.client = client;
            this.home = false;
            this.url = target;
            this.repoRoot = repoRoot || '';
            this.entries = entries
                .map((entry) => ({ ...entry, url: joinUrl(target, entry.name) }))
                .sort((a, b) => {
                    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
                    return a.name.localeCompare(b.name);
                });
            this.error = '';
            if (opts.history !== false) {
                this.history = this.history.slice(0, this.index + 1);
                if (this.history[this.history.length - 1] !== target) {
                    this.history.push(target);
                    this.index = this.history.length - 1;
                }
            }
            this.render();
        } catch (error) {
            if (this.disposed) return;
            this.client = client;
            this.home = false;
            this.url = target;
            this.repoRoot = repoRoot && isUrlInside(repoRoot, target) ? repoRoot : '';
            this.entries = [];
            this.error = error && error.message ? error.message : String(error);
            this.render();
            this.deps.logger.error(`Failed to browse ${target}`, error);
        } finally {
            this.loading = false;
        }
    }

    parentOfCurrent() {
        if (!this.url) return '';
        const parent = parentUrl(this.url);
        if (!parent) return '';
        if (this.repoRoot && !isUrlInside(this.repoRoot, parent)) return '';
        return parent;
    }

    state() {
        const canUp = !this.home && !!this.parentOfCurrent();
        const canRoot = !this.home && !!this.repoRoot && this.url !== this.repoRoot;
        return {
            home: this.home,
            url: this.url,
            repoRoot: this.repoRoot,
            entries: this.entries,
            homeItems: this.homeItems,
            error: this.error,
            canUp,
            canRoot,
            canBack: this.index > 0,
            canForward: this.index >= 0 && this.index < this.history.length - 1,
            canRemove: !this.home && this.deps.repoBrowser.hasUrl(this.url)
        };
    }

    render() {
        if (this.disposed) return;
        const state = this.state();
        this.panel.title = state.home
            ? 'SVN Repository Browser'
            : `SVN Repository Browser — ${basename(state.url) || state.url}`;
        this.panel.webview.html = buildHtml(state);
    }

    refresh() {
        if (this.home) return this.showHome();
        return this.navigate(this.url, { history: false, repoRoot: this.repoRoot });
    }

    async addRepository() {
        const url = await this.deps.repoBrowser.addUrlInteractive();
        if (url) {
            await this.navigate(url);
        } else if (this.home) {
            await this.showHome();
        }
    }

    async removeRepository(url) {
        const target = normalizeUrl(url || this.url);
        if (!target) return;
        const removed = await this.deps.repoBrowser.removeUrl(target);
        if (!removed) return;
        if (this.home || this.url === target) {
            await this.showHome();
        } else {
            this.render();
        }
    }

    clientFor() {
        return this.client || this.deps.registry.defaultClient();
    }

    showActionError(error) {
        if (!error || error.code === 'ECANCELED') return;
        this.deps.logger.error('Repository browser action failed', error);
        this.post({ command: 'error', message: error.message || String(error) });
        vscode.window.showErrorMessage(`SVN: ${error.message || String(error)}`, 'Show Output').then((choice) => {
            if (choice === 'Show Output') this.deps.logger.show();
        });
    }

    async onMessage(message) {
        if (!message || this.disposed) return;
        const command = message.command;
        const url = message.url ? normalizeUrl(message.url) : '';
        try {
            if (command === 'go') {
                if (url) await this.navigate(url);
                else await this.showHome();
                return;
            }
            if (command === 'openDir') {
                if (url) await this.navigate(url);
                return;
            }
            if (command === 'openFile') {
                if (!url) return;
                await vscode.commands.executeCommand('svnc.repoOpen', {
                    url,
                    name: message.name,
                    client: this.clientFor()
                });
                return;
            }
            if (command === 'home') {
                await this.showHome();
                return;
            }
            if (command === 'up') {
                const parent = this.parentOfCurrent();
                if (parent) await this.navigate(parent);
                return;
            }
            if (command === 'root') {
                if (this.repoRoot && this.repoRoot !== this.url) await this.navigate(this.repoRoot);
                return;
            }
            if (command === 'back') {
                if (this.index > 0) {
                    this.index -= 1;
                    await this.navigate(this.history[this.index], { history: false });
                }
                return;
            }
            if (command === 'forward') {
                if (this.index >= 0 && this.index < this.history.length - 1) {
                    this.index += 1;
                    await this.navigate(this.history[this.index], { history: false });
                }
                return;
            }
            if (command === 'refresh') {
                await this.refresh();
                return;
            }
            if (command === 'add') {
                await this.addRepository();
                return;
            }
            if (command === 'remove') {
                await this.removeRepository(url);
                return;
            }
            if (command === 'log') {
                if (!url) return;
                await LogPanel.show(this.deps, this.clientFor(), url, message.name || basename(url));
                return;
            }
            if (command === 'checkout') {
                if (!url) return;
                await vscode.commands.executeCommand('svnc.repoCheckout', {
                    url,
                    name: message.name,
                    client: this.clientFor()
                });
                return;
            }
            if (command === 'export') {
                if (!url) return;
                await vscode.commands.executeCommand('svnc.repoExport', {
                    url,
                    name: message.name,
                    client: this.clientFor()
                });
                return;
            }
            if (command === 'copy') {
                if (!url) return;
                await vscode.env.clipboard.writeText(url);
                vscode.window.setStatusBarMessage(`Copied: ${url}`, 3000);
            }
        } catch (error) {
            this.showActionError(error);
        }
    }
}

module.exports = { RepoBrowserPanel, buildHtml };
