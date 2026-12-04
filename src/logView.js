'use strict';

const vscode = require('vscode');
const { escapeHtml, formatDate, isUrl } = require('./util');
const { mergeLogEntries, oldestRevision } = require('./logModel');

function actionClass(action) {
    const value = String(action || '').toLowerCase();
    if (value === 'a') return 'added';
    if (value === 'd') return 'deleted';
    if (value === 'r') return 'replaced';
    return 'modified';
}

function actionLabel(action) {
    const value = String(action || '').toLowerCase();
    if (value === 'a') return 'A';
    if (value === 'd') return 'D';
    if (value === 'r') return 'R';
    if (value === 'm') return 'M';
    return String(action || '?');
}

function buildHtml(entries, options) {
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const canModify = options.canModify;
    const target = escapeHtml(options.target);
    const hasMore = !!options.hasMore;
    const errorHidden = options.error ? '' : ' hidden';

    const cards = entries.length === 0
        ? '<div class="empty">No log entries.</div>'
        : entries.map((entry) => {
            const paths = entry.paths.length
                ? `<ul class="paths">${entry.paths.map((item) => (
                    `<li><span class="action ${actionClass(item.action)}">${escapeHtml(actionLabel(item.action))}</span>${escapeHtml(item.text)}${item.copyFromPath ? `<span class="copyfrom"> (from ${escapeHtml(item.copyFromPath)}@${escapeHtml(String(item.copyFromRev || ''))})</span>` : ''}</li>`
                )).join('')}</ul>`
                : '';
            const search = [
                entry.revision,
                entry.author || '',
                entry.message || '',
                ...entry.paths.map((item) => item.text || '')
            ].join(' ').toLowerCase();
            return `
            <article class="card" data-search="${escapeHtml(search)}">
                <header class="card-header">
                    <span class="revision">r${escapeHtml(String(entry.revision))}</span>
                    <span class="author">${escapeHtml(entry.author || '(no author)')}</span>
                    <span class="date">${escapeHtml(formatDate(entry.date))}</span>
                </header>
                <pre class="message">${escapeHtml(entry.message || '(no commit message)')}</pre>
                ${paths}
                <footer class="card-actions">
                    <button data-cmd="diff" data-rev="${escapeHtml(String(entry.revision))}">Show Changes</button>
                    ${canModify ? `<button class="secondary" data-cmd="update" data-rev="${escapeHtml(String(entry.revision))}">Update to This Revision</button>` : ''}
                    ${canModify ? `<button class="secondary danger" data-cmd="revert" data-rev="${escapeHtml(String(entry.revision))}">Reverse Merge This Commit</button>` : ''}
                    <button class="secondary" data-cmd="copy" data-rev="${escapeHtml(String(entry.revision))}">Copy Revision</button>
                </footer>
            </article>`;
        }).join('');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>SVN Log</title>
<style>
    :root { color-scheme: light dark; }
    [hidden] { display: none !important; }
    body {
        margin: 0;
        padding: 16px 20px 40px;
        background: var(--vscode-editor-background);
        color: var(--vscode-editor-foreground);
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size);
    }
    .toolbar { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; flex-wrap: wrap; }
    .toolbar h1 { font-size: 15px; font-weight: 600; margin: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .filter {
        min-width: 160px;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
        padding: 4px 6px;
        font-family: inherit;
        font-size: 12px;
    }
    .muted { color: var(--vscode-descriptionForeground); font-size: 12px; }
    button {
        border: none;
        padding: 4px 10px;
        border-radius: 3px;
        cursor: pointer;
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        font-family: inherit;
        font-size: 12px;
    }
    button:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
    button:disabled { opacity: 0.5; cursor: default; }
    button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
    button.secondary:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground); }
    button.danger { color: var(--vscode-errorForeground); }
    .card {
        border: 1px solid var(--vscode-panel-border);
        border-radius: 4px;
        padding: 10px 12px;
        margin-bottom: 10px;
        background: var(--vscode-editorWidget-background);
    }
    .card-header { display: flex; gap: 12px; align-items: baseline; flex-wrap: wrap; }
    .revision { color: var(--vscode-textLink-foreground); font-weight: 600; }
    .author { color: var(--vscode-descriptionForeground); }
    .date { color: var(--vscode-descriptionForeground); font-size: 12px; }
    .message { white-space: pre-wrap; word-break: break-word; margin: 8px 0; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); }
    .paths { margin: 4px 0 8px; padding-left: 0; list-style: none; }
    .paths li { font-family: var(--vscode-editor-font-family); font-size: 12px; margin: 2px 0; }
    .action { display: inline-block; width: 16px; font-weight: 700; }
    .action.modified { color: var(--vscode-gitDecoration-modifiedResourceForeground); }
    .action.added { color: var(--vscode-gitDecoration-addedResourceForeground); }
    .action.deleted { color: var(--vscode-gitDecoration-deletedResourceForeground); }
    .action.replaced { color: var(--vscode-gitDecoration-modifiedResourceForeground); }
    .copyfrom { color: var(--vscode-descriptionForeground); }
    .card-actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .empty { padding: 24px 0; color: var(--vscode-descriptionForeground); }
    .error { color: var(--vscode-errorForeground); margin: 0 0 12px; white-space: pre-wrap; }
</style>
</head>
<body>
    <div class="toolbar">
        <h1>SVN Log — ${target}</h1>
        <input id="filter" class="filter" type="search" placeholder="Filter log...">
        <span class="muted">${entries.length} entries</span>
        <button data-cmd="refresh">Refresh</button>
        <button data-cmd="more" id="more-button" class="secondary"${hasMore ? '' : ' hidden'}>Load More</button>
    </div>
    <div id="error" class="error"${errorHidden}>${escapeHtml(options.error || '')}</div>
    ${cards}
    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        const moreButton = document.getElementById('more-button');
        const filterInput = document.getElementById('filter');
        const errorBox = document.getElementById('error');

        document.addEventListener('click', (event) => {
            const button = event.target.closest('button[data-cmd]');
            if (!button) return;
            const command = button.dataset.cmd;
            if (command === 'more') {
                if (moreButton) {
                    moreButton.disabled = true;
                    moreButton.textContent = 'Loading...';
                }
            }
            vscode.postMessage({ command: command, revision: button.dataset.rev || '' });
        });

        if (filterInput) {
            filterInput.addEventListener('input', () => {
                const query = filterInput.value.trim().toLowerCase();
                for (const card of document.querySelectorAll('.card')) {
                    card.hidden = !!query && (card.getAttribute('data-search') || '').indexOf(query) === -1;
                }
            });
        }

        window.addEventListener('message', (event) => {
            const data = event.data || {};
            if (data.command === 'busy') {
                if (moreButton) {
                    moreButton.disabled = !!data.busy;
                    moreButton.textContent = data.busy ? 'Loading...' : 'Load More';
                }
            } else if (data.command === 'error') {
                errorBox.textContent = data.message || '';
                errorBox.hidden = !data.message;
                if (moreButton) {
                    moreButton.disabled = false;
                    moreButton.textContent = 'Load More';
                }
            }
        });
    </script>
</body>
</html>`;
}

class LogPanel {
    static current;

    static async show(deps, client, target, title) {
        if (LogPanel.current) {
            LogPanel.current.dispose();
        }
        const panel = vscode.window.createWebviewPanel(
            'svnc.log',
            `SVN Log — ${title || target}`,
            vscode.ViewColumn.Beside,
            { enableScripts: true, retainContextWhenHidden: true }
        );
        panel.webview.html = '<!DOCTYPE html><html lang="en"><body style="font-family: sans-serif; padding: 16px;">Loading SVN log...</body></html>';
        const instance = new LogPanel(deps, client, target, panel, title);
        LogPanel.current = instance;
        await instance.reload();
        return instance;
    }

    constructor(deps, client, target, panel, title) {
        this.deps = deps;
        this.client = client;
        this.target = target;
        this.panel = panel;
        this.title = title || target;
        this.entries = [];
        this.limit = Math.max(1, Number(vscode.workspace.getConfiguration('svnc').get('logLimit', 100)) || 100);
        this.hasMore = false;
        this.loadingMore = false;
        this.disposed = false;
        this.messageDisposable = panel.webview.onDidReceiveMessage((message) => this.onMessage(message));
        this.disposeListener = panel.onDidDispose(() => this.handleDispose());
    }

    get canModify() {
        return !isUrl(this.target) && !!this.client.rootUri;
    }

    handleDispose() {
        this.disposed = true;
        try { this.messageDisposable.dispose(); } catch { /* ignore */ }
        this.messageDisposable = undefined;
        if (LogPanel.current === this) LogPanel.current = undefined;
    }

    dispose() {
        if (this.disposed) return;
        this.panel.dispose();
    }

    post(message) {
        if (this.disposed) return;
        this.panel.webview.postMessage(message);
    }

    async reload() {
        if (this.disposed) return;
        try {
            this.loadingMore = false;
            this.entries = await this.client.log(this.target, this.limit);
            this.hasMore = this.entries.length >= this.limit;
            this.render();
        } catch (error) {
            this.render(error);
            this.showError(error);
        }
    }

    async loadMore() {
        if (this.disposed || this.loadingMore || !this.hasMore) return;
        this.loadingMore = true;
        this.post({ command: 'busy', busy: true });
        try {
            const oldest = oldestRevision(this.entries);
            if (oldest === undefined || oldest <= 1) {
                this.hasMore = false;
                this.render();
                return;
            }
            const page = await this.client.log(this.target, this.limit, { startRevision: oldest - 1 });
            const merged = mergeLogEntries(this.entries, page);
            const added = merged.length - this.entries.length;
            this.entries = merged;
            this.hasMore = added > 0 && page.length >= this.limit;
            this.render();
        } catch (error) {
            this.post({ command: 'busy', busy: false });
            this.post({ command: 'error', message: error.message || String(error) });
            this.showError(error);
        } finally {
            this.loadingMore = false;
        }
    }

    render(error) {
        if (this.disposed) return;
        const message = error ? (error.message || String(error)) : '';
        this.panel.webview.html = buildHtml(this.entries, {
            canModify: this.canModify,
            target: this.target,
            hasMore: this.hasMore,
            error: message
        });
    }

    showError(error) {
        if (!error || error.code === 'ECANCELED') return;
        vscode.window.showErrorMessage(`SVN: ${error.message || String(error)}`, 'Show Output').then((choice) => {
            if (choice === 'Show Output') this.deps.logger.show();
        });
    }

    async onMessage(message) {
        const command = message && message.command;
        const revision = message && message.revision;
        try {
            if (command === 'refresh') {
                await this.reload();
                return;
            }
            if (command === 'more') {
                await this.loadMore();
                return;
            }
            if (command === 'copy' && revision) {
                await vscode.env.clipboard.writeText(String(revision));
                vscode.window.setStatusBarMessage(`Copied r${revision}`, 3000);
                return;
            }
            if (command === 'diff' && revision) {
                const output = await vscode.window.withProgress(
                    { location: vscode.ProgressLocation.Notification, title: `Loading diff for r${revision}...`, cancellable: true },
                    (progress, token) => this.client.run(['diff', '-c', String(revision), this.target], {
                        cwd: this.client.cwd,
                        url: isUrl(this.target) ? this.target : undefined,
                        silent: false,
                        token,
                        timeout: 180000
                    })
                );
                await this.deps.virtualDocs.showContent(
                    output || '(No textual diff for this revision.)',
                    `Diff for r${revision} — ${this.title}`,
                    'diff',
                    vscode.ViewColumn.Beside
                );
                return;
            }
            if ((command === 'update' || command === 'revert') && revision) {
                if (!this.canModify) return;
                const verb = command === 'update'
                    ? 'update the working copy to this revision'
                    : 'reverse merge this commit (review the result, then commit)';
                const confirmed = await vscode.window.showWarningMessage(
                    `Are you sure you want to ${verb} r${revision}?\nTarget: ${this.target}`,
                    { modal: true },
                    'Continue'
                );
                if (confirmed !== 'Continue') return;
                if (command === 'update') {
                    await this.client.run(['update', '-r', String(revision), this.target], {
                        cwd: this.client.cwd,
                        timeout: 180000
                    });
                    vscode.window.showInformationMessage(`Updated to r${revision}.`);
                } else {
                    await this.client.run(['merge', '-c', `-${revision}`, this.target], {
                        cwd: this.client.cwd,
                        timeout: 180000
                    });
                    vscode.window.showInformationMessage(`Reverse merged r${revision}. Review the changes before committing.`);
                }
                await this.deps.scmManager.refreshAll({ reason: 'log' });
                await this.reload();
            }
        } catch (error) {
            this.showError(error);
        }
    }
}

module.exports = { LogPanel, buildHtml };
