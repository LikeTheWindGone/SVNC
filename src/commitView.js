'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { escapeHtml, truncate } = require('./util');
const {
    COMMITTABLE_KINDS,
    buildTargetsFile,
    defaultChecked,
    displayPath,
    filterEntriesBySelection,
    isSelectable,
    removeNestedPaths,
    statusKind
} = require('./commitPlan');

const RECENT_KEY = 'svnc.commitMessages';

const STATUS_LABELS = {
    modified: 'Modified',
    added: 'Added',
    deleted: 'Deleted',
    replaced: 'Replaced',
    conflicted: 'Conflicted',
    unversioned: 'Unversioned',
    missing: 'Missing'
};

const STATUS_BADGES = {
    modified: 'M',
    added: 'A',
    deleted: 'D',
    replaced: 'R',
    conflicted: 'C',
    unversioned: '?',
    missing: '!'
};

function isDirectorySync(target) {
    try {
        return fs.statSync(target).isDirectory();
    } catch {
        return false;
    }
}

function buildCommitHtml(state) {
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const entries = state.entries || [];
    const selectable = entries.filter((entry) => entry.selectable);
    const selectedCount = entries.filter((entry) => entry.checked && entry.selectable).length;
    const scoped = !!state.scoped;
    const emptyText = scoped
        ? 'No committable changes for the selected paths.'
        : 'No committable changes.';

    const rows = entries.map((entry) => {
        const checked = entry.checked && entry.selectable ? ' checked' : '';
        const disabled = entry.selectable ? '' : ' disabled';
        let hint = '';
        if (entry.kind === 'conflicted') {
            hint = ' <span class="hint warn">Resolve the conflict first</span>';
        } else if (entry.kind === 'unversioned') {
            hint = ' <span class="hint">will be added automatically</span>';
        } else if (entry.kind === 'missing') {
            hint = ' <span class="hint">will be scheduled for deletion</span>';
        }
        const search = `${entry.display} ${entry.label}`.toLowerCase();
        return `
            <tr class="row kind-${escapeHtml(entry.kind)}" data-path="${escapeHtml(entry.path)}" data-search="${escapeHtml(search)}">
                <td class="check-cell"><input type="checkbox" class="file-check"${checked}${disabled}></td>
                <td class="badge-cell"><span class="badge badge-${escapeHtml(entry.kind)}">${escapeHtml(entry.badge)}</span></td>
                <td class="path-cell"><button type="button" class="path-link" data-diff="${escapeHtml(entry.path)}" title="Show diff">${escapeHtml(entry.display)}</button>${hint}</td>
                <td class="kind-cell">${escapeHtml(entry.label)}</td>
            </tr>`;
    }).join('');

    const recentOptions = (state.recentMessages || []).map((message) => (
        `<option value="${escapeHtml(message)}">${escapeHtml(truncate(message.replace(/\s+/g, ' '), 90))}</option>`
    )).join('');

    const info = state.info || {};
    const revision = info.revision ? `Working copy at r${info.revision}` : '';
    const urlLine = info.url
        ? `<div class="muted" title="${escapeHtml(info.url)}">${escapeHtml(truncate(info.url, 100))}</div>`
        : '';
    const errorHidden = state.error ? '' : ' hidden';

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>SVN Commit</title>
<style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    body {
        margin: 0;
        padding: 0;
        background: var(--vscode-editor-background);
        color: var(--vscode-editor-foreground);
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size);
    }
    .header { padding: 14px 18px 10px; border-bottom: 1px solid var(--vscode-panel-border); }
    .header h1 { font-size: 16px; font-weight: 600; margin: 0 0 4px; }
    .muted { color: var(--vscode-descriptionForeground); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .toolbar {
        display: flex;
        gap: 8px;
        align-items: center;
        padding: 10px 18px;
        border-bottom: 1px solid var(--vscode-panel-border);
        flex-wrap: wrap;
    }
    .toolbar input[type="search"] {
        flex: 1;
        min-width: 160px;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
        padding: 4px 6px;
        font-family: inherit;
        font-size: 12px;
    }
    .table-wrap { padding: 0 18px; max-height: 42vh; overflow: auto; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 5px 6px; border-bottom: 1px solid var(--vscode-panel-border); vertical-align: top; }
    th { position: sticky; top: 0; background: var(--vscode-editor-background); font-weight: 600; font-size: 12px; }
    .check-cell { width: 28px; }
    .badge-cell { width: 22px; }
    .badge { display: inline-block; min-width: 16px; font-weight: 700; text-align: center; }
    .badge-modified { color: var(--vscode-gitDecoration-modifiedResourceForeground); }
    .badge-added { color: var(--vscode-gitDecoration-addedResourceForeground); }
    .badge-deleted { color: var(--vscode-gitDecoration-deletedResourceForeground); }
    .badge-replaced { color: var(--vscode-gitDecoration-modifiedResourceForeground); }
    .badge-conflicted { color: var(--vscode-gitDecoration-conflictingResourceForeground); }
    .badge-unversioned { color: var(--vscode-gitDecoration-untrackedResourceForeground); }
    .badge-missing { color: var(--vscode-gitDecoration-deletedResourceForeground); }
    .path-cell { width: 100%; }
    .path-link {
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
    .path-link:hover { text-decoration: underline; }
    .kind-cell { color: var(--vscode-descriptionForeground); font-size: 12px; white-space: nowrap; }
    .hint { color: var(--vscode-descriptionForeground); font-size: 11px; }
    .warn { color: var(--vscode-errorForeground); }
    .message-area { padding: 10px 18px; }
    .message-area label { display: block; margin-bottom: 4px; }
    textarea {
        width: 100%;
        min-height: 90px;
        resize: vertical;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
        padding: 6px;
        font-family: var(--vscode-editor-font-family);
        font-size: var(--vscode-editor-font-size);
    }
    .recent { display: flex; gap: 8px; align-items: center; margin-top: 6px; }
    select {
        background: var(--vscode-dropdown-background);
        color: var(--vscode-dropdown-foreground);
        border: 1px solid var(--vscode-dropdown-border, var(--vscode-panel-border));
        padding: 3px;
        max-width: 100%;
        font-family: inherit;
        font-size: 12px;
    }
    .footer {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 10px 18px 16px;
        gap: 12px;
        flex-wrap: wrap;
    }
    .summary { color: var(--vscode-descriptionForeground); font-size: 12px; }
    .actions { display: flex; gap: 8px; }
    button {
        border: none;
        border-radius: 3px;
        padding: 5px 12px;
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
    .error { color: var(--vscode-errorForeground); margin: 0 18px 8px; white-space: pre-wrap; }
    .status { color: var(--vscode-descriptionForeground); margin: 0 18px 8px; }
    .empty { padding: 30px 18px; color: var(--vscode-descriptionForeground); }
    .message-area .hint { margin-top: 6px; }
</style>
</head>
<body>
    <div class="header">
        <h1>SVN Commit</h1>
        <div class="muted">${escapeHtml(state.target || '')}</div>
        ${revision ? `<div class="muted">${escapeHtml(revision)}</div>` : ''}
        ${urlLine}
    </div>
    <div class="toolbar">
        <input id="filter" type="search" placeholder="Filter files...">
        <button type="button" class="secondary" data-action="select-all">Select All</button>
        <button type="button" class="secondary" data-action="select-none">Select None</button>
        <button type="button" class="secondary" data-action="refresh" id="refresh-button">Refresh</button>
    </div>
    ${entries.length
        ? `<div class="table-wrap">
        <table>
            <thead><tr><th></th><th></th><th>Path</th><th>Status</th></tr></thead>
            <tbody>${rows}</tbody>
        </table>
    </div>`
        : `<div class="empty">${escapeHtml(emptyText)}</div>`}
    <div class="message-area">
        <label class="muted" for="message">Commit message</label>
        <textarea id="message" spellcheck="true" placeholder="Describe the change (required)">${escapeHtml(state.message || '')}</textarea>
        <div class="recent">
            <span class="muted">Recent:</span>
            <select id="recent"${recentOptions ? '' : ' disabled'}>
                <option value="">${recentOptions ? 'Choose a recent message...' : 'No recent messages'}</option>
                ${recentOptions}
            </select>
        </div>
        <div class="hint">Unversioned files are added automatically when selected. Conflicts must be resolved before committing.</div>
    </div>
    <div id="error" class="error"${errorHidden}>${escapeHtml(state.error || '')}</div>
    <div id="status" class="status" hidden></div>
    <div class="footer">
        <div class="summary"><span id="selected-count">${selectedCount}</span> of ${selectable.length} file(s) selected</div>
        <div class="actions">
            <button type="button" class="secondary" data-action="cancel">Cancel</button>
            <button type="button" data-action="commit" id="commit-button"${selectedCount ? '' : ' disabled'}>Commit</button>
        </div>
    </div>
    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        const rows = Array.prototype.slice.call(document.querySelectorAll('tr.row'));
        const message = document.getElementById('message');
        const errorBox = document.getElementById('error');
        const statusBox = document.getElementById('status');
        const commitButton = document.getElementById('commit-button');
        const refreshButton = document.getElementById('refresh-button');
        const countNode = document.getElementById('selected-count');
        const filterInput = document.getElementById('filter');
        const recent = document.getElementById('recent');
        let isBusy = false;

        function selectedRows() {
            return rows.filter(function (row) {
                const checkbox = row.querySelector('.file-check');
                return checkbox && checkbox.checked && !checkbox.disabled;
            });
        }

        function updateSelection() {
            const count = selectedRows().length;
            countNode.textContent = String(count);
            commitButton.disabled = isBusy || count === 0;
        }

        function showError(text) {
            errorBox.textContent = text || '';
            errorBox.hidden = !text;
        }

        function setBusy(busy, text) {
            isBusy = !!busy;
            statusBox.textContent = busy ? (text || 'Working...') : '';
            statusBox.hidden = !busy;
            refreshButton.disabled = isBusy;
            updateSelection();
        }

        function applyFilter() {
            const query = (filterInput.value || '').trim().toLowerCase();
            rows.forEach(function (row) {
                row.hidden = !!query && (row.getAttribute('data-search') || '').indexOf(query) === -1;
            });
            updateSelection();
        }

        function submit() {
            const paths = selectedRows().map(function (row) { return row.getAttribute('data-path'); });
            if (paths.length === 0) {
                showError('Select at least one file.');
                return;
            }
            if (!message.value.trim()) {
                showError('Enter a commit message.');
                message.focus();
                return;
            }
            showError('');
            setBusy(true, 'Committing...');
            vscode.postMessage({ command: 'commit', message: message.value, paths: paths });
        }

        document.addEventListener('change', function (event) {
            if (event.target && event.target.classList && event.target.classList.contains('file-check')) {
                updateSelection();
            }
        });

        document.addEventListener('click', function (event) {
            const actionButton = event.target.closest('[data-action]');
            if (actionButton) {
                const action = actionButton.getAttribute('data-action');
                if (action === 'select-all') {
                    rows.forEach(function (row) {
                        if (row.hidden) return;
                        const checkbox = row.querySelector('.file-check');
                        if (checkbox && !checkbox.disabled) checkbox.checked = true;
                    });
                    updateSelection();
                } else if (action === 'select-none') {
                    rows.forEach(function (row) {
                        const checkbox = row.querySelector('.file-check');
                        if (checkbox && !checkbox.disabled) checkbox.checked = false;
                    });
                    updateSelection();
                } else if (action === 'refresh') {
                    showError('');
                    vscode.postMessage({ command: 'refresh', message: message.value });
                } else if (action === 'cancel') {
                    vscode.postMessage({ command: 'cancel' });
                } else if (action === 'commit') {
                    submit();
                }
                return;
            }
            const diffLink = event.target.closest('[data-diff]');
            if (diffLink) {
                vscode.postMessage({ command: 'diff', path: diffLink.getAttribute('data-diff') });
            }
        });

        filterInput.addEventListener('input', applyFilter);

        recent.addEventListener('change', function () {
            if (!recent.value) return;
            message.value = recent.value;
            message.focus();
        });

        message.addEventListener('keydown', function (event) {
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault();
                submit();
            }
        });

        window.addEventListener('message', function (event) {
            const data = event.data || {};
            if (data.command === 'busy') {
                setBusy(!!data.busy, data.text || '');
            } else if (data.command === 'error') {
                setBusy(false, '');
                showError(data.message || 'The commit failed.');
            }
        });

        applyFilter();
    </script>
</body>
</html>`;
}

class CommitPanel {
    static current;

    static async show(deps, client, options) {
        if (CommitPanel.current) CommitPanel.current.dispose();
        const title = `SVN Commit — ${path.basename(client.cwd) || client.cwd}`;
        const panel = vscode.window.createWebviewPanel(
            'svnc.commit',
            title,
            vscode.ViewColumn.Active,
            { enableScripts: true, retainContextWhenHidden: true }
        );
        panel.webview.html = '<!DOCTYPE html><html lang="en"><body style="font-family: sans-serif; padding: 16px;">Loading SVN status...</body></html>';
        const instance = new CommitPanel(deps, client, panel, options || {});
        CommitPanel.current = instance;
        await instance.load();
        return instance;
    }

    constructor(deps, client, panel, options) {
        this.deps = deps;
        this.client = client;
        this.panel = panel;
        this.options = options;
        this.entries = [];
        this.info = undefined;
        this.busy = false;
        this.disposed = false;
        this.initialMessage = String(options.message || '');
        this.recentMessages = this.readRecentMessages();
        this.messageDisposable = panel.webview.onDidReceiveMessage((message) => this.onMessage(message));
        this.disposeListener = panel.onDidDispose(() => this.handleDispose());
    }

    readRecentMessages() {
        const value = this.deps.context.globalState.get(RECENT_KEY, []);
        if (!Array.isArray(value)) return [];
        return value.filter((item) => typeof item === 'string' && item.trim()).slice(0, 10);
    }

    handleDispose() {
        this.disposed = true;
        try { this.messageDisposable.dispose(); } catch { /* ignore */ }
        this.messageDisposable = undefined;
        if (CommitPanel.current === this) CommitPanel.current = undefined;
    }

    dispose() {
        if (this.disposed) return;
        this.panel.dispose();
    }

    post(message) {
        if (this.disposed) return;
        this.panel.webview.postMessage(message);
    }

    async load() {
        if (this.disposed) return;
        this.post({ command: 'busy', busy: true, text: 'Loading working copy status...' });
        try {
            const info = await this.client.getInfo().catch(() => undefined);
            const status = await this.client.getStatus({ silent: false, remote: false });
            if (this.disposed) return;
            this.info = info;
            this.entries = this.buildEntries(status);
            this.render();
        } catch (error) {
            if (this.disposed) return;
            this.renderError(error);
            this.deps.logger.error('Failed to load commit status', error);
        }
    }

    buildEntries(status) {
        const filtered = filterEntriesBySelection(status, this.options.paths || []);
        const entries = [];
        const seen = new Set();
        for (const item of filtered) {
            const kind = statusKind(item);
            if (!COMMITTABLE_KINDS.has(kind)) continue;
            const resolved = path.resolve(item.path);
            if (seen.has(resolved)) continue;
            seen.add(resolved);
            entries.push({
                path: resolved,
                kind,
                label: STATUS_LABELS[kind] || kind,
                badge: STATUS_BADGES[kind] || '?',
                display: displayPath(this.client.cwd, resolved),
                checked: defaultChecked(kind),
                selectable: isSelectable(kind)
            });
        }
        entries.sort((a, b) => a.display.localeCompare(b.display));
        return entries;
    }

    render() {
        if (this.disposed) return;
        this.panel.webview.html = buildCommitHtml({
            target: this.client.cwd,
            info: this.info,
            entries: this.entries,
            message: this.initialMessage,
            recentMessages: this.recentMessages,
            scoped: Array.isArray(this.options.paths) && this.options.paths.length > 0
        });
    }

    renderError(error) {
        if (this.disposed) return;
        const message = error && error.message ? error.message : String(error);
        this.panel.webview.html = buildCommitHtml({
            target: this.client.cwd,
            info: this.info,
            entries: [],
            message: this.initialMessage,
            recentMessages: this.recentMessages,
            scoped: Array.isArray(this.options.paths) && this.options.paths.length > 0,
            error: message
        });
    }

    entryForPath(value) {
        if (!value) return undefined;
        const resolved = path.resolve(String(value));
        return this.entries.find((entry) => entry.path === resolved);
    }

    async onMessage(message) {
        if (!message || this.disposed) return;
        try {
            if (message.command === 'cancel') {
                this.dispose();
                return;
            }
            if (message.command === 'refresh') {
                if (typeof message.message === 'string') this.initialMessage = message.message;
                await this.load();
                return;
            }
            if (message.command === 'diff') {
                const entry = this.entryForPath(message.path);
                if (entry) await this.deps.virtualDocs.openDiff(entry.path);
                return;
            }
            if (message.command === 'commit') {
                await this.commit(
                    String(message.message || ''),
                    Array.isArray(message.paths) ? message.paths : []
                );
            }
        } catch (error) {
            this.deps.logger.error('Commit panel operation failed', error);
            this.post({ command: 'error', message: error.message || String(error) });
            this.post({ command: 'busy', busy: false });
        }
    }

    async commit(message, rawPaths) {
        if (this.busy) return;
        const entries = [];
        const seen = new Set();
        for (const value of rawPaths) {
            const entry = this.entryForPath(value);
            if (!entry || !entry.selectable || seen.has(entry.path)) continue;
            seen.add(entry.path);
            entries.push(entry);
        }
        if (entries.length === 0) {
            this.post({ command: 'error', message: 'Select at least one committable file.' });
            return;
        }
        if (!message.trim()) {
            this.post({ command: 'error', message: 'Enter a commit message.' });
            return;
        }

        this.busy = true;
        this.initialMessage = message;
        const storage = this.deps.context.globalStorageUri.fsPath;
        const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const messageFile = path.join(storage, `commit-${stamp}.txt`);
        const targetsFile = path.join(storage, `targets-${stamp}.txt`);
        const addFile = path.join(storage, `add-${stamp}.txt`);

        try {
            await fs.promises.mkdir(storage, { recursive: true });
            await fs.promises.writeFile(messageFile, message, 'utf8');

            const unversioned = entries.filter((entry) => entry.kind === 'unversioned');
            if (unversioned.length) {
                this.post({ command: 'busy', busy: true, text: 'Adding unversioned files...' });
                const addTargets = removeNestedPaths(unversioned.map((entry) => entry.path), isDirectorySync);
                await fs.promises.writeFile(addFile, buildTargetsFile(addTargets), 'utf8');
                await this.client.run(['add', '--parents', '--targets', addFile], {
                    cwd: this.client.cwd,
                    timeout: 180000
                });
                for (const entry of unversioned) {
                    entry.kind = 'added';
                    entry.label = STATUS_LABELS.added;
                    entry.badge = STATUS_BADGES.added;
                }
            }

            const missing = entries.filter((entry) => entry.kind === 'missing');
            if (missing.length) {
                this.post({ command: 'busy', busy: true, text: 'Scheduling missing files for deletion...' });
                await this.client.run(['delete', '--force', ...missing.map((entry) => entry.path)], {
                    cwd: this.client.cwd,
                    timeout: 180000
                });
                for (const entry of missing) {
                    entry.kind = 'deleted';
                    entry.label = STATUS_LABELS.deleted;
                    entry.badge = STATUS_BADGES.deleted;
                }
            }

            const commitTargets = removeNestedPaths(entries.map((entry) => entry.path), isDirectorySync);
            await fs.promises.writeFile(targetsFile, buildTargetsFile(commitTargets), 'utf8');

            this.post({ command: 'busy', busy: true, text: 'Committing...' });
            const output = await this.client.run(
                ['commit', '--encoding', 'UTF-8', '-F', messageFile, '--targets', targetsFile],
                { cwd: this.client.cwd, timeout: 300000 }
            );

            const match = /Committed revision (\d+)/i.exec(output);
            const revision = match ? match[1] : '';
            await this.rememberMessage(message);
            try {
                const sourceControl = this.options.sourceControl;
                if (sourceControl && sourceControl.inputBox.value === message) {
                    sourceControl.inputBox.value = '';
                }
            } catch { /* ignore */ }
            this.deps.scmManager.refreshAll({ reason: 'commit' })
                .catch((error) => this.deps.logger.warn(`Refresh after commit failed: ${error.message}`));
            if (this.deps.statusBar) {
                this.deps.statusBar.refresh().catch(() => { /* ignore */ });
            }
            vscode.window.showInformationMessage(revision ? `Committed revision r${revision}.` : 'Commit completed.');
            this.dispose();
        } catch (error) {
            this.deps.logger.error('Commit failed', error);
            this.post({ command: 'error', message: error.message || String(error) });
            this.post({ command: 'busy', busy: false });
        } finally {
            this.busy = false;
            for (const file of [messageFile, targetsFile, addFile]) {
                fs.promises.unlink(file).catch(() => { /* ignore */ });
            }
        }
    }

    async rememberMessage(message) {
        const trimmed = message.trim();
        if (!trimmed) return;
        const next = [trimmed, ...this.recentMessages.filter((item) => item !== trimmed)].slice(0, 10);
        this.recentMessages = next;
        try {
            await this.deps.context.globalState.update(RECENT_KEY, next);
        } catch {
            // Message history is a convenience only.
        }
    }
}

module.exports = { CommitPanel, buildCommitHtml };
