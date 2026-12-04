'use strict';

const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const { formatDate } = require('./util');

const MAX_BYTES = 4 * 1024 * 1024;

async function openBlame(deps, uri) {
    if (!uri || uri.scheme !== 'file') {
        vscode.window.showWarningMessage('Select a local file before running Blame.');
        return;
    }
    const stat = await fs.promises.stat(uri.fsPath);
    if (stat.size > MAX_BYTES) {
        vscode.window.showWarningMessage('File is too large. Blame supports files up to 4 MB.');
        return;
    }
    const content = await fs.promises.readFile(uri.fsPath, 'utf8');
    if (content.includes('\u0000')) {
        vscode.window.showWarningMessage('Blame is not available for binary files.');
        return;
    }
    const client = deps.registry.clientForUri(uri);
    if (!client) {
        vscode.window.showWarningMessage('The file is not inside an SVN working copy.');
        return;
    }

    const annotations = await vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: 'Running SVN Blame...',
            cancellable: true
        },
        (progress, token) => client.blame(uri.fsPath, { token })
    );

    const lines = content.split(/\r?\n/);
    const rows = lines.map((line, index) => {
        const info = annotations.get(index + 1) || { revision: 0, author: '', date: '' };
        return {
            rev: info.revision ? String(info.revision) : '-',
            author: info.author || '',
            date: formatDate(info.date),
            line
        };
    });

    let revWidth = 3;
    let authorWidth = 6;
    for (const row of rows) {
        revWidth = Math.max(revWidth, row.rev.length);
        authorWidth = Math.max(authorWidth, Math.min(20, row.author.length));
    }
    const text = rows.map((row) => (
        `${row.rev.padStart(revWidth)}  ${row.author.slice(0, authorWidth).padEnd(authorWidth)}  ${row.date.padEnd(19)}  | ${row.line}`
    )).join('\n');

    await deps.virtualDocs.showContent(
        text,
        `${path.basename(uri.fsPath)} (blame)`,
        'plaintext',
        vscode.ViewColumn.Beside
    );
}

module.exports = { openBlame };
