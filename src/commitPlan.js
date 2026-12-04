'use strict';

const path = require('path');

// Status kinds that can appear in the commit dialog. `conflicted` is shown but
// not selectable; the others can be committed directly.
const COMMITTABLE_KINDS = new Set([
    'modified',
    'added',
    'deleted',
    'replaced',
    'conflicted',
    'unversioned',
    'missing'
]);

function resolvePath(value) {
    return path.resolve(String(value || ''));
}

function isSameOrInside(parent, child) {
    const relative = path.relative(resolvePath(parent), resolvePath(child));
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function isStrictlyInside(parent, child) {
    const relative = path.relative(resolvePath(parent), resolvePath(child));
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function uniquePaths(paths) {
    const seen = new Set();
    const result = [];
    for (const value of paths || []) {
        if (!value) continue;
        const resolved = resolvePath(value);
        if (seen.has(resolved)) continue;
        seen.add(resolved);
        result.push(resolved);
    }
    return result;
}

function filterEntriesBySelection(entries, selectedPaths) {
    const selected = uniquePaths(selectedPaths);
    if (selected.length === 0) return (entries || []).slice();
    return (entries || []).filter((entry) => selected.some((selectedPath) =>
        isSameOrInside(selectedPath, entry.path)
    ));
}

function statusKind(status) {
    if (!status) return 'normal';
    let kind = status.item || 'normal';
    if (kind === 'none') kind = 'normal';
    if (kind === 'normal' && status.props === 'modified') kind = 'modified';
    if (kind === 'normal'
        && status.remoteItem
        && status.remoteItem !== 'none'
        && status.remoteItem !== 'normal') {
        return 'remote';
    }
    return kind;
}

function isSelectable(kind) {
    return COMMITTABLE_KINDS.has(kind) && kind !== 'conflicted';
}

function defaultChecked(kind) {
    if (kind === 'conflicted' || kind === 'unversioned') return false;
    return COMMITTABLE_KINDS.has(kind);
}

/**
 * Remove paths nested under another selected directory. This keeps
 * `svn commit --targets` from receiving both a directory and one of its
 * children, and does the same for `svn add` of a new directory tree.
 */
function removeNestedPaths(paths, isDirectory) {
    const unique = uniquePaths(paths);
    const directories = unique.filter((candidate) => {
        try {
            return isDirectory(candidate);
        } catch {
            return false;
        }
    });
    return unique.filter((candidate) => !directories.some((directory) =>
        directory !== candidate && isStrictlyInside(directory, candidate)
    ));
}

function buildTargetsFile(paths) {
    return uniquePaths(paths).join('\n') + '\n';
}

function displayPath(root, target) {
    const relative = path.relative(resolvePath(root), resolvePath(target));
    const value = relative || path.basename(String(target));
    return value.split(path.sep).join('/');
}

module.exports = {
    COMMITTABLE_KINDS,
    resolvePath,
    isSameOrInside,
    isStrictlyInside,
    uniquePaths,
    filterEntriesBySelection,
    statusKind,
    isSelectable,
    defaultChecked,
    removeNestedPaths,
    buildTargetsFile,
    displayPath
};
