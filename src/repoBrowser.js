'use strict';

const vscode = require('vscode');
const { normalizeUrl } = require('./util');

const URLS_KEY = 'svnc.repoBrowser.urls';

class RepoBrowserProvider {
    constructor(context, registry, virtualDocs, logger) {
        this.context = context;
        this.registry = registry;
        this.virtualDocs = virtualDocs;
        this.logger = logger;
        this.roots = [];
        this.extraUrls = this.loadUrls();
        this._onDidChangeTreeData = new vscode.EventEmitter();
        this.onDidChangeTreeData = this._onDidChangeTreeData.event;
        this.view = vscode.window.createTreeView('svnc.repoBrowser', {
            treeDataProvider: this,
            showCollapseAll: false
        });
        this.disposables = [
            this.view,
            this._onDidChangeTreeData,
            registry.onDidChange(() => {
                this.refresh().catch((error) => this.logger.error('Failed to refresh repository list', error));
            })
        ];
    }

    loadUrls() {
        const value = this.context.globalState.get(URLS_KEY, []);
        if (!Array.isArray(value)) return [];
        const urls = value
            .filter((item) => typeof item === 'string' && item.trim())
            .map((item) => normalizeUrl(item))
            .filter(Boolean);
        return [...new Set(urls)];
    }

    async saveUrls() {
        await this.context.globalState.update(URLS_KEY, this.extraUrls);
    }

    getSavedUrls() {
        return [...this.extraUrls];
    }

    hasUrl(url) {
        return this.extraUrls.includes(normalizeUrl(url));
    }

    async refresh() {
        await this.buildRoots();
        this._onDidChangeTreeData.fire();
    }

    async buildRoots() {
        const roots = [];
        const seen = new Set();
        for (const client of this.registry.clients) {
            let url = '';
            try {
                const info = await client.getInfo();
                url = normalizeUrl(info.url);
            } catch {
                url = '';
            }
            if (url) seen.add(url);
            roots.push({
                kind: 'root',
                name: url || (client.rootUri ? client.rootUri.fsPath : client.cwd),
                url,
                client,
                saved: false,
                contextValue: 'svnc.repoRoot',
                description: 'Working copy'
            });
        }
        for (const url of this.extraUrls) {
            if (seen.has(url)) continue;
            roots.push({
                kind: 'root',
                name: url,
                url,
                client: this.registry.defaultClient(),
                saved: true,
                contextValue: 'svnc.repoExtra',
                description: 'Saved URL'
            });
        }
        roots.push({ kind: 'input', name: 'Add Repository URL...', contextValue: 'svnc.repoInput' });
        this.roots = roots;
    }

    async addUrl(url) {
        const value = normalizeUrl(url);
        if (!value) return undefined;
        if (!/^(https?|svn|svn\+ssh|file):\/\//i.test(value)) {
            vscode.window.showErrorMessage('Enter a complete repository URL (https://, svn://, etc.).');
            return undefined;
        }
        if (!this.extraUrls.includes(value)) {
            this.extraUrls.push(value);
            await this.saveUrls();
            await this.refresh();
        }
        return value;
    }

    async addUrlInteractive() {
        const value = await vscode.window.showInputBox({
            prompt: 'Repository URL',
            placeHolder: 'https://server/svn/repository',
            ignoreFocusOut: true
        });
        if (value === undefined) return undefined;
        return this.addUrl(value);
    }

    async removeUrl(url) {
        const value = normalizeUrl(url);
        const before = this.extraUrls.length;
        this.extraUrls = this.extraUrls.filter((item) => item !== value);
        if (this.extraUrls.length === before) return false;
        await this.saveUrls();
        await this.refresh();
        return true;
    }

    getTreeItem(node) {
        if (node.kind === 'input') {
            const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.None);
            item.iconPath = new vscode.ThemeIcon('add');
            item.command = { command: 'svnc.repoBrowser.addUrl', title: 'Add Repository URL' };
            item.contextValue = 'svnc.repoInput';
            return item;
        }
        const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.None);
        item.iconPath = new vscode.ThemeIcon(node.saved ? 'cloud' : 'repo');
        item.description = node.description || '';
        item.tooltip = node.url || node.name;
        item.contextValue = node.contextValue;
        if (node.url) {
            item.command = {
                command: 'svnc.repoBrowser',
                title: 'Open Repository Browser',
                arguments: [node]
            };
        }
        return item;
    }

    async getChildren(element) {
        if (!element) return this.roots;
        return [];
    }

    dispose() {
        for (const disposable of this.disposables) {
            try { disposable.dispose(); } catch { /* ignore */ }
        }
        this.disposables = [];
    }
}

module.exports = { RepoBrowserProvider, URLS_KEY };
