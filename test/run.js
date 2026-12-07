'use strict';

const assert = require('assert');
const parsers = require('../src/parsers');
const { buildOpenSslConfig } = require('../src/tls');
const { parseCertificateFailure, flagsFromDetail, parseUrlOrigin } = require('../src/certParse');
const { urlOriginKey, isTlsHandshakeError, isAuthError } = require('../src/detect');
const plan = require('../src/commitPlan');
const logModel = require('../src/logModel');
const lineDiff = require('../src/lineDiff');
const { normalizeUrl, parentUrl, isUrlInside, joinUrl } = require('../src/util');

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        passed += 1;
        console.log(`ok - ${name}`);
    } catch (error) {
        failed += 1;
        console.error(`FAIL - ${name}`);
        console.error(error && error.stack ? error.stack : error);
        process.exitCode = 1;
    }
}

test('parses svn status XML', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<status>
<target path=".">
<entry path="src/main.c">
<wc-status item="modified" props="none" revision="5">
<commit revision="4"><author>alice</author><date>2026-11-01T10:00:00.000000Z</date></commit>
</wc-status>
<repos-status item="modified" props="none"></repos-status>
</entry>
<entry path="new file.txt"><wc-status item="unversioned" props="none"></wc-status></entry>
<entry path="conflict.c"><wc-status item="conflicted" props="none"></wc-status></entry>
<entry path="clean.c"><wc-status item="normal" props="none" revision="5"></wc-status></entry>
</target>
</status>`;
    const entries = parsers.parseStatusXml(xml, '/repo');
    assert.strictEqual(entries.length, 4);
    assert.strictEqual(entries[0].path, '/repo/src/main.c');
    assert.strictEqual(entries[0].item, 'modified');
    assert.strictEqual(entries[0].author, 'alice');
    assert.strictEqual(entries[0].revisionOfLastChange, 4);
    assert.strictEqual(entries[0].remoteItem, 'modified');
    assert.strictEqual(entries[1].path, '/repo/new file.txt');
    assert.strictEqual(entries[2].item, 'conflicted');
    assert.strictEqual(entries[3].item, 'normal');
});

test('parses svn info XML', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<info>
<entry kind="dir" path="." revision="3096">
<url>https://svr/svn/repo/branches/dev</url>
<relative-url>^/branches/dev</relative-url>
<repository><root>https://svr/svn/repo</root><uuid>abc-123</uuid></repository>
<wc-info><wcroot-abspath>/work/wc</wcroot-abspath><schedule>normal</schedule><depth>infinity</depth></wc-info>
<commit revision="3095"><author>bob</author><date>2026-10-29T01:36:39.000000Z</date></commit>
</entry>
</info>`;
    const info = parsers.parseInfoXml(xml);
    assert.strictEqual(info.url, 'https://svr/svn/repo/branches/dev');
    assert.strictEqual(info.relativeUrl, '^/branches/dev');
    assert.strictEqual(info.repositoryRoot, 'https://svr/svn/repo');
    assert.strictEqual(info.revision, 3096);
    assert.strictEqual(info.lastChangedRev, 3095);
    assert.strictEqual(info.lastChangedAuthor, 'bob');
    assert.strictEqual(info.wcRoot, '/work/wc');
});

test('parses svn log XML with escaped message', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<log>
<logentry revision="12">
<author>carol</author>
<date>2026-11-02T03:04:05.000000Z</date>
<paths>
<path kind="file" action="M" text-mods="true">/trunk/a.c</path>
<path kind="file" action="A" copyfrom-path="/trunk/b.c" copyfrom-rev="8">/trunk/c.c</path>
</paths>
<msg>fix &lt;main&gt; &amp; add tests</msg>
</logentry>
</log>`;
    const entries = parsers.parseLogXml(xml);
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].revision, 12);
    assert.strictEqual(entries[0].author, 'carol');
    assert.strictEqual(entries[0].message, 'fix <main> & add tests');
    assert.strictEqual(entries[0].paths.length, 2);
    assert.strictEqual(entries[0].paths[1].copyFromPath, '/trunk/b.c');
    assert.strictEqual(entries[0].paths[1].copyFromRev, 8);
});

test('parses svn list XML', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<lists><list path="https://svr/svn/repo">
<entry kind="dir"><name>branches</name><commit revision="10"><author>d</author><date>2026-01-01T00:00:00.000000Z</date></commit></entry>
<entry kind="file"><name>readme.txt</name><size>42</size><commit revision="11"><author>e</author><date>2026-01-02T00:00:00.000000Z</date></commit></entry>
</list></lists>`;
    const entries = parsers.parseListXml(xml);
    assert.strictEqual(entries.length, 2);
    assert.strictEqual(entries[0].kind, 'dir');
    assert.strictEqual(entries[1].name, 'readme.txt');
    assert.strictEqual(entries[1].size, 42);
});

test('parses svn blame XML', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<blame><target path="a.c">
<entry line-number="1"><commit revision="7"><author>f</author><date>2026-02-03T00:00:00.000000Z</date></commit></entry>
<entry line-number="2"><commit revision="9"><author>g</author><date>2026-02-04T00:00:00.000000Z</date></commit></entry>
</target></blame>`;
    const map = parsers.parseBlameXml(xml);
    assert.strictEqual(map.get(1).revision, 7);
    assert.strictEqual(map.get(2).author, 'g');
});

test('parses svn proplist XML', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<properties><target path=".">
<property name="svn:ignore">*.o
build
</property>
</target></properties>`;
    const props = parsers.parseProplistXml(xml);
    assert.strictEqual(props.length, 1);
    assert.strictEqual(props[0].name, 'svn:ignore');
    assert.ok(props[0].value.includes('*.o'));
});

test('builds legacy OpenSSL config', () => {
    const config = buildOpenSslConfig({
        minProtocol: 'TLSv1',
        maxProtocol: '',
        securityLevel: 0,
        legacyProvider: true
    });
    assert.ok(config.includes('MinProtocol = TLSv1'));
    assert.ok(config.includes('CipherString = DEFAULT@SECLEVEL=0'));
    assert.ok(config.includes('[legacy_sect]'));
    assert.ok(config.includes('activate = 1'));

    const modern = buildOpenSslConfig({ securityLevel: 2, legacyProvider: false });
    assert.ok(modern.includes('SECLEVEL=2'));
    assert.ok(!modern.includes('[legacy_sect]'));
});

test('parses certificate failures', () => {
    const stderr = "svn: E230001: Server SSL certificate verification failed: certificate has expired, issuer is not trusted\n";
    const parsed = parseCertificateFailure(stderr);
    assert.ok(parsed);
    assert.strictEqual(parsed.detail, 'certificate has expired, issuer is not trusted');
    assert.deepStrictEqual(parsed.failures.sort(), ['expired', 'unknown-ca']);
    assert.ok(flagsFromDetail('certificate hostname mismatch').includes('cn-mismatch'));
    assert.strictEqual(parseCertificateFailure('svn: E170013: nope'), null);
});

test('parses https origins', () => {
    assert.deepStrictEqual(parseUrlOrigin('https://example.com/svn/repo'), {
        origin: 'https://example.com',
        host: 'example.com',
        port: 443,
        protocol: 'https:'
    });
    assert.strictEqual(parseUrlOrigin('svn://example.com/repo'), null);
    assert.strictEqual(urlOriginKey('svn://example.com/repo'), 'svn://example.com');
});

test('classifies svn transport errors', () => {
    assert.strictEqual(isTlsHandshakeError('svn: E120171: Error running context: An error occurred during SSL communication'), true);
    assert.strictEqual(isTlsHandshakeError('svn: E230001: Server SSL certificate verification failed'), false);
    assert.strictEqual(isAuthError('svn: E170001: Authentication failed and interactive prompting is disabled'), true);
    assert.strictEqual(isAuthError('svn: E155007: not a working copy'), false);
});

test('filters commit entries for a selected folder', () => {
    const entries = [
        { path: '/wc/a.txt', item: 'modified', props: 'none' },
        { path: '/wc/src/b.txt', item: 'added', props: 'none' },
        { path: '/wc/src/deep/c.txt', item: 'deleted', props: 'none' },
        { path: '/wc/other.txt', item: 'modified', props: 'none' }
    ];
    const filtered = plan.filterEntriesBySelection(entries, ['/wc/src']);
    assert.deepStrictEqual(filtered.map((entry) => entry.path), ['/wc/src/b.txt', '/wc/src/deep/c.txt']);
    assert.strictEqual(plan.filterEntriesBySelection(entries, []).length, 4);
});

test('removes nested commit targets when a directory is selected', () => {
    const directories = new Set(['/wc/src']);
    const result = plan.removeNestedPaths(
        ['/wc/src', '/wc/src/a.txt', '/wc/src/deep/b.txt', '/wc/other.txt'],
        (candidate) => directories.has(candidate)
    );
    assert.deepStrictEqual(result, ['/wc/src', '/wc/other.txt']);
});

test('builds a targets file with one absolute path per line', () => {
    const text = plan.buildTargetsFile(['/wc/b.txt', '/wc/a.txt', '/wc/b.txt']);
    assert.strictEqual(text, '/wc/b.txt\n/wc/a.txt\n');
});

test('classifies remote-only status as non-committable', () => {
    assert.strictEqual(plan.statusKind({ item: 'normal', props: 'none', remoteItem: 'modified' }), 'remote');
    assert.strictEqual(plan.isSelectable('remote'), false);
    assert.strictEqual(plan.isSelectable('unversioned'), true);
    assert.strictEqual(plan.defaultChecked('unversioned'), false);
    assert.strictEqual(plan.defaultChecked('modified'), true);
});

test('parses remote-only modifications, additions and deletions', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<status><target path="/wc">
<entry path="/wc/modified.txt"><wc-status item="normal" revision="7" props="none"></wc-status><repos-status item="modified" props="none"></repos-status></entry>
<entry path="/wc/added.txt"><wc-status item="none" props="none"></wc-status><repos-status item="added" props="none"></repos-status></entry>
<entry path="/wc/deleted.txt"><wc-status item="normal" revision="7" props="none"></wc-status><repos-status item="deleted" props="none"></repos-status></entry>
<entry path="/wc/local.txt"><wc-status item="modified" revision="7" props="none"></wc-status></entry>
</target></status>`;
    const entries = parsers.parseStatusXml(xml, '/wc');
    assert.strictEqual(entries.length, 4);
    assert.strictEqual(entries[0].remoteItem, 'modified');
    assert.strictEqual(entries[1].item, 'none');
    assert.strictEqual(entries[1].remoteItem, 'added');
    assert.strictEqual(entries[2].remoteItem, 'deleted');
    assert.strictEqual(entries[3].remoteItem, undefined);
});

test('classifies every remote-only kind as incoming', () => {
    for (const remoteItem of ['modified', 'added', 'deleted']) {
        assert.strictEqual(plan.statusKind({ item: 'normal', props: 'none', remoteItem }), 'remote');
        assert.strictEqual(plan.statusKind({ item: 'none', props: 'none', remoteItem }), 'remote');
    }
    assert.strictEqual(plan.statusKind({ item: 'modified', props: 'none', remoteItem: 'modified' }), 'modified');
});

test('builds repository parent URLs and checks containment', () => {
    assert.strictEqual(normalizeUrl('https://host/svn/repo/'), 'https://host/svn/repo');
    assert.strictEqual(parentUrl('https://host/svn/repo/trunk'), 'https://host/svn/repo');
    assert.strictEqual(parentUrl('https://host/svn/repo'), 'https://host/svn');
    assert.strictEqual(parentUrl('https://host/svn'), '');
    assert.strictEqual(parentUrl('svn+ssh://host/repo/trunk'), 'svn+ssh://host/repo');
    assert.strictEqual(isUrlInside('https://host/svn/repo', 'https://host/svn/repo/trunk'), true);
    assert.strictEqual(isUrlInside('https://host/svn/repo', 'https://host/svn/repository'), false);
    assert.strictEqual(joinUrl('https://host/svn/repo', 'a b&c.txt'), 'https://host/svn/repo/a%20b%26c.txt');
});

test('merges log pages without duplicates and newest first', () => {
    const merged = logModel.mergeLogEntries(
        [{ revision: 10 }, { revision: 9 }],
        [{ revision: 9 }, { revision: 8 }]
    );
    assert.deepStrictEqual(merged.map((entry) => entry.revision), [10, 9, 8]);
    assert.strictEqual(logModel.oldestRevision(merged), 8);
    assert.strictEqual(logModel.oldestRevision([]), undefined);
});

test('splits lines without a phantom trailing line', () => {
    assert.deepStrictEqual(lineDiff.splitLines('a\nb\n'), ['a', 'b']);
    assert.deepStrictEqual(lineDiff.splitLines('a\r\nb'), ['a', 'b']);
    assert.deepStrictEqual(lineDiff.splitLines(''), []);
    assert.deepStrictEqual(lineDiff.splitLines('a\n\n'), ['a', '']);
});

test('builds Meld-style rows with paired changes and aligned line numbers', () => {
    const result = lineDiff.computeRows('one\ntwo\nthree\n', 'one\nTWO\nthree\nfour\n');
    assert.deepStrictEqual(result.rows.map((row) => row.type), ['equal', 'change', 'equal', 'insert']);
    assert.strictEqual(result.rows[1].left.text, 'two');
    assert.strictEqual(result.rows[1].right.text, 'TWO');
    assert.strictEqual(result.rows[1].left.no, 2);
    assert.strictEqual(result.rows[1].right.no, 2);
    assert.strictEqual(result.rows[3].left, null);
    assert.strictEqual(result.rows[3].right.text, 'four');
    assert.strictEqual(result.rows[3].right.no, 4);
    assert.deepStrictEqual(result.stats, { added: 2, removed: 1 });
});

test('aligns a deleted line before an unchanged line', () => {
    const result = lineDiff.computeRows('a\nb\nc\n', 'a\nc\nd\n');
    assert.deepStrictEqual(result.rows.map((row) => row.type), ['equal', 'delete', 'equal', 'insert']);
    assert.strictEqual(result.rows[1].left.text, 'b');
    assert.strictEqual(result.rows[1].right, null);
    assert.strictEqual(result.rows[2].right.text, 'c');
});

test('handles empty and added-only files', () => {
    const added = lineDiff.computeRows('', 'x\ny\n');
    assert.deepStrictEqual(added.rows.map((row) => row.type), ['insert', 'insert']);
    assert.deepStrictEqual(added.stats, { added: 2, removed: 0 });

    const removed = lineDiff.computeRows('x\ny\n', '');
    assert.deepStrictEqual(removed.rows.map((row) => row.type), ['delete', 'delete']);
    assert.deepStrictEqual(removed.stats, { added: 0, removed: 2 });
});

test('groups changes into revertable blocks', () => {
    const { rows } = lineDiff.computeRows('a\nb\nc\n', 'a\nB\nC\nd\n');
    const annotated = lineDiff.annotateBlocks(rows);
    const blocks = annotated.filter((row) => row.block && row.blockStart).map((row) => row.block);
    assert.strictEqual(blocks.length, 1);
    assert.strictEqual(blocks[0].type, 'change');
    assert.strictEqual(blocks[0].start, 1);
    assert.strictEqual(blocks[0].end, 3);
});

test('reverts a changed block to the left side', () => {
    const { rows } = lineDiff.computeRows('one\ntwo\nthree\n', 'one\nTWO\nthree\nfour\n');
    lineDiff.annotateBlocks(rows);
    const change = rows.find((row) => row.block && row.block.type === 'change');
    const reverted = lineDiff.buildRevertContent(rows, change.block.id, 'one\nTWO\nthree\nfour\n');
    assert.strictEqual(reverted, 'one\ntwo\nthree\nfour\n');
});

test('reverting removes insertions and restores deletions', () => {
    const insert = lineDiff.computeRows('a\n', 'a\nb\n');
    lineDiff.annotateBlocks(insert.rows);
    const insertBlock = insert.rows.find((row) => row.block && row.block.type === 'insert');
    assert.strictEqual(lineDiff.buildRevertContent(insert.rows, insertBlock.block.id, 'a\nb\n'), 'a\n');

    const del = lineDiff.computeRows('a\nb\n', 'a\n');
    lineDiff.annotateBlocks(del.rows);
    const deleteBlock = del.rows.find((row) => row.block && row.block.type === 'delete');
    assert.strictEqual(lineDiff.buildRevertContent(del.rows, deleteBlock.block.id, 'a\n'), 'a\nb\n');
});

test('block revert preserves CRLF and the trailing newline', () => {
    const { rows } = lineDiff.computeRows('x\r\nY\r\n', 'x\r\ny\r\n');
    lineDiff.annotateBlocks(rows);
    const change = rows.find((row) => row.block);
    assert.strictEqual(lineDiff.buildRevertContent(rows, change.block.id, 'x\r\ny\r\n'), 'x\r\nY\r\n');
});

test('detects a trailing-newline difference as a marker row', () => {
    const missing = lineDiff.computeRows('a\nb', 'a\nb\n');
    assert.strictEqual(missing.rows.length, 3);
    assert.strictEqual(missing.rows[2].type, 'delete');
    assert.strictEqual(missing.rows[2].left.sentinel, true);
    assert.strictEqual(missing.rows[2].right, null);
    assert.deepStrictEqual(missing.stats, { added: 0, removed: 1 });

    const added = lineDiff.computeRows('a\nb\n', 'a\nb');
    assert.strictEqual(added.rows[2].type, 'insert');
    assert.strictEqual(added.rows[2].right.sentinel, true);
    assert.deepStrictEqual(added.stats, { added: 1, removed: 0 });

    assert.strictEqual(lineDiff.computeRows('a\nb\n', 'a\nb\n').rows.length, 2);
});

test('reverting a trailing-newline block adds or removes the final newline', () => {
    const missing = lineDiff.computeRows('a\nb', 'a\nb\n');
    lineDiff.annotateBlocks(missing.rows);
    const missingBlock = missing.rows.find((row) => row.block);
    assert.strictEqual(
        lineDiff.buildRevertContent(missing.rows, missingBlock.block.id, 'a\nb\n'),
        'a\nb'
    );

    const added = lineDiff.computeRows('a\nb\n', 'a\nb');
    lineDiff.annotateBlocks(added.rows);
    const addedBlock = added.rows.find((row) => row.block);
    assert.strictEqual(
        lineDiff.buildRevertContent(added.rows, addedBlock.block.id, 'a\nb'),
        'a\nb\n'
    );
});

console.log(`\n${passed} passed, ${failed} failed`);
