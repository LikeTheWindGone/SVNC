'use strict';

const vscode = require('vscode');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const certParse = require('./certParse');

const TRUST_KEY = 'svnc.certTrust';

class TrustStore {
    constructor(context) {
        this.context = context;
    }

    get(origin) {
        if (!origin) return [];
        const all = this.context.globalState.get(TRUST_KEY, {});
        return Array.isArray(all[origin]) ? all[origin] : [];
    }

    async add(origin, flags, permanent) {
        if (!origin || !permanent || !flags || !flags.length) return;
        const all = { ...this.context.globalState.get(TRUST_KEY, {}) };
        all[origin] = [...new Set([...(all[origin] || []), ...flags])];
        await this.context.globalState.update(TRUST_KEY, all);
    }
}

function capture(command, args, options) {
    const opts = options || {};
    return new Promise((resolve) => {
        let child;
        try {
            child = spawn(command, args, {
                env: opts.env,
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe']
            });
        } catch (error) {
            resolve({ code: -1, stdout: '', stderr: String(error && error.message ? error.message : error) });
            return;
        }
        let stdout = '';
        let stderr = '';
        let done = false;
        let timer = null;
        const finish = (code) => {
            if (done) return;
            done = true;
            if (timer) clearTimeout(timer);
            resolve({ code, stdout, stderr });
        };
        child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
        child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
        child.on('error', (error) => {
            stderr += String(error && error.message ? error.message : error);
            finish(-1);
        });
        child.on('close', (code) => finish(code));
        timer = setTimeout(() => {
            try { child.kill('SIGTERM'); } catch { /* ignore */ }
            finish(-2);
        }, opts.timeout || 15000);
    });
}

async function fetchCertificateDetails(url, env, logger) {
    const target = certParse.parseUrlOrigin(url);
    if (!target) return `Cannot parse HTTPS URL: ${url}`;

    const args = ['s_client', '-connect', `${target.host}:${target.port}`, '-showcerts'];
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(target.host) && target.host !== '::1') {
        args.push('-servername', target.host);
    }
    const probe = await capture('openssl', args, { env, timeout: 20000 });
    const match = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/.exec(probe.stdout);
    if (!match) {
        if (logger) logger.warn(`Failed to get certificate: ${probe.stderr || probe.stdout}`);
        return `Unable to retrieve the server certificate.\n\n${probe.stderr || probe.stdout || 'openssl produced no output'}`;
    }

    const tmp = path.join(os.tmpdir(), `svnc-cert-${process.pid}-${Date.now()}.pem`);
    try {
        await fs.promises.writeFile(tmp, match[0], 'utf8');
        const info = await capture('openssl', [
            'x509', '-in', tmp, '-noout',
            '-subject', '-issuer', '-dates', '-serial', '-fingerprint', '-sha256'
        ], { env, timeout: 10000 });
        const combined = `${probe.stdout}\n${probe.stderr}`;
        const protocolLine = /Protocol\s*:\s*([^\r\n]+)/i.exec(combined);
        const cipherLine = /Cipher\s*(?::|is)\s*([^\r\n]+)/i.exec(combined);
        const header = [
            `Server: ${target.origin}`,
            protocolLine ? `Protocol: ${protocolLine[1].trim()}` : '',
            cipherLine ? `Cipher: ${cipherLine[1].trim()}` : ''
        ].filter(Boolean).join('\n');
        return `${header}\n\n${info.stdout || info.stderr || probe.stdout}`;
    } finally {
        fs.promises.unlink(tmp).catch(() => {});
    }
}

async function showDetails(text) {
    const doc = await vscode.workspace.openTextDocument({
        content: text,
        language: 'plaintext'
    });
    await vscode.window.showTextDocument(doc, { preview: true });
}

async function promptTrust(origin, detail, failures, fetchDetails) {
    while (true) {
        const message = `SVN server certificate verification failed (${origin}): ${detail}.\n\nOnly continue if you trust this server.`;
        const answer = await vscode.window.showWarningMessage(
            message,
            { modal: true },
            'Trust Permanently',
            'Trust This Time',
            'View Certificate'
        );
        if (answer === 'Trust Permanently') return { permanent: true, failures };
        if (answer === 'Trust This Time') return { permanent: false, failures };
        if (answer === 'View Certificate') {
            if (fetchDetails) {
                const text = await fetchDetails();
                await showDetails(text || 'No certificate details available.');
            } else {
                vscode.window.showInformationMessage('Certificate details are not available in this environment.');
            }
            continue;
        }
        return undefined;
    }
}

module.exports = {
    TRUST_KEY,
    ...certParse,
    TrustStore,
    promptTrust,
    fetchCertificateDetails,
    showDetails
};
