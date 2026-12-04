'use strict';

const vscode = require('vscode');

class Logger {
    constructor(name) {
        this.channel = vscode.window.createOutputChannel(name || 'SVNC');
    }

    info(message) {
        this.channel.appendLine(`[${new Date().toISOString()}] ${message}`);
    }

    warn(message) {
        this.info(`WARN: ${message}`);
    }

    error(message, error) {
        const detail = error && error.stack ? `\n${error.stack}` : (error ? `\n${String(error)}` : '');
        this.channel.appendLine(`[${new Date().toISOString()}] ERROR: ${message}${detail}`);
    }

    show(preserveFocus) {
        this.channel.show(preserveFocus !== false);
    }

    dispose() {
        this.channel.dispose();
    }
}

module.exports = { Logger };
