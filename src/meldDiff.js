'use strict';

const vscode = require('vscode');
const { escapeHtml } = require('./util');
const { splitLines, computeRows, annotateBlocks, buildRevertContent } = require('./lineDiff');

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_LINES = 20000;

function cellHtml(cell) {
    if (!cell) return '';
    if (cell.sentinel) return `<span class="no-newline">${escapeHtml(cell.text)}</span>`;
    // Keep blank lines tall enough to align both panes.
    return cell.text === '' ? '\u200b' : escapeHtml(cell.text);
}

// Highlight the differing part inside a changed line, as Meld does.
function changeCells(leftText, rightText) {
    let start = 0;
    const limit = Math.min(leftText.length, rightText.length);
    while (start < limit && leftText[start] === rightText[start]) start += 1;

    let endLeft = leftText.length;
    let endRight = rightText.length;
    while (endLeft > start && endRight > start && leftText[endLeft - 1] === rightText[endRight - 1]) {
        endLeft -= 1;
        endRight -= 1;
    }

    const left = escapeHtml(leftText.slice(0, start))
        + `<span class="inline-del">${escapeHtml(leftText.slice(start, endLeft))}</span>`
        + escapeHtml(leftText.slice(endLeft));
    const right = escapeHtml(rightText.slice(0, start))
        + `<span class="inline-add">${escapeHtml(rightText.slice(start, endRight))}</span>`
        + escapeHtml(rightText.slice(endRight));
    return { left, right };
}

function markerHtml(row, canRevert) {
    if (!row.block) return '';
    const classes = ['band', `band-${row.block.type}`];
    if (row.blockStart) classes.push('band-start');
    if (row.blockEnd) classes.push('band-end');

    let arrows = '';
    if (row.blockStart) {
        const both = row.block.type === 'change';
        if (row.block.type !== 'insert') {
            arrows += `<span class="arrow arrow-left${both ? '' : ' arrow-only'}">◀</span>`;
        }
        if (row.block.type !== 'delete') {
            arrows += `<span class="arrow arrow-right${both ? '' : ' arrow-only'}">▶</span>`;
        }
    }

    const inner = `<span class="${classes.join(' ')}"></span>${arrows}`;
    if (canRevert && row.blockStart) {
        return `<button type="button" class="marker-button" data-block="${row.block.id}" `
            + `title="Revert this block to BASE">${inner}</button>`;
    }
    return inner;
}

function renderRow(row, canRevert) {
    const left = row.left;
    const right = row.right;
    let leftHtml = cellHtml(left);
    let rightHtml = cellHtml(right);
    if (row.type === 'change' && left && right && !left.sentinel && !right.sentinel) {
        const cells = changeCells(left.text, right.text);
        leftHtml = cells.left;
        rightHtml = cells.right;
    }
    const leftNo = left && !left.sentinel ? left.no : '';
    const rightNo = right && !right.sentinel ? right.no : '';
    return `<tr class="r-${row.type}">`
        + `<td class="no${left ? '' : ' filler'}">${leftNo}</td>`
        + `<td class="code ${left ? 'left' : 'filler'}">${leftHtml}</td>`
        + `<td class="marker">${markerHtml(row, canRevert)}</td>`
        + `<td class="no${right ? '' : ' filler'}">${rightNo}</td>`
        + `<td class="code ${right ? 'right' : 'filler'}">${rightHtml}</td>`
        + '</tr>';
}

function overviewHtml(rows) {
    if (!rows.length) return '';
    const total = rows.length;
    const ticks = [];
    for (const row of rows) {
        if (!row.block || !row.blockStart) continue;
        const top = (row.block.start / total) * 100;
        const height = Math.max(((row.block.end - row.block.start + 1) / total) * 100, 0.35);
        ticks.push(
            `<span class="overview-tick tick-${row.block.type}" style="top:${top.toFixed(3)}%;height:${height.toFixed(3)}%"></span>`
        );
    }
    return ticks.length
        ? `<div id="overview" class="overview" title="Change overview">${ticks.join('')}</div>`
        : '';
}

function buildHtml(state) {
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const rows = annotateBlocks((state.rows || []).map((row) => ({ ...row })));
    const canRevert = !!state.canRevert;
    const stats = state.stats || { added: 0, removed: 0 };
    const errorHidden = state.error ? '' : ' hidden';
    const content = rows.length
        ? `<table class="diff">
<thead><tr>
    <th class="no"></th>
    <th class="head">${escapeHtml(state.leftLabel || 'Before')}</th>
    <th class="marker-head"></th>
    <th class="no"></th>
    <th class="head">${escapeHtml(state.rightLabel || 'After')}</th>
</tr></thead>
<tbody>${rows.map((row) => renderRow(row, canRevert)).join('')}</tbody>
</table>`
        : '<div class="empty">No differences.</div>';
    const overview = overviewHtml(rows);

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(state.title || 'Meld Diff')}</title>
<style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
        margin: 0;
        display: flex;
        flex-direction: column;
        height: 100vh;
        background: var(--vscode-editor-background);
        color: var(--vscode-editor-foreground);
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size);
    }
    .toolbar {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 7px 12px;
        border-bottom: 1px solid var(--vscode-panel-border);
        flex: 0 0 auto;
    }
    .title {
        flex: 1;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .stats {
        color: var(--vscode-descriptionForeground);
        font-family: var(--vscode-editor-font-family);
        font-size: 12px;
        white-space: nowrap;
    }
    button {
        border: none;
        border-radius: 3px;
        padding: 4px 10px;
        cursor: pointer;
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        font-family: inherit;
        font-size: 12px;
        white-space: nowrap;
    }
    button:hover { background: var(--vscode-button-hoverBackground); }
    button.secondary {
        background: var(--vscode-button-secondaryBackground);
        color: var(--vscode-button-secondaryForeground);
    }
    button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .error {
        color: var(--vscode-errorForeground);
        padding: 8px 12px;
        white-space: pre-wrap;
    }
    .empty { padding: 24px 16px; color: var(--vscode-descriptionForeground); }
    .main { flex: 1 1 auto; display: flex; min-height: 0; }
    .scroll { flex: 1 1 auto; overflow: auto; min-width: 0; }
    .overview {
        flex: 0 0 14px;
        position: relative;
        background: var(--vscode-editor-background);
        border-left: 1px solid var(--vscode-panel-border);
        cursor: pointer;
    }
    .overview-tick {
        position: absolute;
        left: 3px;
        right: 3px;
        min-height: 2px;
        border-radius: 2px;
        opacity: 0.85;
    }
    .tick-delete { background: var(--vscode-gitDecoration-deletedResourceForeground, #e5534b); }
    .tick-insert { background: var(--vscode-gitDecoration-addedResourceForeground, #3fb950); }
    .tick-change {
        background: linear-gradient(to right,
            var(--vscode-gitDecoration-deletedResourceForeground, #e5534b) 0 50%,
            var(--vscode-gitDecoration-addedResourceForeground, #3fb950) 50% 100%);
    }
    table.diff {
        width: 100%;
        table-layout: fixed;
        border-collapse: collapse;
        font-family: var(--vscode-editor-font-family);
        font-size: var(--vscode-editor-font-size);
        line-height: 1.4;
    }
    thead th {
        position: sticky;
        top: 0;
        z-index: 2;
        background: var(--vscode-editor-background);
        border-bottom: 1px solid var(--vscode-panel-border);
        padding: 3px 6px;
        color: var(--vscode-descriptionForeground);
        font-family: var(--vscode-font-family);
        font-size: 10px;
        font-weight: 600;
        text-align: left;
        white-space: nowrap;
    }
    td { padding: 0 6px; vertical-align: top; }
    td.no, th.no {
        width: 46px;
        min-width: 46px;
        text-align: right;
        padding: 0 6px;
        color: var(--vscode-editorLineNumber-foreground, var(--vscode-descriptionForeground));
        user-select: none;
        white-space: nowrap;
    }
    td.marker, th.marker-head {
        width: 44px;
        min-width: 44px;
        padding: 0;
        position: relative;
        border-left: 1px solid var(--vscode-panel-border);
        border-right: 1px solid var(--vscode-panel-border);
        background: var(--vscode-editor-background);
    }
    td.code {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        tab-size: 4;
        padding: 0 6px;
    }
    .r-delete .left, .r-change .left {
        background: var(--vscode-diffEditor-removedLineBackground,
            var(--vscode-diffEditor-removedTextBackground, rgba(255, 90, 90, 0.16)));
    }
    .r-insert .right, .r-change .right {
        background: var(--vscode-diffEditor-insertedLineBackground,
            var(--vscode-diffEditor-insertedTextBackground, rgba(80, 200, 120, 0.16)));
    }
    .band {
        position: absolute;
        top: 0;
        bottom: 0;
        left: 7px;
        right: 7px;
        pointer-events: none;
    }
    .band-delete {
        background: var(--vscode-gitDecoration-deletedResourceForeground, #e5534b);
        opacity: 0.55;
    }
    .band-insert {
        background: var(--vscode-gitDecoration-addedResourceForeground, #3fb950);
        opacity: 0.55;
    }
    .band-change {
        background: linear-gradient(to right,
            var(--vscode-gitDecoration-deletedResourceForeground, #e5534b) 0 50%,
            var(--vscode-gitDecoration-addedResourceForeground, #3fb950) 50% 100%);
        opacity: 0.55;
    }
    .band-start {
        border-top-left-radius: 9px;
        border-top-right-radius: 9px;
    }
    .band-end {
        border-bottom-left-radius: 9px;
        border-bottom-right-radius: 9px;
    }
    .arrow {
        position: absolute;
        top: 50%;
        transform: translateY(-50%);
        font-size: 10px;
        line-height: 1;
        color: var(--vscode-editor-foreground);
        z-index: 1;
    }
    .arrow-left { left: 10px; }
    .arrow-right { right: 10px; }
    .arrow-only {
        left: 50%;
        right: auto;
        transform: translate(-50%, -50%);
    }
    .marker-button {
        position: absolute;
        inset: 0;
        display: block;
        width: 100%;
        height: 100%;
        margin: 0;
        padding: 0;
        border: none;
        border-radius: 0;
        background: transparent;
        color: inherit;
        overflow: visible;
        cursor: pointer;
    }
    .marker-button:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128, 128, 128, 0.22)); }
    .filler { background: transparent; }
    .inline-del {
        background: var(--vscode-diffEditor-removedTextBackground, rgba(255, 90, 90, 0.45));
        border-radius: 2px;
    }
    .inline-add {
        background: var(--vscode-diffEditor-insertedTextBackground, rgba(80, 200, 120, 0.45));
        border-radius: 2px;
    }
    .no-newline {
        color: var(--vscode-descriptionForeground);
        font-style: italic;
    }
</style>
</head>
<body>
    <div class="toolbar">
        <div class="title">${escapeHtml(state.title || 'Meld Diff')}</div>
        <div class="stats">+${stats.added} −${stats.removed}</div>
        <button type="button" class="secondary" data-action="refresh">Refresh</button>
        <button type="button" data-action="native">Built-in Diff</button>
    </div>
    <div id="error" class="error"${errorHidden}>${escapeHtml(state.error || '')}</div>
    <div class="main">
        <div id="scroll" class="scroll">${content}</div>
        ${overview}
    </div>
    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        document.addEventListener('click', (event) => {
            const action = event.target.closest('[data-action]');
            if (action) {
                vscode.postMessage({ command: action.getAttribute('data-action') });
                return;
            }
            const block = event.target.closest('[data-block]');
            if (block) {
                vscode.postMessage({
                    command: 'revertBlock',
                    block: Number(block.getAttribute('data-block'))
                });
            }
        });
        const overview = document.getElementById('overview');
        const scroll = document.getElementById('scroll');
        if (overview && scroll) {
            overview.addEventListener('click', (event) => {
                const rect = overview.getBoundingClientRect();
                const ratio = rect.height ? (event.clientY - rect.top) / rect.height : 0;
                scroll.scrollTop = ratio * scroll.scrollHeight - scroll.clientHeight / 2;
            });
        }
    </script>
</body>
</html>`;
}

class MeldDiffPanel {
    static current;

    static async show(options) {
        const opts = options || {};
        if (MeldDiffPanel.current) MeldDiffPanel.current.dispose(true);
        const panel = vscode.window.createWebviewPanel(
            'svnc.meldDiff',
            opts.title || 'Meld Diff',
            vscode.ViewColumn.Active,
            { enableScripts: true, retainContextWhenHidden: true }
        );
        const instance = new MeldDiffPanel(panel, opts);
        MeldDiffPanel.current = instance;
        return instance.load();
    }

    constructor(panel, options) {
        this.panel = panel;
        this.options = options;
        this.rows = [];
        this.leftContent = '';
        this.rightContent = '';
        this.stats = { added: 0, removed: 0 };
        this.error = '';
        this.disposed = false;
        this.loading = false;
        this.reverting = false;
        this.messageDisposable = panel.webview.onDidReceiveMessage((message) => this.onMessage(message));
        panel.onDidDispose(() => this.handleDispose());
    }

    handleDispose() {
        this.disposed = true;
        try { if (this.messageDisposable) this.messageDisposable.dispose(); } catch { /* ignore */ }
        this.messageDisposable = undefined;
        if (MeldDiffPanel.current === this) MeldDiffPanel.current = undefined;
    }

    dispose(closePanel) {
        if (this.disposed) return;
        this.disposed = true;
        try { if (this.messageDisposable) this.messageDisposable.dispose(); } catch { /* ignore */ }
        this.messageDisposable = undefined;
        if (MeldDiffPanel.current === this) MeldDiffPanel.current = undefined;
        if (closePanel !== false) {
            try { this.panel.dispose(); } catch { /* ignore */ }
        }
    }

    async load() {
        if (this.disposed || this.loading) return !this.disposed;
        this.loading = true;
        this.error = '';
        try {
            const content = await this.options.getContent();
            if (this.disposed) return true;
            const left = content && content.leftContent !== undefined && content.leftContent !== null
                ? String(content.leftContent) : '';
            const right = content && content.rightContent !== undefined && content.rightContent !== null
                ? String(content.rightContent) : '';

            if (this.tooLarge(left, right)) {
                const native = this.options.onNativeDiff;
                this.dispose(true);
                if (native) await native();
                return true;
            }

            const result = computeRows(left, right);
            this.leftContent = left;
            this.rightContent = right;
            this.rows = annotateBlocks(result.rows);
            this.stats = result.stats;
            this.render();
            return true;
        } catch (error) {
            this.error = error && error.message ? error.message : String(error);
            this.rows = [];
            this.render();
            return true;
        } finally {
            this.loading = false;
        }
    }

    tooLarge(left, right) {
        if (left.indexOf('\u0000') !== -1 || right.indexOf('\u0000') !== -1) return true;
        if (Buffer.byteLength(left, 'utf8') + Buffer.byteLength(right, 'utf8') > MAX_BYTES) return true;
        return splitLines(left).length > MAX_LINES || splitLines(right).length > MAX_LINES;
    }

    render() {
        if (this.disposed) return;
        this.panel.webview.html = buildHtml({
            title: this.options.title,
            leftLabel: this.options.leftLabel,
            rightLabel: this.options.rightLabel,
            rows: this.rows,
            stats: this.stats,
            canRevert: !!this.options.onRevertBlock,
            error: this.error
        });
    }

    /**
     * Restore one change block to its BASE (left) content by rewriting the
     * working-copy file with the left lines for that block and the current
     * right lines everywhere else.
     */
    async revertBlock(blockId) {
        if (this.reverting || this.disposed || !this.options.onRevertBlock) return;
        const target = this.rows.find((row) => row.block && row.block.id === blockId);
        if (!target) return;

        const name = this.options.fileName || 'the working copy';
        const answer = await vscode.window.showWarningMessage(
            `Revert this block to BASE in ${name}?`,
            { modal: true },
            'Revert Block'
        );
        if (answer !== 'Revert Block' || this.disposed) return;

        this.reverting = true;
        try {
            const content = buildRevertContent(this.rows, target.block.id, this.rightContent);
            await this.options.onRevertBlock({
                content,
                expected: this.rightContent,
                block: target.block
            });
            await this.load();
        } catch (error) {
            vscode.window.showErrorMessage(`SVN: ${error && error.message ? error.message : error}`);
        } finally {
            this.reverting = false;
        }
    }

    async onMessage(message) {
        if (!message || this.disposed) return;
        if (message.command === 'refresh') {
            await this.load();
            return;
        }
        if (message.command === 'revertBlock') {
            await this.revertBlock(Number(message.block));
            return;
        }
        if (message.command === 'native') {
            const native = this.options.onNativeDiff;
            this.dispose(true);
            if (!native) return;
            try {
                await native();
            } catch (error) {
                vscode.window.showErrorMessage(`SVN: ${error && error.message ? error.message : error}`);
            }
        }
    }
}

module.exports = { MeldDiffPanel, buildHtml };
