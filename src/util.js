'use strict';

const path = require('path');

function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function isUrl(value) {
    return /^(https?|svn|svn\+ssh|file):\/\//i.test(String(value || ''));
}

function joinUrl(base, name) {
    if (!base) return name || '';
    if (!name) return base;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(name)) return name;
    const encoded = String(name)
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/');
    return String(base).replace(/\/+$/, '') + '/' + encoded.replace(/^\/+/, '');
}

function normalizeUrl(value) {
    return String(value || '').trim().replace(/\/+$/, '');
}

function parentUrl(value) {
    const url = normalizeUrl(value);
    const schemeAt = url.indexOf('://');
    if (schemeAt === -1) return '';
    const pathAt = url.indexOf('/', schemeAt + 3);
    if (pathAt === -1) return '';
    const lastSlash = url.lastIndexOf('/');
    if (lastSlash <= pathAt) return '';
    return url.slice(0, lastSlash);
}

function isUrlInside(root, child) {
    const base = normalizeUrl(root);
    const target = normalizeUrl(child);
    if (!base || !target) return false;
    return target === base || target.startsWith(base + '/');
}

function formatDate(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function redactArgs(args) {
    const out = [];
    let hideNext = false;
    for (const arg of args || []) {
        if (hideNext) {
            out.push('******');
            hideNext = false;
            continue;
        }
        if (arg === '--password') {
            out.push(arg);
            hideNext = true;
            continue;
        }
        if (arg === '--password-from-stdin') {
            out.push(arg);
            continue;
        }
        if (/^--password=/.test(arg)) {
            out.push('--password=******');
            continue;
        }
        out.push(arg);
    }
    return out;
}

function truncate(value, max) {
    const text = String(value || '');
    const limit = max || 120;
    if (text.length <= limit) return text;
    return text.slice(0, limit - 1) + '…';
}

function basename(value) {
    if (!value) return '';
    return path.basename(String(value).replace(/\/+$/, '')) || String(value);
}

function debounce(fn, delay) {
    let timer = null;
    const wrapped = (...args) => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            timer = null;
            fn(...args);
        }, delay);
    };
    wrapped.cancel = () => {
        if (timer) clearTimeout(timer);
        timer = null;
    };
    return wrapped;
}

module.exports = {
    escapeHtml,
    isUrl,
    joinUrl,
    normalizeUrl,
    parentUrl,
    isUrlInside,
    formatDate,
    redactArgs,
    truncate,
    basename,
    debounce
};
