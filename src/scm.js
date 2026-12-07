'use strict';

const vscode = require('vscode');
const path = require('path');
const { formatDate } = require('./util');

// After a failed remote check, fall back to local status and skip further
// network refreshes for a while (file-system auto-refresh can be frequent).
const REMOTE_RETRY_DELAY = 60000;

const BADGES = {
    modified: 'M',
    added: 'A',
    deleted: 'D',
    replaced: 'R',
    conflicted: 'C',
    unversioned: '?',
    missing: '!',
    obstructed: '~',
    ignored: 'I',
    external: 'X',
    incomplete: '!',
    remote: 'U'
};

const COLORS = {
    modified: new vscode.ThemeColor('gitDecoration.modifiedResourceForeground'),
    added: new vscode.ThemeColor('gitDecoration.addedResourceForeground'),
    deleted: new vscode.ThemeColor('gitDecoration.deletedResourceForeground'),
    replaced: new vscode.ThemeColor('gitDecoration.modifiedResourceForeground'),
    conflicted: new vscode.ThemeColor('gitDecoration.conflictingResourceForeground'),
    unversioned: new vscode.ThemeColor('gitDecoration.untrackedResourceForeground'),
    missing: new vscode.ThemeColor('gitDecoration.deletedResourceForeground'),
    obstructed: new vscode.ThemeColor('gitDecoration.conflictingResourceForeground'),
    ignored: new vscode.ThemeColor('gitDecoration.ignoredResourceForeground'),
    external: new vscode.ThemeColor('gitDecoration.submoduleResourceForeground'),
    incomplete: new vscode.ThemeColor('gitDecoration.conflictingResourceForeground'),
    remote: new vscode.ThemeColor('gitDecoration.modifiedResourceForeground')
};

// Versioned change kinds have a BASE revision and open a side-by-side diff on
// click, matching the Git extension. Untracked/ignored files have no BASE.
const DIFF_KINDS = new Set([
    'modified',
    'added',
    'deleted',
    'replaced',
    'conflicted',
    'missing'
]);

const ITEM_LABELS = {
    modified: 'Modified',
    added: 'Added',
    deleted: 'Deleted',
    replaced: 'Replaced',
    conflicted: 'Conflicted',
    unversioned: 'Unversioned',
    missing: 'Missing',
    obstructed: 'Obstructed',
    ignored: 'Ignored',
    external: 'External',
    incomplete: 'Incomplete',
    remote: 'Remote changes'
};

function effectiveItem(status) {
    if (!status) return 'normal';
    let local = status.item || 'normal';
    if (local === 'normal' && status.props === 'modified') local = 'modified';
    if (local === 'none') local = 'normal';
    if (local === 'normal'
        && status.remoteItem
        && status.remoteItem !== 'none'
        && status.remoteItem !== 'normal') {
        return 'remote';
    }
    return local;
}

function tooltipFor(status) {
    const item = effectiveItem(status);
    const parts = [ITEM_LABELS[item] || item];
    if (status.author) parts.push(status.author);
    if (status.revisionOfLastChange) parts.push(`r${status.revisionOfLastChange}`);
    if (status.date) parts.push(formatDate(status.date));
    if (status.remoteItem && status.remoteItem !== 'none') parts.push(`Remote: ${status.remoteItem}`);
    return parts.join(' · ');
}

class ScmManager {
    constructor(context, registry, virtualDocs, logger) {
        this.context = context;
        this.registry = registry;
        this.virtualDocs = virtualDocs;
        this.logger = logger;
        this.entries = new Map();
        this.statusByPath = new Map();
        this._onStatusChanged = new vscode.EventEmitter();
        this.onDidChangeStatus = this._onStatusChanged.event;
        this._decoEmitter = new vscode.EventEmitter();
        this._disposables = [];
        this._watcher = undefined;
        this._disposed = false;
    }

    async initialize() {
        this._disposables.push(
            vscode.window.registerFileDecorationProvider({
                provideFileDecoration: (uri) => this.decorate(uri),
                onDidChangeFileDecorations: this._decoEmitter.event
            })
        );
        this._disposables.push(this.registry.onDidChange(() => {
            this.syncClients().catch((error) => this.logger.error('Failed to synchronize working copies', error));
        }));
        this.setupWatchers();
        // Source controls are created synchronously; the first status scan runs
        // in the background so activation is never blocked by a slow server.
        this.syncClients().catch((error) => this.logger.error('Failed to initialize working copies', error));
    }

    setupWatchers() {
        let timer = null;
        const schedule = () => {
            const config = vscode.workspace.getConfiguration('svnc');
            if (!config.get('autoRefresh', true)) return;
            if (timer) clearTimeout(timer);
            const delay = Math.max(100, Number(config.get('refreshDelay', 800)) || 800);
            timer = setTimeout(() => {
                timer = null;
                this.refreshAll({ reason: 'filesystem' });
            }, delay);
        };
        const cancel = () => {
            if (timer) clearTimeout(timer);
            timer = null;
        };

        this._watcher = vscode.workspace.createFileSystemWatcher('**/*');
        const handler = (uri) => {
            if (uri && /[\\/]\.svn[\\/]/.test(uri.fsPath)) return;
            schedule();
        };
        this._watcher.onDidChange(handler);
        this._watcher.onDidCreate(handler);
        this._watcher.onDidDelete(handler);
        this._disposables.push(this._watcher);
        this._disposables.push(vscode.workspace.onDidSaveTextDocument((document) => {
            if (document.uri.scheme === 'file') schedule();
        }));
        this._disposables.push({ dispose: cancel });
    }

    async syncClients() {
        const currentRoots = new Set(this.registry.clients.map((client) => client.rootUri.fsPath));
        for (const [root, entry] of [...this.entries.entries()]) {
            if (!currentRoots.has(root)) {
                entry.sourceControl.dispose();
                this.entries.delete(root);
            }
        }
        for (const client of this.registry.clients) {
            const root = client.rootUri.fsPath;
            if (!this.entries.has(root)) this.createEntry(client);
        }
        this.rebuildDecorationMap();
        await this.refreshAll({ reason: 'sync' });
    }

    createEntry(client) {
        const sourceControl = vscode.scm.createSourceControl('svnc', 'SVN', client.rootUri);
        sourceControl.inputBox.placeholder = 'Commit message';
        sourceControl.quickDiffProvider = {
            provideOriginalResource: (uri) => this.virtualDocs.makeBaseUri(uri)
        };
        const groups = {
            conflicts: sourceControl.createResourceGroup('conflicts', 'Conflicts'),
            changes: sourceControl.createResourceGroup('changes', 'Changes'),
            incoming: sourceControl.createResourceGroup('incoming', 'Incoming Changes'),
            unversioned: sourceControl.createResourceGroup('unversioned', 'Unversioned'),
            ignored: sourceControl.createResourceGroup('ignored', 'Ignored')
        };
        groups.conflicts.hideWhenEmpty = true;
        groups.incoming.hideWhenEmpty = true;
        groups.unversioned.hideWhenEmpty = true;
        groups.ignored.hideWhenEmpty = true;

        const entry = {
            client,
            sourceControl,
            groups,
            status: [],
            refreshing: false,
            pending: false,
            lastError: '',
            remoteError: '',
            remoteRetryAt: 0
        };
        this.entries.set(client.rootUri.fsPath, entry);
        this._disposables.push(sourceControl);
    }

    entryForSourceControl(sourceControl) {
        for (const entry of this.entries.values()) {
            if (entry.sourceControl === sourceControl) return entry;
        }
        return undefined;
    }

    entryForClient(client) {
        return client.rootUri ? this.entries.get(client.rootUri.fsPath) : undefined;
    }

    statusOf(client) {
        const entry = this.entryForClient(client);
        return entry ? entry.status : [];
    }

    sourceControlFor(client) {
        const entry = this.entryForClient(client);
        return entry ? entry.sourceControl : undefined;
    }

    async refresh(client, options) {
        if (this._disposed) return;
        const entry = this.entryForClient(client);
        if (!entry) return;
        if (entry.refreshing) {
            entry.pending = true;
            return;
        }
        entry.refreshing = true;
        try {
            const status = await this.fetchStatus(client, entry, options || {});
            if (this._disposed) return;
            entry.status = status;
            entry.lastError = '';
            this.applyStatus(entry, status);
        } catch (error) {
            if (error && error.code === 'ECANCELED') return;
            const message = String(error && error.message ? error.message : error);
            if (message !== entry.lastError) {
                entry.lastError = message;
                this.logger.error(`Failed to refresh status for ${client.cwd}`, error);
            }
        } finally {
            entry.refreshing = false;
            if (entry.pending && !this._disposed) {
                entry.pending = false;
                setTimeout(() => this.refresh(client), 0);
            }
        }
    }

    /**
     * Prefer `svn status -u`, which adds remote-only changes (modified, added
     * and deleted upstream). If the network/auth/certificate check fails, fall
     * back to local status so local modifications are still visible.
     */
    async fetchStatus(client, entry, options) {
        const config = vscode.workspace.getConfiguration('svnc');
        const wantsRemote = options.remote === undefined
            ? config.get('remoteStatus', true) !== false
            : options.remote === true;
        if (!wantsRemote) return client.getStatus({ remote: false });

        // Auto-refresh fires often; after a failure use local status until the
        // cooldown expires instead of hitting the server on every save.
        const coolingDown = options.reason === 'filesystem'
            && entry.remoteRetryAt
            && Date.now() < entry.remoteRetryAt;
        if (coolingDown) return client.getStatus({ remote: false });

        try {
            const status = await client.getStatus({ remote: true });
            entry.remoteRetryAt = 0;
            entry.remoteError = '';
            return status;
        } catch (error) {
            if (error && error.code === 'ECANCELED') throw error;
            entry.remoteRetryAt = Date.now() + REMOTE_RETRY_DELAY;
            const message = String(error && error.message ? error.message : error);
            if (message !== entry.remoteError) {
                entry.remoteError = message;
                this.logger.warn(
                    `Remote status unavailable for ${client.cwd}; showing local changes only `
                    + `(retry in ${REMOTE_RETRY_DELAY / 1000}s): ${message}`
                );
            }
            return client.getStatus({ remote: false });
        }
    }

    applyStatus(entry, status) {
        const config = vscode.workspace.getConfiguration('svnc');
        const showUnversioned = config.get('showUnversioned', true);
        const showIgnored = config.get('showIgnored', false);
        const root = path.resolve(entry.client.cwd);

        const resources = { conflicts: [], incoming: [], changes: [], unversioned: [], ignored: [] };
        for (const item of status) {
            const kind = effectiveItem(item);
            if (kind === 'normal') continue;
            if (kind === 'ignored' && !showIgnored) continue;
            if (kind === 'unversioned' && !showUnversioned) continue;
            // The working-copy root is reported as remotely modified whenever
            // anything below it changed; it is not a useful incoming entry.
            if (kind === 'remote' && path.resolve(item.path) === root) continue;

            const resource = this.createResourceState(item, kind);
            if (kind === 'conflicted') resources.conflicts.push(resource);
            else if (kind === 'remote') resources.incoming.push(resource);
            else if (kind === 'unversioned') resources.unversioned.push(resource);
            else if (kind === 'ignored') resources.ignored.push(resource);
            else resources.changes.push(resource);
        }

        for (const key of Object.keys(resources)) {
            resources[key].sort((a, b) => a.resourceUri.fsPath.localeCompare(b.resourceUri.fsPath));
            entry.groups[key].resourceStates = resources[key];
        }

        this.rebuildDecorationMap();
        this._decoEmitter.fire(undefined);
        this._onStatusChanged.fire();
    }

    createResourceState(status, kind) {
        const resourceUri = vscode.Uri.file(status.path);
        const decorations = {
            tooltip: tooltipFor(status),
            strikeThrough: kind === 'deleted' || kind === 'missing',
            faded: kind === 'ignored',
            color: COLORS[kind]
        };
        // Clicking a changed file opens its before/after diff (like Git).
        // Incoming changes show the server-side diff; untracked and ignored
        // files have no BASE revision and open normally.
        let command;
        if (kind === 'remote') {
            command = {
                command: 'svnc.showRemoteChange',
                title: 'Show Remote Change',
                arguments: [resourceUri]
            };
        } else if (DIFF_KINDS.has(kind)) {
            command = {
                command: 'svnc.diff',
                title: 'Compare Changes',
                arguments: [resourceUri]
            };
        } else {
            command = {
                command: 'vscode.open',
                title: 'Open',
                arguments: [resourceUri]
            };
        }

        // `SourceControlResourceState` is an interface, not a constructor.
        return {
            resourceUri,
            contextValue: kind,
            command,
            decorations
        };
    }

    rebuildDecorationMap() {
        const map = new Map();
        for (const entry of this.entries.values()) {
            for (const status of entry.status) {
                map.set(path.resolve(status.path), status);
            }
        }
        this.statusByPath = map;
    }

    decorate(uri) {
        if (!uri || uri.scheme !== 'file') return undefined;
        const status = this.statusByPath.get(path.resolve(uri.fsPath));
        if (!status) return undefined;
        const kind = effectiveItem(status);
        const badge = BADGES[kind];
        if (!badge) return undefined;
        return new vscode.FileDecoration(badge, tooltipFor(status), COLORS[kind]);
    }

    async refreshAll(options) {
        const clients = this.registry.clients;
        await Promise.all(clients.map((client) => this.refresh(client, options)));
        this._onStatusChanged.fire();
    }

    sourceControls() {
        return [...this.entries.values()].map((entry) => entry.sourceControl);
    }

    async pickEntry(placeHolder) {
        const entries = [...this.entries.values()];
        if (entries.length === 0) return undefined;
        if (entries.length === 1) return entries[0];
        const picked = await vscode.window.showQuickPick(
            entries.map((entry) => ({
                label: entry.client.rootUri.fsPath,
                description: entry.client.tlsMode(),
                entry
            })),
            { placeHolder: placeHolder || 'Select an SVN working copy' }
        );
        return picked ? picked.entry : undefined;
    }

    dispose() {
        this._disposed = true;
        for (const entry of this.entries.values()) entry.sourceControl.dispose();
        this.entries.clear();
        this._decoEmitter.dispose();
        this._onStatusChanged.dispose();
        for (const disposable of this._disposables) {
            try { disposable.dispose(); } catch { /* ignore */ }
        }
        this._disposables = [];
    }
}

module.exports = {
    ScmManager,
    effectiveItem,
    BADGES,
    ITEM_LABELS,
    tooltipFor
};
