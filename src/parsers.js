'use strict';

const path = require('path');
const { parseXml, child, children, attr, text, findAll } = require('./xml');

function parseStatusXml(xmlText, rootDir) {
    const doc = parseXml(xmlText);
    const statusNode = child(doc, 'status');
    const entries = [];
    const base = rootDir || process.cwd();

    for (const target of children(statusNode, 'target')) {
        for (const entry of children(target, 'entry')) {
            const entryPath = attr(entry, 'path') || '';
            const wc = child(entry, 'wc-status');
            if (!wc) continue;
            const commit = child(wc, 'commit');
            const repos = child(entry, 'repos-status');
            const item = attr(wc, 'item') || 'none';
            const props = attr(wc, 'props') || 'none';
            entries.push({
                path: path.resolve(base, entryPath),
                relativePath: entryPath,
                item,
                props,
                revision: attr(wc, 'revision') ? Number(attr(wc, 'revision')) : undefined,
                movedFrom: attr(wc, 'moved-from') || undefined,
                movedTo: attr(wc, 'moved-to') || undefined,
                author: commit ? text(child(commit, 'author')) : '',
                date: commit ? text(child(commit, 'date')) : '',
                revisionOfLastChange: commit && attr(commit, 'revision') ? Number(attr(commit, 'revision')) : undefined,
                remoteItem: repos ? (attr(repos, 'item') || 'none') : undefined,
                remoteProps: repos ? (attr(repos, 'props') || 'none') : undefined
            });
        }
    }
    return entries;
}

function parseInfoXml(xmlText) {
    const doc = parseXml(xmlText);
    const info = child(doc, 'info');
    const entry = child(info, 'entry');
    if (!entry) throw new Error('svn info output is empty or malformed');
    const repo = child(entry, 'repository');
    const commit = child(entry, 'commit');
    const wcInfo = child(entry, 'wc-info');
    return {
        path: attr(entry, 'path') || '',
        kind: attr(entry, 'kind') || '',
        revision: Number(attr(entry, 'revision') || 0),
        url: text(child(entry, 'url')),
        relativeUrl: text(child(entry, 'relative-url')),
        repositoryRoot: repo ? text(child(repo, 'root')) : '',
        repositoryUuid: repo ? text(child(repo, 'uuid')) : '',
        wcRoot: wcInfo ? text(child(wcInfo, 'wcroot-abspath')) : '',
        depth: wcInfo ? text(child(wcInfo, 'depth')) : '',
        schedule: wcInfo ? text(child(wcInfo, 'schedule')) : '',
        lastChangedRev: commit && attr(commit, 'revision') ? Number(attr(commit, 'revision')) : undefined,
        lastChangedAuthor: commit ? text(child(commit, 'author')) : '',
        lastChangedDate: commit ? text(child(commit, 'date')) : ''
    };
}

function parseLogXml(xmlText) {
    const doc = parseXml(xmlText);
    const log = child(doc, 'log');
    if (!log) return [];
    return children(log, 'logentry').map((entry) => {
        const pathsNode = child(entry, 'paths');
        return {
            revision: Number(attr(entry, 'revision') || 0),
            author: text(child(entry, 'author')),
            date: text(child(entry, 'date')),
            message: text(child(entry, 'msg')),
            paths: children(pathsNode, 'path').map((item) => ({
                action: attr(item, 'action') || '',
                kind: attr(item, 'kind') || '',
                text: text(item),
                copyFromPath: attr(item, 'copyfrom-path') || '',
                copyFromRev: attr(item, 'copyfrom-rev') ? Number(attr(item, 'copyfrom-rev')) : undefined
            }))
        };
    });
}

function parseListXml(xmlText) {
    const doc = parseXml(xmlText);
    const lists = child(doc, 'lists');
    const list = child(lists, 'list');
    if (!list) return [];
    return children(list, 'entry').map((entry) => {
        const commit = child(entry, 'commit');
        return {
            name: text(child(entry, 'name')),
            kind: attr(entry, 'kind') || 'file',
            size: Number(text(child(entry, 'size')) || 0),
            revision: commit && attr(commit, 'revision') ? Number(attr(commit, 'revision')) : undefined,
            author: commit ? text(child(commit, 'author')) : '',
            date: commit ? text(child(commit, 'date')) : ''
        };
    });
}

function parseBlameXml(xmlText) {
    const doc = parseXml(xmlText);
    const blameNode = child(doc, 'blame');
    const target = child(blameNode, 'target');
    const lines = new Map();
    for (const entry of children(target, 'entry')) {
        const line = Number(attr(entry, 'line-number'));
        const commit = child(entry, 'commit');
        lines.set(line, {
            revision: commit && attr(commit, 'revision') ? Number(attr(commit, 'revision')) : 0,
            author: commit ? text(child(commit, 'author')) : '',
            date: commit ? text(child(commit, 'date')) : ''
        });
    }
    return lines;
}

function parseProplistXml(xmlText) {
    const doc = parseXml(xmlText);
    const result = [];
    for (const target of findAll(doc, 'target')) {
        for (const property of children(target, 'property')) {
            result.push({
                target: attr(target, 'path') || '',
                name: attr(property, 'name') || '',
                value: text(property)
            });
        }
    }
    return result;
}

module.exports = {
    parseStatusXml,
    parseInfoXml,
    parseLogXml,
    parseListXml,
    parseBlameXml,
    parseProplistXml
};
