'use strict';

function urlOriginKey(url) {
    try {
        const parsed = new URL(String(url));
        if (!/^(https?|svn|svn\+ssh):$/.test(parsed.protocol)) return undefined;
        return `${parsed.protocol}//${parsed.host}`;
    } catch {
        return undefined;
    }
}

function isTlsHandshakeError(stderr) {
    const text = String(stderr || '');
    if (/E230001|certificate verification failed/i.test(text)) return false;
    return /E120171|SSL communication|SSL handshake|unsupported protocol|no protocols available|tlsv1 alert|wrong version number|E175002[^\n]*SSL|SSL[^\n]*E175002/i.test(text);
}

function isAuthError(stderr) {
    return /E170001|E215004|authorization failed|authentication failed|could not authenticate|no more credentials/i.test(String(stderr || ''));
}

module.exports = { urlOriginKey, isTlsHandshakeError, isAuthError };
