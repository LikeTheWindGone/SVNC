'use strict';

const vscode = require('vscode');
const { effectiveItem } = require('./scm');

class StatusBar {
    constructor(context, registry, scmManager, logger) {
        this.context = context;
        this.registry = registry;
        this.scmManager = scmManager;
        this.logger = logger;
        this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
        this.item.command = 'svnc.statusBarMenu';
        this.item.show();
        this.disposables = [
            this.item,
            scmManager.onDidChangeStatus(() => this.refresh())
        ];
    }

    async refresh() {
        const clients = this.registry.clients;
        if (clients.length === 0) {
            this.item.hide();
            return;
        }
        this.item.show();

        let changes = 0;
        let incoming = 0;
        for (const client of clients) {
            for (const status of this.scmManager.statusOf(client)) {
                const kind = effectiveItem(status);
                if (kind === 'remote') incoming += 1;
                else if (kind !== 'normal' && kind !== 'ignored' && kind !== 'none') changes += 1;
            }
        }

        let revision = '?';
        let firstUrl = '';
        let firstRelative = '';
        try {
            const info = await clients[0].getInfo();
            revision = info.revision || '?';
            firstUrl = info.url || '';
            firstRelative = info.relativeUrl || '';
        } catch {
            // Keep the placeholder revision.
        }

        this.item.text = `$(source-control) r${revision}${changes ? ` *${changes}` : ''}${incoming ? ` ↓${incoming}` : ''}`;
        const lines = [
            firstUrl || clients[0].cwd,
            firstRelative ? `Relative path: ${firstRelative}` : '',
            `TLS mode: ${clients[0].tlsMode()}`,
            clients.length > 1 ? `${clients.length} working copies` : '',
            changes ? `Changes: ${changes}` : '',
            incoming ? `Incoming: ${incoming}` : '',
            !changes && !incoming ? 'Working copy clean' : ''
        ].filter(Boolean);
        this.item.tooltip = lines.join('\n');
    }

    dispose() {
        for (const disposable of this.disposables) {
            try { disposable.dispose(); } catch { /* ignore */ }
        }
        this.disposables = [];
    }
}

module.exports = { StatusBar };
