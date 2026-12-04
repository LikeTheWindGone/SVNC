'use strict';

function mergeLogEntries(existing, incoming) {
    const seen = new Set();
    const result = [];
    for (const entry of [...(existing || []), ...(incoming || [])]) {
        if (!entry || typeof entry.revision !== 'number') continue;
        if (seen.has(entry.revision)) continue;
        seen.add(entry.revision);
        result.push(entry);
    }
    result.sort((a, b) => b.revision - a.revision);
    return result;
}

function oldestRevision(entries) {
    let oldest = undefined;
    for (const entry of entries || []) {
        if (!entry || typeof entry.revision !== 'number') continue;
        if (oldest === undefined || entry.revision < oldest) oldest = entry.revision;
    }
    return oldest;
}

module.exports = { mergeLogEntries, oldestRevision };
