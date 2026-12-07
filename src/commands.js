'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { LogPanel } = require('./logView');
const { CommitPanel } = require('./commitView');
const { RepoBrowserPanel } = require('./repoBrowserView');
const { MeldDiffPanel } = require('./meldDiff');
const { openBlame } = require('./blame');
const cert = require('./cert');
const parsers = require('./parsers');
const { isSameOrInside } = require('./commitPlan');
const { basename, isUrl, joinUrl } = require('./util');

function meldStyleEnabled() {
    return vscode.workspace.getConfiguration('svnc').get('diff.useMeldStyle', false) === true;
}

function firstArg(arg) {
    if (Array.isArray(arg)) return arg.length ? arg[0] : undefined;
    return arg;
}

function normalizeArg(arg) {
    const value = firstArg(arg);
    if (!value) return undefined;
    if (value instanceof vscode.Uri) return { uri: value };
    if (value.resourceUri instanceof vscode.Uri) return { uri: value.resourceUri, resourceState: value };
    if (value.rootUri instanceof vscode.Uri) return { sourceControl: value };
    if (value.url && value.kind) return { treeNode: value };
    return undefined;
}

async function workingDirectory(target) {
    try {
        const stat = await fs.promises.stat(target);
        return stat.isDirectory() ? target : path.dirname(target);
    } catch {
        return path.dirname(target);
    }
}

async function resolveContext(deps, arg, options) {
    const opts = options || {};
    const norm = normalizeArg(arg);
    if (norm && norm.treeNode) {
        return {
            client: norm.treeNode.client || deps.registry.defaultClient(),
            path: norm.treeNode.url,
            treeNode: norm.treeNode
        };
    }
    if (norm && norm.uri) {
        let client = deps.registry.clientForUri(norm.uri);
        if (!client) {
            const dir = await workingDirectory(norm.uri.fsPath);
            if (!(await deps.registry.detectSvn(dir))) {
                if (opts.warn !== false) {
                    vscode.window.showWarningMessage('This path is not inside an SVN working copy (no .svn folder).');
                }
                return undefined;
            }
            client = deps.registry.createTransient(dir);
        }
        return { client, uri: norm.uri, path: norm.uri.fsPath };
    }
    if (norm && norm.sourceControl) {
        const entry = deps.scmManager.entryForSourceControl(norm.sourceControl);
        if (entry) {
            return { client: entry.client, path: entry.client.cwd, sourceControl: norm.sourceControl };
        }
    }
    const client = await deps.registry.pickClient();
    if (!client) {
        if (opts.warn !== false) {
            vscode.window.showWarningMessage('No SVN working copy in the current workspace. Run "SVN: Checkout..." first.');
        }
        return undefined;
    }
    return { client, path: client.cwd, uri: client.rootUri };
}

function showSvnError(deps, error) {
    if (!error || error.code === 'ECANCELED') return;
    const message = error.message || String(error);
    deps.logger.error('SVN command failed', error);
    vscode.window.showErrorMessage(`SVN: ${message}`, 'Show Output').then((choice) => {
        if (choice === 'Show Output') deps.logger.show();
    });
}

function guard(deps, fn) {
    return async (...args) => {
        try {
            return await fn(...args);
        } catch (error) {
            showSvnError(deps, error);
        }
    };
}

function runSvn(deps, client, args, options, title) {
    return vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: title || 'Running SVN operation...',
            cancellable: true
        },
        (progress, token) => client.run(args, { ...options, token })
    );
}

async function confirmDangerous(message, label) {
    if (!vscode.workspace.getConfiguration('svnc').get('confirmDangerous', true)) return true;
    const choice = await vscode.window.showWarningMessage(message, { modal: true }, label || 'Continue');
    return choice === (label || 'Continue');
}

async function refreshAll(deps) {
    await deps.scmManager.refreshAll({ reason: 'command' });
    await deps.statusBar.refresh();
    deps.repoBrowser.refresh().catch((error) => deps.logger.warn(`Failed to refresh repository browser: ${error.message}`));
}

async function updateCommand(deps, arg, askRevision) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx) return;
    let revision = '';
    if (askRevision) {
        const value = await vscode.window.showInputBox({
            prompt: 'Update to which revision?',
            value: 'HEAD',
            placeHolder: 'HEAD / 1234 / {2026-11-19}',
            ignoreFocusOut: true
        });
        if (value === undefined) return;
        revision = value.trim() || 'HEAD';
    }
    const args = ['update'];
    if (revision) args.push('-r', revision);
    args.push(ctx.path || ctx.client.cwd);
    await runSvn(deps, ctx.client, args, { cwd: ctx.client.cwd }, 'Updating...');
    await refreshAll(deps);
    vscode.window.setStatusBarMessage(`SVN update completed${revision ? ` (${revision})` : ''}`, 4000);
}

function collectResourcePaths(arg) {
    const values = Array.isArray(arg) ? arg : (arg ? [arg] : []);
    const paths = [];
    const add = (candidate) => {
        if (candidate instanceof vscode.Uri) paths.push(candidate.fsPath);
        else if (candidate && candidate.resourceUri instanceof vscode.Uri) paths.push(candidate.resourceUri.fsPath);
    };
    for (const value of values) {
        if (value && Array.isArray(value.resourceStates)) {
            for (const state of value.resourceStates) add(state);
        } else {
            add(value);
        }
    }
    const seen = new Set();
    const result = [];
    for (const value of paths) {
        if (!value) continue;
        const resolved = path.resolve(value);
        if (seen.has(resolved)) continue;
        seen.add(resolved);
        result.push(resolved);
    }
    return result;
}

async function commitCommand(deps, arg) {
    const selectedPaths = collectResourcePaths(arg);
    let client;
    let paths = selectedPaths;

    if (selectedPaths.length) {
        const clients = [];
        for (const selected of selectedPaths) {
            const found = deps.registry.clientForPath(selected);
            if (found && !clients.includes(found)) clients.push(found);
        }
        client = clients[0];
        if (!client) {
            const dir = await workingDirectory(selectedPaths[0]);
            if (!(await deps.registry.detectSvn(dir))) {
                vscode.window.showWarningMessage('This path is not inside an SVN working copy (no .svn folder).');
                return;
            }
            client = deps.registry.createTransient(dir);
        }
        const inside = selectedPaths.filter((selected) => isSameOrInside(client.cwd, selected));
        if (inside.length !== selectedPaths.length) {
            vscode.window.showWarningMessage(
                `${selectedPaths.length - inside.length} selected path(s) are outside the current SVN working copy and were ignored.`
            );
        }
        paths = inside;
        if (paths.length === 0) {
            vscode.window.showWarningMessage('The selected paths are not inside an SVN working copy.');
            return;
        }
    } else {
        const ctx = await resolveContext(deps, arg);
        if (!ctx) return;
        client = ctx.client;
        paths = [];
    }

    const sourceControl = deps.scmManager.sourceControlFor(client);
    const message = sourceControl ? sourceControl.inputBox.value : '';
    await CommitPanel.show(deps, client, { paths, message, sourceControl });
}

async function addCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx) return;
    await runSvn(deps, ctx.client, ['add', '--parents', ctx.path], { cwd: ctx.client.cwd }, 'Adding...');
    await refreshAll(deps);
}

async function removeCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx) return;
    const ok = await confirmDangerous(`Delete ${ctx.path} from version control?`, 'Delete');
    if (!ok) return;
    await runSvn(deps, ctx.client, ['delete', ctx.path], { cwd: ctx.client.cwd }, 'Deleting...');
    await refreshAll(deps);
}

async function revertCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx) return;
    const target = ctx.uri ? ctx.uri.fsPath : ctx.client.cwd;
    const ok = await confirmDangerous(`Revert local changes in ${target}? This cannot be undone.`, 'Revert');
    if (!ok) return;
    let isDirectory = false;
    try { isDirectory = (await fs.promises.stat(target)).isDirectory(); } catch { isDirectory = false; }
    const args = ['revert'];
    if (isDirectory) args.push('-R');
    args.push(target);
    await runSvn(deps, ctx.client, args, { cwd: ctx.client.cwd }, 'Reverting...');
    await refreshAll(deps);
}

async function resolveCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx) return;
    const picked = await vscode.window.showQuickPick([
        { label: 'Mark as resolved (working)', mode: 'working' },
        { label: 'Keep my version (mine-full)', mode: 'mine-full' },
        { label: 'Use their version (theirs-full)', mode: 'theirs-full' },
        { label: 'Use BASE (base)', mode: 'base' }
    ], { placeHolder: 'Choose a conflict resolution' });
    if (!picked) return;
    await runSvn(
        deps,
        ctx.client,
        ['resolve', '--accept', picked.mode, ctx.path],
        { cwd: ctx.client.cwd },
        'Resolving conflict...'
    );
    await refreshAll(deps);
}

async function cleanupCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx) return;
    await runSvn(deps, ctx.client, ['cleanup', ctx.client.cwd], { cwd: ctx.client.cwd, allowRecovery: false }, 'Cleaning up working copy...');
    vscode.window.showInformationMessage('Cleanup completed.');
    await refreshAll(deps);
}

async function switchCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx) return;
    let current = '';
    try { current = (await ctx.client.getInfo()).url; } catch { /* ignore */ }
    const url = await vscode.window.showInputBox({
        prompt: 'Switch to which repository URL?',
        value: current,
        ignoreFocusOut: true
    });
    if (!url) return;
    const ok = await confirmDangerous(`Switch working copy ${ctx.path} to:\n${url}`, 'Switch');
    if (!ok) return;
    await runSvn(deps, ctx.client, ['switch', url, ctx.path], { cwd: ctx.client.cwd, url }, 'Switching...');
    await refreshAll(deps);
}

async function mergeCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx) return;
    const source = await vscode.window.showInputBox({
        prompt: 'Merge source URL (for example, the full URL for ^/trunk)',
        placeHolder: 'https://server/svn/repo/trunk',
        ignoreFocusOut: true
    });
    if (!source) return;
    const start = await vscode.window.showInputBox({
        prompt: 'Start revision (-r from)',
        placeHolder: '100',
        ignoreFocusOut: true
    });
    if (!start) return;
    const end = await vscode.window.showInputBox({
        prompt: 'End revision (-r to)',
        placeHolder: '200',
        ignoreFocusOut: true
    });
    if (!end) return;
    const ok = await confirmDangerous(`Run merge:\nsvn merge -r ${start}:${end} ${source}\nTarget: ${ctx.path}`, 'Merge');
    if (!ok) return;
    const output = await runSvn(
        deps,
        ctx.client,
        ['merge', '-r', `${start}:${end}`, source, ctx.path],
        { cwd: ctx.client.cwd, url: source, timeout: 300000 },
        'Merging...'
    );
    await refreshAll(deps);
    if (/conflict/i.test(output)) {
        vscode.window.showWarningMessage('The merge produced conflicts. Resolve them in the Source Control view.');
    } else {
        vscode.window.showInformationMessage('Merge completed.');
    }
}

async function copyCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg, { warn: false });
    const client = ctx ? ctx.client : deps.registry.defaultClient();
    let current = '';
    try { current = (await client.getInfo()).url; } catch { /* ignore */ }
    const source = await vscode.window.showInputBox({
        prompt: 'Source URL (working copy URL or repository path)',
        value: current,
        placeHolder: 'https://server/svn/repo/trunk',
        ignoreFocusOut: true
    });
    if (!source) return;
    const destination = await vscode.window.showInputBox({
        prompt: 'Target URL (branch or tag)',
        placeHolder: 'https://server/svn/repo/branches/feature-x',
        ignoreFocusOut: true
    });
    if (!destination) return;
    const message = await vscode.window.showInputBox({
        prompt: 'Commit message',
        value: `Create ${basename(destination)} from ${source}`,
        ignoreFocusOut: true
    });
    if (message === undefined) return;
    await runSvn(
        deps,
        client,
        ['copy', '--encoding', 'UTF-8', '-m', message || `Create ${basename(destination)}`, source, destination],
        { cwd: client.cwd, url: source, timeout: 180000 },
        'Creating branch/tag...'
    );
    vscode.window.showInformationMessage('Branch/tag created.');
    await refreshAll(deps);
}

async function relocateCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx) return;
    let info;
    try { info = await ctx.client.getInfo(); } catch { info = undefined; }
    const from = await vscode.window.showInputBox({
        prompt: 'Old repository root URL',
        value: info ? info.repositoryRoot : '',
        ignoreFocusOut: true
    });
    if (!from) return;
    const to = await vscode.window.showInputBox({
        prompt: 'New repository root URL',
        placeHolder: 'https://new-server/svn/repo',
        ignoreFocusOut: true
    });
    if (!to) return;
    const ok = await confirmDangerous(`Relocate the working copy from\n${from}\nto\n${to}?`, 'Relocate');
    if (!ok) return;
    await runSvn(deps, ctx.client, ['relocate', from, to], { cwd: ctx.client.cwd, url: to }, 'Relocating...');
    await refreshAll(deps);
}

async function exportTo(deps, presetUrl) {
    const client = deps.registry.defaultClient();
    let url = presetUrl;
    if (!url) {
        let current = '';
        try { current = (await client.getInfo()).url; } catch { /* ignore */ }
        url = await vscode.window.showInputBox({
            prompt: 'Repository URL to export',
            value: current,
            ignoreFocusOut: true
        });
    }
    if (!url) return;
    const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Choose a parent folder for the export'
    });
    if (!picked || !picked.length) return;
    const parent = picked[0].fsPath;
    const name = basename(url) || 'svn-export';
    const target = path.join(parent, name);
    const args = ['export'];
    if (fs.existsSync(target)) {
        const ok = await confirmDangerous(`Target already exists: ${target}\nContinue exporting and overwrite existing files?`, 'Continue Export');
        if (!ok) return;
        args.push('--force');
    }
    args.push(url, target);
    await runSvn(
        deps,
        client,
        args,
        { cwd: parent, url, timeout: 300000 },
        'Exporting...'
    );
    vscode.window.showInformationMessage(`Export completed: ${target}`);
}

async function exportCommand(deps, arg) {
    const norm = normalizeArg(arg);
    if (norm && norm.treeNode && norm.treeNode.url) {
        await exportTo(deps, norm.treeNode.url);
        return;
    }
    await exportTo(deps);
}

async function propertiesCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx) return;
    const target = ctx.uri ? ctx.uri.fsPath : ctx.client.cwd;
    const properties = await ctx.client.properties(target);
    if (!properties.length) {
        vscode.window.showInformationMessage(`${target} has no SVN properties.`);
        return;
    }
    const lines = properties.map((property) => {
        const value = String(property.value || '').replace(/\r?\n/g, '\n    ');
        return `${property.target}:\n  ${property.name} = ${value}`;
    });
    await deps.virtualDocs.showContent(
        lines.join('\n\n'),
        `SVN Properties — ${basename(target)}`,
        'properties'
    );
}

async function ignoreCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx || !ctx.uri) {
        vscode.window.showWarningMessage('Select a file or folder.');
        return;
    }
    const target = ctx.uri.fsPath;
    const parent = path.dirname(target);
    const name = path.basename(target);
    let current = '';
    try {
        current = await ctx.client.run(['propget', 'svn:ignore', parent], {
            cwd: ctx.client.cwd,
            silent: true,
            allowRecovery: false
        });
    } catch (error) {
        const text = `${error.stderr || ''} ${error.message || ''}`;
        if (!/E200009|property.*not found|does not exist|not found/i.test(text)) throw error;
        current = '';
    }
    const existing = current.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (existing.includes(name)) {
        vscode.window.showInformationMessage(`${name} is already in the ignore list.`);
        return;
    }
    const content = [...existing, name].join('\n') + '\n';
    const storage = deps.context.globalStorageUri.fsPath;
    await fs.promises.mkdir(storage, { recursive: true });
    const temp = path.join(storage, `svn-ignore-${Date.now()}.txt`);
    await fs.promises.writeFile(temp, content, 'utf8');
    try {
        await runSvn(
            deps,
            ctx.client,
            ['propset', 'svn:ignore', '-F', temp, parent],
            { cwd: ctx.client.cwd },
            'Updating ignore list...'
        );
    } finally {
        fs.promises.unlink(temp).catch(() => {});
    }
    await refreshAll(deps);
    vscode.window.showInformationMessage(`Added ${name} to svn:ignore for ${parent}.`);
}

async function lockCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx || !ctx.uri) {
        vscode.window.showWarningMessage('Select a file or folder.');
        return;
    }
    const message = await vscode.window.showInputBox({
        prompt: 'Lock comment (optional)',
        ignoreFocusOut: true
    });
    if (message === undefined) return;
    const args = ['lock'];
    if (message.trim()) args.push('-m', message);
    args.push(ctx.uri.fsPath);
    await runSvn(deps, ctx.client, args, { cwd: ctx.client.cwd }, 'Locking...');
    await refreshAll(deps);
}

async function unlockCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx || !ctx.uri) {
        vscode.window.showWarningMessage('Select a file or folder.');
        return;
    }
    await runSvn(deps, ctx.client, ['unlock', ctx.uri.fsPath], { cwd: ctx.client.cwd }, 'Unlocking...');
    await refreshAll(deps);
}

async function diffCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx || !ctx.uri) {
        vscode.window.showWarningMessage('Select a file or folder.');
        return;
    }
    const target = ctx.uri.fsPath;
    let stat;
    try { stat = await fs.promises.stat(target); } catch { stat = undefined; }
    // Deleted/missing files have no directory entry but still diff against
    // BASE; only actual folders fall back to a textual `svn diff`.
    if (!stat || !stat.isDirectory()) {
        await deps.virtualDocs.openDiff(target);
        return;
    }
    const output = await runSvn(
        deps,
        ctx.client,
        ['diff', target],
        { cwd: ctx.client.cwd, timeout: 180000 },
        'Generating diff...'
    );
    await deps.virtualDocs.showContent(
        output || '(No differences)',
        `SVN Diff — ${basename(target)}`,
        'diff'
    );
}

/**
 * Show what changed on the server for an incoming change by diffing the item's
 * base revision against HEAD. Remote additions are not present locally, so
 * their HEAD content (or directory listing) is shown instead.
 */
async function showRemoteChangeCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx || !ctx.uri) {
        vscode.window.showWarningMessage('Select an incoming change.');
        return;
    }
    const target = ctx.uri.fsPath;
    let stat;
    try { stat = await fs.promises.stat(target); } catch { stat = undefined; }

    if (stat) {
        let info;
        try {
            const xml = await ctx.client.run(['info', '--xml', target], {
                cwd: ctx.client.cwd,
                timeout: 60000
            });
            info = parsers.parseInfoXml(xml);
        } catch {
            info = undefined;
        }
        if (info && info.url && info.revision) {
            const showNative = async () => {
                const output = await runSvn(
                    deps,
                    ctx.client,
                    ['diff', '-r', `${info.revision}:HEAD`, info.url],
                    { cwd: ctx.client.cwd, url: info.url, timeout: 180000 },
                    'Loading incoming changes...'
                );
                if (!output.trim()) return false;
                await deps.virtualDocs.showContent(
                    output,
                    `Incoming changes — ${basename(target)}`,
                    'diff',
                    vscode.ViewColumn.Beside
                );
                return true;
            };
            if (meldStyleEnabled()) {
                const handled = await MeldDiffPanel.show({
                    title: `${basename(target)} — Incoming changes`,
                    leftLabel: `r${info.revision}`,
                    rightLabel: 'HEAD',
                    getContent: async () => ({
                        leftContent: await ctx.client
                            .cat(info.url, String(info.revision), { silent: true })
                            .catch(() => ''),
                        rightContent: await ctx.client
                            .cat(info.url, 'HEAD', { silent: true })
                            .catch(() => '')
                    }),
                    onNativeDiff: showNative
                });
                if (handled) return;
            }
            if (await showNative()) return;
        }
        vscode.window.showInformationMessage(`No incoming changes for ${basename(target)}.`);
        return;
    }

    // The path does not exist locally: it was added on the server.
    let repositoryUrl = '';
    try { repositoryUrl = (await ctx.client.getInfo()).url || ''; } catch { repositoryUrl = ''; }
    if (!repositoryUrl) {
        vscode.window.showWarningMessage('Could not determine the repository URL for this incoming change.');
        return;
    }
    const relative = path.relative(ctx.client.cwd, target).split(path.sep).join('/');
    const url = joinUrl(repositoryUrl, relative);
    try {
        const content = await ctx.client.cat(url, 'HEAD', { silent: false });
        const showNative = () => deps.virtualDocs.showContent(
            content,
            `${basename(target)} (remote HEAD)`,
            'plaintext',
            vscode.ViewColumn.Beside
        );
        if (meldStyleEnabled()) {
            const handled = await MeldDiffPanel.show({
                title: `${basename(target)} — Remote addition`,
                leftLabel: 'Not in working copy',
                rightLabel: 'HEAD',
                getContent: async () => ({
                    leftContent: '',
                    rightContent: await ctx.client
                        .cat(url, 'HEAD', { silent: true })
                        .catch(() => content)
                }),
                onNativeDiff: showNative
            });
            if (handled) return;
        }
        await showNative();
        return;
    } catch {
        // Directories cannot be catted; list them instead.
    }
    const entries = await ctx.client.list(url);
    const text = entries.map((entry) => {
        const kind = entry.kind === 'dir' ? 'DIR ' : 'FILE';
        const revision = entry.revision ? `  r${entry.revision}` : '';
        return `${kind}  ${entry.name}${revision}`;
    }).join('\n');
    await deps.virtualDocs.showContent(
        text || '(empty directory)',
        `Remote listing — ${basename(target)}`,
        'plaintext',
        vscode.ViewColumn.Beside
    );
}

async function blameCommand(deps, arg) {
    const ctx = await resolveContext(deps, arg);
    if (!ctx || !ctx.uri) {
        vscode.window.showWarningMessage('Select a file.');
        return;
    }
    await openBlame(deps, ctx.uri);
}

async function logCommand(deps, arg) {
    const norm = normalizeArg(arg);
    if (norm && norm.treeNode && norm.treeNode.url) {
        await LogPanel.show(
            deps,
            norm.treeNode.client || deps.registry.defaultClient(),
            norm.treeNode.url,
            norm.treeNode.name
        );
        return;
    }
    const ctx = await resolveContext(deps, arg);
    if (!ctx) return;
    const target = ctx.uri ? ctx.uri.fsPath : ctx.client.cwd;
    await LogPanel.show(deps, ctx.client, target, basename(target));
}

async function checkoutFlow(deps, presetUrl) {
    let url = presetUrl;
    if (!url) {
        url = await vscode.window.showInputBox({
            prompt: 'Repository URL',
            placeHolder: 'https://server/svn/repository/trunk',
            ignoreFocusOut: true
        });
    }
    if (!url) return;
    const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Choose a checkout target folder'
    });
    if (!picked || !picked.length) return;
    const target = picked[0].fsPath;
    let force = false;

    try {
        const entries = await fs.promises.readdir(target);
        if (entries.length > 0) {
            const ok = await confirmDangerous(`The folder is not empty: ${target}\nCheck out here anyway (existing files may be overwritten)?`, 'Checkout Anyway');
            if (!ok) return;
            force = true;
        }
    } catch {
        // A non-existent directory is fine; svn creates it.
    }

    const parent = path.dirname(target);
    const client = deps.registry.createTransient(parent);
    const checkoutArgs = ['checkout'];
    if (force) checkoutArgs.push('--force');
    checkoutArgs.push(url, target);
    try {
        await runSvn(
            deps,
            client,
            checkoutArgs,
            { cwd: parent, url, timeout: 600000 },
            'Checking out...'
        );
    } finally {
        client.dispose();
    }

    await deps.registry.rescan();
    await deps.scmManager.syncClients();
    const choice = await vscode.window.showInformationMessage(
        `Checkout completed: ${target}`,
        'Open in New Window',
        'Add to Workspace',
        'Later'
    );
    if (choice === 'Open in New Window') {
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(target), { forceNewWindow: true });
    } else if (choice === 'Add to Workspace' && (vscode.workspace.workspaceFolders || []).length) {
        await vscode.workspace.updateWorkspaceFolders(
            vscode.workspace.workspaceFolders.length,
            0,
            { uri: vscode.Uri.file(target) }
        );
    }
}

async function statusBarMenu(deps) {
    const items = [
        { label: '$(sync) Update', command: 'svnc.update' },
        { label: '$(check) Commit...', command: 'svnc.commit' },
        { label: '$(refresh) Refresh Status', command: 'svnc.refresh' },
        { label: '$(history) Show Log', command: 'svnc.log' },
        { label: '$(remote-explorer) Repository Browser', command: 'svnc.repoBrowser' },
        { label: '$(shield) TLS Compatibility Mode', command: 'svnc.selectTlsMode' },
        { label: '$(verified) Show Server Certificate', command: 'svnc.showCertificate' },
        { label: '$(terminal) svn Executable Path', command: 'svnc.setSvnPath' },
        { label: '$(output) Output Log', command: 'svnc.showOutput' }
    ];
    if (deps.registry.clients.length === 0) {
        items.unshift({ label: '$(cloud-download) Checkout Working Copy...', command: 'svnc.checkout' });
    }
    const picked = await vscode.window.showQuickPick(items, { placeHolder: 'SVN' });
    if (picked) await vscode.commands.executeCommand(picked.command);
}

async function selectTlsMode(deps) {
    const config = vscode.workspace.getConfiguration('svnc');
    const current = config.get('tls.mode', 'auto');
    const picked = await vscode.window.showQuickPick([
        { label: 'auto — Automatic (recommended)', description: 'Connect with modern TLS first; fall back to compatibility mode if the handshake fails', value: 'auto' },
        { label: 'modern — Modern TLS only', description: 'Use the system OpenSSL defaults', value: 'modern' },
        { label: 'legacy — Legacy server compatibility', description: 'Always use TLS 1.0+, security level 0, and the legacy provider', value: 'legacy' },
        { label: 'custom — Custom OpenSSL configuration', description: 'Use the file specified by svnc.tls.customConfigPath', value: 'custom' }
    ], { placeHolder: `Current TLS mode: ${current}` });
    if (!picked) return;
    await config.update('tls.mode', picked.value, vscode.ConfigurationTarget.Global);
    if (picked.value === 'custom') {
        const file = await vscode.window.showInputBox({
            prompt: 'OpenSSL configuration file path',
            value: config.get('tls.customConfigPath', ''),
            ignoreFocusOut: true
        });
        if (file !== undefined) {
            await config.update('tls.customConfigPath', file, vscode.ConfigurationTarget.Global);
        }
    }
    vscode.window.showInformationMessage(`TLS mode set to ${picked.value}. It will apply to the next SVN command.`);
}

async function setSvnPath(deps) {
    const config = vscode.workspace.getConfiguration('svnc');
    const value = await vscode.window.showInputBox({
        prompt: 'svn executable path (absolute path or a command on PATH)',
        value: config.get('svnPath', 'svn'),
        ignoreFocusOut: true
    });
    if (value === undefined) return;
    const candidate = value.trim() || 'svn';
    const result = await new Promise((resolve) => {
        execFile(candidate, ['--version', '--quiet'], { timeout: 10000 }, (error, stdout, stderr) => {
            if (error) resolve({ ok: false, message: String(stderr || error.message || error) });
            else resolve({ ok: true, version: String(stdout || '').trim() });
        });
    });
    if (!result.ok) {
        vscode.window.showErrorMessage(`Could not run ${candidate}: ${result.message}`);
        return;
    }
    await config.update('svnPath', candidate, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`svn path set to ${candidate} (version ${result.version}).`);
}

async function showCertificate(deps, arg) {
    const ctx = await resolveContext(deps, arg, { warn: false });
    const client = ctx ? ctx.client : deps.registry.defaultClient();
    let url = '';
    try { url = (await client.getInfo()).url; } catch { /* ignore */ }
    if (!url) {
        vscode.window.showWarningMessage('Could not determine the server URL of the current working copy.');
        return;
    }
    if (!cert.parseUrlOrigin(url)) {
        vscode.window.showInformationMessage('The current repository is not HTTPS; no certificate is required.');
        return;
    }
    const env = await client.legacyEnvForDetails();
    const details = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Reading server certificate...', cancellable: false },
        () => cert.fetchCertificateDetails(url, env, deps.logger)
    );
    await cert.showDetails(details);
}

function registerCommands(context, deps) {
    const register = (id, fn) => {
        context.subscriptions.push(vscode.commands.registerCommand(id, guard(deps, fn)));
    };

    register('svnc.refresh', async () => {
        await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'Refreshing SVN status...', cancellable: false },
            () => refreshAll(deps)
        );
    });
    register('svnc.update', (arg) => updateCommand(deps, arg, false));
    register('svnc.updateToRevision', (arg) => updateCommand(deps, arg, true));
    register('svnc.commit', (arg) => commitCommand(deps, arg));
    register('svnc.add', (arg) => addCommand(deps, arg));
    register('svnc.remove', (arg) => removeCommand(deps, arg));
    register('svnc.revert', (arg) => revertCommand(deps, arg));
    register('svnc.resolve', (arg) => resolveCommand(deps, arg));
    register('svnc.cleanup', (arg) => cleanupCommand(deps, arg));
    register('svnc.switch', (arg) => switchCommand(deps, arg));
    register('svnc.merge', (arg) => mergeCommand(deps, arg));
    register('svnc.copy', (arg) => copyCommand(deps, arg));
    register('svnc.relocate', (arg) => relocateCommand(deps, arg));
    register('svnc.export', (arg) => exportCommand(deps, arg));
    register('svnc.properties', (arg) => propertiesCommand(deps, arg));
    register('svnc.ignore', (arg) => ignoreCommand(deps, arg));
    register('svnc.lock', (arg) => lockCommand(deps, arg));
    register('svnc.unlock', (arg) => unlockCommand(deps, arg));
    register('svnc.diff', (arg) => diffCommand(deps, arg));
    register('svnc.showRemoteChange', (arg) => showRemoteChangeCommand(deps, arg));
    register('svnc.blame', (arg) => blameCommand(deps, arg));
    register('svnc.log', (arg) => logCommand(deps, arg));
    register('svnc.checkout', () => checkoutFlow(deps));
    register('svnc.statusBarMenu', () => statusBarMenu(deps));
    register('svnc.selectTlsMode', () => selectTlsMode(deps));
    register('svnc.setSvnPath', () => setSvnPath(deps));
    register('svnc.showCertificate', (arg) => showCertificate(deps, arg));
    register('svnc.showOutput', () => deps.logger.show());
    register('svnc.openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', 'svnc'));

    register('svnc.repoBrowser', async (arg) => {
        const url = arg && typeof arg === 'object' ? arg.url : (typeof arg === 'string' ? arg : '');
        await RepoBrowserPanel.show(deps, url);
    });
    register('svnc.repoBrowser.addUrl', async () => {
        const url = await deps.repoBrowser.addUrlInteractive();
        if (url) await RepoBrowserPanel.show(deps, url);
        return url;
    });
    register('svnc.repoBrowser.removeUrl', async (node) => {
        if (!node || !node.url) return;
        const removed = await deps.repoBrowser.removeUrl(node.url);
        if (!removed) return;
        vscode.window.setStatusBarMessage(`Removed repository URL: ${node.url}`, 3000);
        if (RepoBrowserPanel.current) {
            const panel = RepoBrowserPanel.current;
            if (panel.url === node.url) await panel.showHome();
            else await RepoBrowserPanel.refreshCurrent();
        }
    });
    register('svnc.repoBrowser.refresh', async () => {
        await deps.repoBrowser.refresh();
        await RepoBrowserPanel.refreshCurrent();
    });

    register('svnc.repoOpen', async (node) => {
        if (!node || !node.url) return;
        const client = node.client || deps.registry.defaultClient();
        const output = await client.cat(node.url, 'HEAD', { silent: false });
        await deps.virtualDocs.showContent(output, node.name || basename(node.url), 'plaintext');
    });
    register('svnc.repoLog', async (node) => {
        if (!node || !node.url) return;
        await LogPanel.show(deps, node.client || deps.registry.defaultClient(), node.url, node.name);
    });
    register('svnc.repoCheckout', async (node) => {
        if (!node || !node.url) return;
        await checkoutFlow(deps, node.url);
    });
    register('svnc.repoExport', async (node) => {
        if (!node || !node.url) return;
        await exportTo(deps, node.url);
    });
    register('svnc.repoCopyUrl', async (node) => {
        if (!node || !node.url) return;
        await vscode.env.clipboard.writeText(node.url);
        vscode.window.setStatusBarMessage(`Copied: ${node.url}`, 3000);
    });
}

module.exports = { registerCommands };
