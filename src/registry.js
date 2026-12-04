'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { SvnClient } = require('./svnClient');

async function hasDotSvn(dir) {
    try {
        await fs.promises.access(path.join(dir, '.svn'));
        return true;
    } catch {
        return false;
    }
}

class ClientRegistry {
    constructor(context, logger) {
        this.context = context;
        this.logger = logger;
        this.clients = [];
        this._onDidChange = new vscode.EventEmitter();
        this.onDidChange = this._onDidChange.event;
        this._transient = undefined;
    }

    async detectSvn(dir) {
        if (await hasDotSvn(dir)) return true;
        // The workspace folder may be a subdirectory of a working copy; probe
        // with a local (no network) `svn info`.
        const probe = this.createTransient(dir);
        try {
            await probe.getInfo(true);
            return true;
        } catch {
            return false;
        } finally {
            probe.dispose();
        }
    }

    async initialize() {
        const folders = vscode.workspace.workspaceFolders || [];
        for (const folder of folders) {
            if (await this.detectSvn(folder.uri.fsPath)) {
                this.clients.push(this.makeClient(folder.uri));
            }
        }
        this.logger.info(`Found ${this.clients.length} SVN working copies`);
    }

    async rescan() {
        const folders = vscode.workspace.workspaceFolders || [];
        const next = [];
        for (const folder of folders) {
            const existing = this.clients.find((client) => client.rootUri && client.rootUri.fsPath === folder.uri.fsPath);
            if (existing) {
                next.push(existing);
            } else if (await this.detectSvn(folder.uri.fsPath)) {
                next.push(this.makeClient(folder.uri));
            }
        }
        for (const client of this.clients) {
            if (!next.includes(client)) client.dispose();
        }
        this.clients = next;
        this._onDidChange.fire();
        this.logger.info(`Rescan complete; ${this.clients.length} working copies`);
    }

    makeClient(uri) {
        return new SvnClient(this.context, this.logger, { rootUri: uri });
    }

    createTransient(cwd) {
        return new SvnClient(this.context, this.logger, { cwd: cwd || process.cwd() });
    }

    get transient() {
        if (!this._transient) {
            const folder = (vscode.workspace.workspaceFolders || [])[0];
            this._transient = this.createTransient(folder ? folder.uri.fsPath : process.cwd());
        }
        return this._transient;
    }

    defaultClient() {
        return this.clients[0] || this.transient;
    }

    clientForPath(fsPath) {
        if (!fsPath) return undefined;
        const target = path.resolve(fsPath);
        let best;
        for (const client of this.clients) {
            const root = path.resolve(client.cwd);
            if (target === root || target.startsWith(root + path.sep)) {
                if (!best || root.length > path.resolve(best.cwd).length) best = client;
            }
        }
        return best;
    }

    clientForUri(uri) {
        return uri ? this.clientForPath(uri.fsPath) : undefined;
    }

    clientForUrl() {
        return this.defaultClient();
    }

    async pickClient(placeHolder) {
        if (this.clients.length === 0) return undefined;
        if (this.clients.length === 1) return this.clients[0];
        const picked = await vscode.window.showQuickPick(
            this.clients.map((client) => ({
                label: client.rootUri ? client.rootUri.fsPath : client.cwd,
                description: client.tlsMode(),
                client
            })),
            { placeHolder: placeHolder || 'Select an SVN working copy' }
        );
        return picked ? picked.client : undefined;
    }

    dispose() {
        for (const client of this.clients) client.dispose();
        if (this._transient) this._transient.dispose();
        this.clients = [];
        this._onDidChange.dispose();
    }
}

module.exports = { ClientRegistry, hasDotSvn };
