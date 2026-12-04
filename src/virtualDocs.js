'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

class VirtualDocuments {
    constructor(context, registry, logger) {
        this.context = context;
        this.registry = registry;
        this.logger = logger;
        this.contents = new Map();
        this.seq = 0;
        this.disposables = [
            vscode.workspace.registerTextDocumentContentProvider('svnc-base', {
                provideTextDocumentContent: (uri) => this.provideBase(uri)
            }),
            vscode.workspace.registerTextDocumentContentProvider('svnc-rev', {
                provideTextDocumentContent: (uri) => this.provideRevision(uri)
            }),
            vscode.workspace.registerTextDocumentContentProvider('svnc-content', {
                provideTextDocumentContent: (uri) => this.contents.get(this.query(uri).id) || ''
            })
        ];
    }

    query(uri) {
        try {
            return JSON.parse(decodeURIComponent(uri.query || '{}'));
        } catch {
            return {};
        }
    }

    makeUri(scheme, params, title) {
        const safeTitle = String(title || 'content').replace(/[\\/]/g, '_');
        return vscode.Uri.from({
            scheme,
            path: '/' + safeTitle,
            query: encodeURIComponent(JSON.stringify(params))
        });
    }

    makeBaseUri(fileUri) {
        return this.makeUri('svnc-base', { path: fileUri.fsPath }, path.basename(fileUri.fsPath) + ' (BASE)');
    }

    makeRevisionUri(target, revision) {
        return this.makeUri('svnc-rev', { target, revision: String(revision) }, `${path.basename(target)}@r${revision}`);
    }

    async provideBase(uri) {
        const params = this.query(uri);
        if (!params.path) return '';
        const client = this.registry.clientForPath(params.path);
        if (!client) return '';
        try {
            return await client.cat(params.path, 'BASE', { silent: true });
        } catch (error) {
            this.logger.warn(`Failed to read BASE: ${params.path}: ${error.message}`);
            return '';
        }
    }

    async provideRevision(uri) {
        const params = this.query(uri);
        if (!params.target || !params.revision) return '';
        const client = this.registry.defaultClient();
        try {
            return await client.cat(params.target, params.revision, { silent: true });
        } catch (error) {
            return `Could not read ${params.target}@${params.revision}: ${error.message}`;
        }
    }

    async showContent(content, title, languageId, viewColumn) {
        const id = String(++this.seq);
        this.contents.set(id, content);
        const uri = this.makeUri('svnc-content', { id }, title || 'SVN');
        const document = await vscode.workspace.openTextDocument(uri);
        if (languageId) {
            try {
                await vscode.languages.setTextDocumentLanguage(document, languageId);
            } catch {
                // Language selection is best-effort.
            }
        }
        return vscode.window.showTextDocument(document, {
            preview: false,
            viewColumn: viewColumn || vscode.ViewColumn.Active
        });
    }

    makeContentUri(content, title) {
        const id = String(++this.seq);
        this.contents.set(id, content);
        return this.makeUri('svnc-content', { id }, title || 'SVN');
    }

    async openDiff(filePath) {
        const workingUri = vscode.Uri.file(filePath);
        const originalUri = this.makeBaseUri(workingUri);
        const workingExists = fs.existsSync(filePath);
        const rightUri = workingExists
            ? workingUri
            : this.makeContentUri('', `${path.basename(filePath)} (deleted)`);
        await vscode.commands.executeCommand(
            'vscode.diff',
            originalUri,
            rightUri,
            `${path.basename(filePath)} (BASE ↔ working copy${workingExists ? '' : ', deleted'})`,
            { preview: true }
        );
    }

    invalidateAll() {
        this.contents.clear();
    }

    dispose() {
        for (const disposable of this.disposables) disposable.dispose();
        this.disposables = [];
        this.contents.clear();
    }
}

module.exports = { VirtualDocuments };
