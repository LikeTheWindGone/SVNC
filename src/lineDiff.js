'use strict';

// The LCS table is O(n*m); extremely different files above this size use a
// simple paired alignment instead so the UI stays responsive.
const MAX_LCS_CELLS = 4000000;
const NO_NEWLINE = '\\ No newline at end of file';

function endsWithNewline(value) {
    return /(?:\r\n|\r|\n)$/.test(value === undefined || value === null ? '' : String(value));
}

function splitLines(value) {
    const text = value === undefined || value === null ? '' : String(value);
    if (text === '') return [];
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = normalized.split('\n');
    // Drop the empty element produced by the final newline; it is not a line.
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines;
}

function diffMiddle(a, b) {
    const n = a.length;
    const m = b.length;
    if (n === 0) return b.map((_, j) => ({ type: 'insert', b: j }));
    if (m === 0) return a.map((_, i) => ({ type: 'delete', a: i }));

    if (n * m > MAX_LCS_CELLS) {
        const ops = [];
        for (let i = 0; i < n; i += 1) ops.push({ type: 'delete', a: i });
        for (let j = 0; j < m; j += 1) ops.push({ type: 'insert', b: j });
        return ops;
    }

    const width = m + 1;
    const dp = new Int32Array((n + 1) * width);
    for (let i = 1; i <= n; i += 1) {
        const row = i * width;
        const prev = (i - 1) * width;
        for (let j = 1; j <= m; j += 1) {
            if (a[i - 1] === b[j - 1]) dp[row + j] = dp[prev + j - 1] + 1;
            else dp[row + j] = Math.max(dp[prev + j], dp[row + j - 1]);
        }
    }

    const ops = [];
    let i = n;
    let j = m;
    while (i > 0 && j > 0) {
        if (a[i - 1] === b[j - 1]) {
            ops.push({ type: 'equal', a: i - 1, b: j - 1 });
            i -= 1;
            j -= 1;
        } else if (dp[(i - 1) * width + j] >= dp[i * width + (j - 1)]) {
            ops.push({ type: 'delete', a: i - 1 });
            i -= 1;
        } else {
            ops.push({ type: 'insert', b: j - 1 });
            j -= 1;
        }
    }
    while (i > 0) { ops.push({ type: 'delete', a: i - 1 }); i -= 1; }
    while (j > 0) { ops.push({ type: 'insert', b: j - 1 }); j -= 1; }
    return ops.reverse();
}

function computeOps(a, b) {
    let start = 0;
    const limit = Math.min(a.length, b.length);
    while (start < limit && a[start] === b[start]) start += 1;

    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA -= 1;
        endB -= 1;
    }

    const ops = [];
    for (let k = 0; k < start; k += 1) ops.push({ type: 'equal', a: k, b: k });

    const midA = a.slice(start, endA);
    const midB = b.slice(start, endB);
    for (const op of diffMiddle(midA, midB)) {
        if (op.type === 'equal') ops.push({ type: 'equal', a: start + op.a, b: start + op.b });
        else if (op.type === 'delete') ops.push({ type: 'delete', a: start + op.a });
        else ops.push({ type: 'insert', b: start + op.b });
    }

    for (let k = 0; k < a.length - endA; k += 1) {
        ops.push({ type: 'equal', a: endA + k, b: endB + k });
    }
    return ops;
}

/**
 * Turn two texts into rows with a left and right cell. Consecutive deletions
 * and insertions are paired into "change" rows so the two panes stay aligned,
 * which is how Meld renders modified lines.
 */
function computeRows(leftText, rightText) {
    const rawLeft = leftText === undefined || leftText === null ? '' : String(leftText);
    const rawRight = rightText === undefined || rightText === null ? '' : String(rightText);
    const left = splitLines(rawLeft);
    const right = splitLines(rawRight);
    const ops = computeOps(left, right);

    const rows = [];
    const stats = { added: 0, removed: 0 };
    let leftNo = 1;
    let rightNo = 1;
    let i = 0;

    while (i < ops.length) {
        if (ops[i].type === 'equal') {
            rows.push({
                type: 'equal',
                left: { no: leftNo++, text: left[ops[i].a] },
                right: { no: rightNo++, text: right[ops[i].b] }
            });
            i += 1;
            continue;
        }

        const deleted = [];
        const inserted = [];
        while (i < ops.length && ops[i].type !== 'equal') {
            if (ops[i].type === 'delete') deleted.push(left[ops[i].a]);
            else inserted.push(right[ops[i].b]);
            i += 1;
        }

        const count = Math.max(deleted.length, inserted.length);
        for (let k = 0; k < count; k += 1) {
            const leftCell = k < deleted.length ? { no: leftNo++, text: deleted[k] } : null;
            const rightCell = k < inserted.length ? { no: rightNo++, text: inserted[k] } : null;
            const type = leftCell && rightCell ? 'change' : leftCell ? 'delete' : 'insert';
            if (type === 'change') {
                stats.added += 1;
                stats.removed += 1;
            } else if (type === 'insert') {
                stats.added += 1;
            } else {
                stats.removed += 1;
            }
            rows.push({ type, left: leftCell, right: rightCell });
        }
    }

    // A missing final newline is invisible to a line-based comparison, so add
    // an explicit marker row when both sides have content and only one side
    // ends with a newline. An empty side has no last line to terminate.
    const leftHasNewline = endsWithNewline(rawLeft);
    const rightHasNewline = endsWithNewline(rawRight);
    if (left.length > 0 && right.length > 0 && leftHasNewline !== rightHasNewline) {
        if (rightHasNewline) {
            rows.push({
                type: 'delete',
                left: { no: leftNo++, text: NO_NEWLINE, sentinel: true },
                right: null
            });
            stats.removed += 1;
        } else {
            rows.push({
                type: 'insert',
                left: null,
                right: { no: rightNo++, text: NO_NEWLINE, sentinel: true }
            });
            stats.added += 1;
        }
    }

    return { rows, stats };
}

function annotateBlocks(rows) {
    let i = 0;
    let id = 0;
    while (i < rows.length) {
        if (rows[i].type === 'equal') {
            i += 1;
            continue;
        }
        const start = i;
        let hasLeft = false;
        let hasRight = false;
        while (i < rows.length && rows[i].type !== 'equal') {
            if (rows[i].left) hasLeft = true;
            if (rows[i].right) hasRight = true;
            i += 1;
        }
        const type = hasLeft && hasRight ? 'change' : hasLeft ? 'delete' : 'insert';
        const block = { id: id++, start, end: i - 1, type };
        for (let k = start; k < i; k += 1) {
            rows[k].block = block;
            rows[k].blockStart = k === start;
            rows[k].blockEnd = k === i - 1;
        }
    }
    return rows;
}

/**
 * Build the working-copy text after reverting one change block to the left
 * (BASE) side. Rows are taken from the right side except the target block,
 * which uses the left side; this also removes pure insertions and restores
 * pure deletions. The original EOL style and trailing newline are preserved.
 */
function buildRevertContent(rows, blockId, rightText) {
    const raw = rightText === undefined || rightText === null ? '' : String(rightText);
    const eol = raw.indexOf('\r\n') !== -1 ? '\r\n' : '\n';
    let trailing = endsWithNewline(raw);
    const lines = [];
    for (const row of rows) {
        const inBlock = row.block && row.block.id === blockId;
        if (inBlock) {
            if (row.left && row.left.sentinel) {
                // The left side had no final newline: reverting removes it.
                trailing = false;
                continue;
            }
            if (row.right && row.right.sentinel) {
                // The left side had a final newline: reverting restores it.
                trailing = true;
                continue;
            }
            if (row.left) lines.push(row.left.text);
        } else if (row.right && !row.right.sentinel) {
            lines.push(row.right.text);
        }
    }
    let content = lines.join(eol);
    if (trailing && lines.length) content += eol;
    return content;
}

module.exports = {
    MAX_LCS_CELLS,
    NO_NEWLINE,
    splitLines,
    endsWithNewline,
    computeOps,
    computeRows,
    annotateBlocks,
    buildRevertContent
};
