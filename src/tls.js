'use strict';

const fs = require('fs');
const path = require('path');

const TLS_MODES = ['auto', 'modern', 'legacy', 'custom'];
const TLS_PROTOCOLS = ['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'];

function normalizeSecurityLevel(value) {
    const level = Number(value);
    if (!Number.isFinite(level)) return 0;
    return Math.min(5, Math.max(0, Math.trunc(level)));
}

function normalizeProtocol(value, allowed) {
    if (!value) return '';
    const match = allowed.find((item) => item.toLowerCase() === String(value).toLowerCase());
    return match || '';
}

/**
 * Build an OpenSSL configuration that lets the modern svn client talk to old
 * servers. Subversion 1.14 has no ssl-min-protocol-version / cipher list
 * settings; serf does not override OPENSSL_CONF, so this is the only lever.
 */
function buildOpenSslConfig(options) {
    const opts = options || {};
    const level = normalizeSecurityLevel(opts.securityLevel);
    const minProtocol = normalizeProtocol(opts.minProtocol, TLS_PROTOCOLS);
    const maxProtocol = normalizeProtocol(opts.maxProtocol, TLS_PROTOCOLS);
    const ciphers = String(opts.ciphers || 'DEFAULT').trim() || 'DEFAULT';
    const legacyProvider = opts.legacyProvider !== false;

    const lines = [];
    lines.push('openssl_conf = openssl_init');
    lines.push('');
    lines.push('[openssl_init]');
    if (legacyProvider) {
        lines.push('providers = provider_sect');
    }
    lines.push('ssl_conf = ssl_sect');
    lines.push('');

    if (legacyProvider) {
        lines.push('[provider_sect]');
        lines.push('default = default_sect');
        lines.push('legacy = legacy_sect');
        lines.push('');
        lines.push('[default_sect]');
        lines.push('activate = 1');
        lines.push('');
        lines.push('[legacy_sect]');
        lines.push('activate = 1');
        lines.push('');
    }

    lines.push('[ssl_sect]');
    lines.push('system_default = system_default_sect');
    lines.push('');
    lines.push('[system_default_sect]');
    lines.push(`CipherString = ${ciphers}@SECLEVEL=${level}`);
    if (minProtocol) lines.push(`MinProtocol = ${minProtocol}`);
    if (maxProtocol) lines.push(`MaxProtocol = ${maxProtocol}`);
    lines.push('');

    return lines.join('\n');
}

async function ensureConfigFile(storageDir, content, fileName) {
    const name = fileName || 'openssl-svnc.cnf';
    await fs.promises.mkdir(storageDir, { recursive: true });
    const file = path.join(storageDir, name);
    let current;
    try {
        current = await fs.promises.readFile(file, 'utf8');
    } catch {
        current = undefined;
    }
    if (current !== content) {
        await fs.promises.writeFile(file, content, 'utf8');
    }
    return file;
}

function configValues(config) {
    return {
        mode: String(config.get('tls.mode', 'auto')),
        minProtocol: String(config.get('tls.minProtocol', 'TLSv1')),
        maxProtocol: String(config.get('tls.maxProtocol', '')),
        securityLevel: config.get('tls.securityLevel', 0),
        legacyProvider: config.get('tls.legacyProvider', true) !== false,
        customConfigPath: String(config.get('tls.customConfigPath', '') || '')
    };
}

module.exports = {
    TLS_MODES,
    TLS_PROTOCOLS,
    buildOpenSslConfig,
    ensureConfigFile,
    configValues,
    normalizeSecurityLevel,
    normalizeProtocol
};
