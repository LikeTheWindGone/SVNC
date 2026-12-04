'use strict';

function parseUrlOrigin(url) {
    try {
        const parsed = new URL(String(url));
        if (parsed.protocol !== 'https:') return null;
        const port = parsed.port ? Number(parsed.port) : 443;
        return {
            origin: `${parsed.protocol}//${parsed.hostname}${parsed.port ? ':' + parsed.port : ''}`,
            host: parsed.hostname,
            port,
            protocol: parsed.protocol
        };
    } catch {
        return null;
    }
}

function flagsFromDetail(detail) {
    const flags = [];
    if (/expired/i.test(detail)) flags.push('expired');
    if (/not yet valid|not-yet-valid/i.test(detail)) flags.push('not-yet-valid');
    if (/hostname|owner does not match|cn mismatch|mismatch/i.test(detail)) flags.push('cn-mismatch');
    if (/not trusted|self-signed|unknown.*issuer|local issuer|certificate issuer/i.test(detail)) flags.push('unknown-ca');
    if (!flags.length) flags.push('other');
    return flags;
}

function parseCertificateFailure(stderr) {
    const text = String(stderr || '');
    if (!/E230001|Server SSL certificate verification failed/i.test(text)) return null;
    const match = /Server SSL certificate verification failed:\s*([^\r\n]+)/i.exec(text);
    const detail = match ? match[1].trim() : 'certificate verification failed';
    return { detail, failures: flagsFromDetail(detail) };
}

function flagsToOption(flags) {
    return [...new Set(flags || [])].join(',');
}

module.exports = { parseUrlOrigin, flagsFromDetail, parseCertificateFailure, flagsToOption };
