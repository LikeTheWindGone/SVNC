'use strict';

const vscode = require('vscode');
const { Logger } = require('./src/logger');
const { ClientRegistry } = require('./src/registry');
const { VirtualDocuments } = require('./src/virtualDocs');
const { ScmManager } = require('./src/scm');
const { StatusBar } = require('./src/statusBar');
const { RepoBrowserProvider } = require('./src/repoBrowser');
const { registerCommands } = require('./src/commands');

async function activate(context) {
    const logger = new Logger('SVNC');
    context.subscriptions.push(logger);
    logger.info('SVNC is activating');

    const registry = new ClientRegistry(context, logger);
    await registry.initialize();
    context.subscriptions.push(registry);

    const updateWorkingCopyContext = () => {
        vscode.commands.executeCommand('setContext', 'svnc.hasWorkingCopy', registry.clients.length > 0);
    };
    updateWorkingCopyContext();
    context.subscriptions.push(registry.onDidChange(updateWorkingCopyContext));

    const virtualDocs = new VirtualDocuments(context, registry, logger);
    context.subscriptions.push(virtualDocs);

    const scmManager = new ScmManager(context, registry, virtualDocs, logger);
    await scmManager.initialize();
    context.subscriptions.push(scmManager);

    const statusBar = new StatusBar(context, registry, scmManager, logger);
    context.subscriptions.push(statusBar);

    const repoBrowser = new RepoBrowserProvider(context, registry, virtualDocs, logger);
    context.subscriptions.push(repoBrowser);

    registerCommands(context, {
        context,
        registry,
        scmManager,
        virtualDocs,
        statusBar,
        repoBrowser,
        logger
    });

    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(async (event) => {
        if (!event.affectsConfiguration('svnc')) return;
        logger.info('Configuration changed; refreshing status');
        virtualDocs.invalidateAll();
        await scmManager.refreshAll({ reason: 'configuration' });
        await statusBar.refresh();
        repoBrowser.refresh().catch((error) => logger.warn(`Failed to refresh repository browser: ${error.message}`));
    }));

    context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(async () => {
        await registry.rescan();
        await scmManager.syncClients();
        await statusBar.refresh();
        repoBrowser.refresh().catch((error) => logger.warn(`Failed to refresh repository browser: ${error.message}`));
    }));

    statusBar.refresh().catch((error) => logger.error('Failed to refresh status bar', error));
    repoBrowser.refresh().catch((error) => logger.warn(`Failed to initialize repository browser: ${error.message}`));

    logger.info('SVNC activated');
}

function deactivate() {
    // All resources are owned by context.subscriptions.
}

module.exports = { activate, deactivate };
