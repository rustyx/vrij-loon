const test = require('node:test'), assert = require('node:assert');

globalThis.window = globalThis;
require('../src/js/dropbox-api.js');
const api = globalThis.VrijLoonDropboxApi;
const bytes = t => new TextEncoder().encode(t), text = b => new TextDecoder().decode(b);
const NOW = '2026-12-23T12:00:00.000Z';

// Answers the next request and remembers it
function respond(status, body, headers) {
    const seen = {};
    globalThis.fetch = (url, options) => {
        Object.assign(seen, { url, options, arg: JSON.parse(options.headers?.['Dropbox-API-Arg'] || 'null') });
        return Promise.resolve(new Response(typeof body == 'string' ? body : JSON.stringify(body), { status, headers }));
    };
    return seen;
}
const kind = k => e => { assert.equal(e.kind, k, e.message); return true; };

test('another browser opens the backup with nothing but the password', async () => {
    const file = await api.encrypt(bytes('BSN 123456782'), await api.deriveKey('correct paard é'), NOW);
    assert.ok(!file.includes('123456782'));
    const header = api.readHeader(file);
    assert.equal(header.created, NOW);
    // é as one character or as two is the same password
    assert.equal(text(await api.decrypt(header, await api.deriveKey('correct paard e\u0301', header))), 'BSN 123456782');
});

test('a wrong password or a changed header does not open the backup', async () => {
    const file = await api.encrypt(bytes('x'), await api.deriveKey('good'), NOW), header = api.readHeader(file);
    await assert.rejects(api.deriveKey('wrong', header).then(s => api.decrypt(header, s)), kind('password'));
    const changed = { ...header, created: '2027-01-01T00:00:00.000Z' };
    await assert.rejects(api.deriveKey('good', changed).then(s => api.decrypt(changed, s)), kind('password'));
});

test('the key cannot be read out, and no two backups are encrypted alike', async () => {
    const key = await api.deriveKey('good');
    await assert.rejects(crypto.subtle.exportKey('raw', key.cryptoKey), { name: 'InvalidAccessError' });
    const [a, b] = await Promise.all([1, 2].map(() => api.encrypt(bytes('x'), key, NOW)));
    assert.notEqual(api.readHeader(a).iv, api.readHeader(b).iv);
});

test('foreign and damaged files are recognized', async () => {
    const good = api.readHeader(await api.encrypt(bytes('x'), await api.deriveKey('good'), NOW));
    for (const bad of ['', 'PK', '[]', 'null', '{}', { ...good, version: 2 }, { ...good, iterations: 1 }, { ...good, iterations: 1e12 },
        { ...good, iterations: '600000x' }, { ...good, salt: 1 }, { ...good, created: 'yesterday' }]) {
        assert.throws(() => api.readHeader(typeof bad == 'string' ? bad : JSON.stringify(bad)), kind('file'));
    }
    await assert.rejects(api.decrypt({ ...good, data: '%' }, await api.deriveKey('good', good)), kind('file'));
});

test('the sign-in follows PKCE and asks for no lasting access', async () => {
    const a = await api.createSignIn(), url = new URL(api.client.signInUrl('key', 'https://a.example/x/', a)), p = url.searchParams;
    assert.match(a.verifier, /^[\w-]{43,128}$/);
    assert.equal(p.get('code_challenge'), require('node:crypto').createHash('sha256').update(a.verifier).digest('base64url'));
    assert.equal(url.origin + url.pathname, 'https://www.dropbox.com/oauth2/authorize');
    assert.deepEqual([p.get('code_challenge_method'), p.get('token_access_type'), p.get('redirect_uri'), p.get('state')], ['S256', 'online', 'https://a.example/x/', a.state]);
    assert.equal(p.get('scope'), 'files.metadata.read files.content.read files.content.write');
    assert.equal([...p.keys()].includes('client_secret'), false);
});

test('an upload replaces only the version that is known', async () => {
    let seen = respond(200, { rev: '2' });
    assert.equal(await api.client.upload('t', 'content', NOW, '1'), '2');
    assert.deepEqual(seen.arg.mode, { '.tag': 'update', update: '1' });
    assert.deepEqual([seen.arg.path, seen.arg.autorename, seen.arg.strict_conflict], ['/vrijloon-backup.json', false, true]);
    assert.equal(seen.arg.client_modified, '2026-12-23T12:00:00Z');
    seen = respond(200, { rev: '1' });
    await api.client.upload('t', 'content', NOW);
    assert.equal(seen.arg.mode, 'add');
});

test('failures at Dropbox get the right kind', async () => {
    const upload = () => api.client.upload('t', 'x', NOW, '1'), download = () => api.client.download('t');
    respond(409, { error_summary: 'path/conflict/file/..' }); await assert.rejects(upload(), kind('conflict'));
    respond(409, { error_summary: 'something/new/' }); await assert.rejects(upload(), kind('conflict'));
    respond(409, { error_summary: 'path/insufficient_space/' }); await assert.rejects(upload(), kind('dropbox'));
    respond(401, { error_summary: 'expired_access_token/' }); await assert.rejects(upload(), kind('signin'));
    respond(401, { error_summary: 'missing_scope/' }); await assert.rejects(upload(), kind('permission'));
    respond(400, 'Error in call'); await assert.rejects(download(), kind('dropbox'));
    respond(500, ''); await assert.rejects(download(), kind('dropbox'));
    respond(409, { error_summary: 'path/restricted_content/' }); await assert.rejects(download(), kind('dropbox'));
    globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch')); await assert.rejects(download(), kind('network'));
});

test('a download gives the content and its version, or null when there is nothing yet', async () => {
    respond(200, 'content', { 'Dropbox-API-Result': '{"rev":"7"}' });
    assert.deepEqual(await api.client.download('t'), { text: 'content', rev: '7' });
    respond(409, { error_summary: 'path/not_found/..' });
    assert.equal(await api.client.download('t'), null);
    respond(200, 'content'); await assert.rejects(api.client.download('t'), kind('dropbox'));
});

test('the code is exchanged without a secret', async () => {
    const seen = respond(200, { access_token: 'abc', expires_in: 14400 });
    assert.deepEqual(await api.client.exchangeCode('key', 'https://a.example/x/', 'code', 'ver'), { token: 'abc', expiresIn: 14400 });
    assert.deepEqual(Object.fromEntries(seen.options.body), { grant_type: 'authorization_code', code: 'code', code_verifier: 'ver', client_id: 'key', redirect_uri: 'https://a.example/x/' });
    respond(200, { access_token: 'abc' }); await assert.rejects(api.client.exchangeCode('s', 'r', 'c', 'v'), kind('dropbox'));
});

test('there is one copy a day, by the user\'s clock', async () => {
    const tz = process.env.TZ;
    process.env.TZ = 'Europe/Amsterdam';
    try {
        const seen = respond(200, { rev: '1' });
        await api.client.saveCopy('t', 'content', '2026-12-23T23:30:05.123Z');
        assert.deepEqual([seen.arg.path, seen.arg.mode, seen.arg.client_modified], ['/geschiedenis/2026-12-24.json', 'overwrite', '2026-12-23T23:30:05Z']);
    } finally {
        if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
    }
    // A failed copy says nothing about the current backup
    respond(409, { error_summary: 'path/conflict/file/' });
    await assert.rejects(api.client.saveCopy('t', 'x', NOW), kind('dropbox'));
});

test('the list has all pages, newest first, without duplicates and foreign files', async () => {
    const file = (path, created) => ({ '.tag': 'file', path_lower: path, client_modified: created });
    const pages = [
        { entries: [{ '.tag': 'folder', path_lower: '/geschiedenis' }, file('/geschiedenis/2026-10-30.json', '2026-10-30T10:00:00Z'), file('/foto.jpg', '2026-12-24T10:00:00Z')], has_more: true, cursor: 'c' },
        { entries: [file('/geschiedenis/2026-12-23.json', '2026-12-23T12:00:00Z'), file('/vrijloon-backup.json', '2026-12-23T12:00:00Z'), file('/geschiedenis/notitie.txt', '2026-12-23T12:00:00Z'),
            file('/geschiedenis/2026-12-23 (1).json', '2026-12-23T10:59:00Z')], has_more: false }
    ], seen = [];
    globalThis.fetch = (url, options) => { seen.push([url.split('/files/')[1], JSON.parse(options.body)]); return Promise.resolve(new Response(JSON.stringify(pages[seen.length - 1]))); };
    assert.deepEqual(await api.client.list('t'), [
        { path: '/vrijloon-backup.json', created: '2026-12-23T12:00:00Z', current: true, dayPath: '/geschiedenis/2026-12-23.json' },
        { path: '/geschiedenis/2026-10-30.json', created: '2026-10-30T10:00:00Z', current: false, dayPath: '/geschiedenis/2026-10-30.json' }
    ]);
    assert.deepEqual(seen, [['list_folder', { path: '', recursive: true }], ['list_folder/continue', { cursor: 'c' }]]);
    respond(401, { error_summary: 'missing_scope/..' }); await assert.rejects(api.client.list('t'), kind('permission'));
});

test('the versions of a file come from all pages', async () => {
    const pages = [
        { entries: [{ rev: 'c3', client_modified: '2026-12-23T12:00:00Z' }, { rev: 'b2', client_modified: '2026-12-23T11:00:00Z' }], has_more: true },
        { entries: [{ rev: 'a1', client_modified: '2026-12-23T10:00:00Z' }], has_more: false }
    ], seen = [];
    globalThis.fetch = (url, options) => { seen.push([url.split('/files/')[1], JSON.parse(options.body)]); return Promise.resolve(new Response(JSON.stringify(pages[seen.length - 1]))); };
    assert.deepEqual(await api.client.versions('t', '/geschiedenis/2026-12-23.json'), [
        { path: 'rev:c3', created: '2026-12-23T12:00:00Z' }, { path: 'rev:b2', created: '2026-12-23T11:00:00Z' }, { path: 'rev:a1', created: '2026-12-23T10:00:00Z' }
    ]);
    assert.deepEqual(seen, [['list_revisions', { path: '/geschiedenis/2026-12-23.json', limit: 100 }], ['list_revisions', { path: '/geschiedenis/2026-12-23.json', limit: 100, before_rev: 'b2' }]]);
});
