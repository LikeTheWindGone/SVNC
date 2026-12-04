'use strict';

// A tiny XML parser, sufficient for the machine-generated XML emitted by
// `svn --xml`. It supports elements, attributes, text, comments, processing
// instructions and CDATA. It intentionally does not implement DTDs or
// namespaces beyond keeping prefixed names as-is.

function decodeEntities(value) {
    return String(value).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
        if (body[0] === '#') {
            const hex = body[1] === 'x' || body[1] === 'X';
            const code = parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
            if (Number.isFinite(code)) {
                try {
                    return String.fromCodePoint(code);
                } catch {
                    return match;
                }
            }
            return match;
        }
        switch (body) {
            case 'amp': return '&';
            case 'lt': return '<';
            case 'gt': return '>';
            case 'quot': return '"';
            case 'apos': return "'";
            default: return match;
        }
    });
}

function parseXml(source) {
    const text = String(source || '');
    const root = { name: '#document', attributes: {}, children: [], text: '' };
    const stack = [root];
    const top = () => stack[stack.length - 1];

    let i = 0;
    while (i < text.length) {
        const lt = text.indexOf('<', i);
        if (lt === -1) {
            top().text += decodeEntities(text.slice(i));
            break;
        }
        if (lt > i) {
            top().text += decodeEntities(text.slice(i, lt));
        }

        if (text.startsWith('<?', lt)) {
            const end = text.indexOf('?>', lt + 2);
            if (end === -1) break;
            i = end + 2;
            continue;
        }
        if (text.startsWith('<!--', lt)) {
            const end = text.indexOf('-->', lt + 4);
            if (end === -1) break;
            i = end + 3;
            continue;
        }
        if (text.startsWith('<![CDATA[', lt)) {
            const end = text.indexOf(']]>', lt + 9);
            if (end === -1) break;
            top().text += text.slice(lt + 9, end);
            i = end + 3;
            continue;
        }
        if (text.startsWith('<!', lt)) {
            const end = text.indexOf('>', lt + 2);
            if (end === -1) break;
            i = end + 1;
            continue;
        }
        if (text.startsWith('</', lt)) {
            const end = text.indexOf('>', lt + 2);
            if (end === -1) break;
            const name = text.slice(lt + 2, end).trim();
            for (let s = stack.length - 1; s >= 1; s--) {
                if (stack[s].name === name) {
                    stack.length = s;
                    break;
                }
            }
            i = end + 1;
            continue;
        }

        let end = lt + 1;
        let quote = null;
        for (; end < text.length; end++) {
            const ch = text[end];
            if (quote) {
                if (ch === quote) quote = null;
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '>') {
                break;
            }
        }
        if (end >= text.length) break;

        let inner = text.slice(lt + 1, end);
        const selfClosing = /\/\s*$/.test(inner);
        if (selfClosing) inner = inner.replace(/\/\s*$/, '');

        const nameMatch = /^([^\s/>]+)/.exec(inner.trim());
        if (!nameMatch) {
            i = end + 1;
            continue;
        }
        const name = nameMatch[1];
        const attributes = {};
        const attrRe = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
        let match;
        while ((match = attrRe.exec(inner)) !== null) {
            const value = match[3] !== undefined ? match[3] : match[4];
            attributes[match[1]] = decodeEntities(value);
        }

        const node = { name, attributes, children: [], text: '' };
        top().children.push(node);
        if (!selfClosing) stack.push(node);
        i = end + 1;
    }

    return root;
}

function children(node, name) {
    if (!node || !Array.isArray(node.children)) return [];
    if (name === undefined) return node.children;
    return node.children.filter((item) => item.name === name);
}

function child(node, name) {
    const list = children(node, name);
    return list.length ? list[0] : undefined;
}

function attr(node, name) {
    if (!node || !node.attributes || node.attributes[name] === undefined) return undefined;
    return node.attributes[name];
}

function text(node) {
    if (!node || typeof node.text !== 'string') return '';
    return node.text.trim();
}

function findAll(node, name, out) {
    const result = out || [];
    if (!node || !Array.isArray(node.children)) return result;
    for (const item of node.children) {
        if (item.name === name) result.push(item);
        findAll(item, name, result);
    }
    return result;
}

module.exports = {
    parseXml,
    children,
    child,
    attr,
    text,
    findAll,
    decodeEntities
};
