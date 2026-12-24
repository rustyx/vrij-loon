const test = require('node:test'), assert = require('node:assert');

globalThis.window = globalThis;
require('../src/js/sync-file.js');
require('../src/js/sync-redirect.js');
require('../src/js/sync-dropbox.js');
const URI = 'https://a.example/x/', dropbox = globalThis.VrijLoonSync.services.dropbox({ appKey: 'key', redirectUri: URI });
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

// Leaves the page to sign in, and comes back with what Dropbox answered
async function signIn(answer) {
    const kept = new Map(), left = await new Promise(resolve => {
        globalThis.sessionStorage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) };
        globalThis.location = { assign: resolve };
        dropbox.signIn();
    });
    const url = new URL(left), attempt = JSON.parse([...kept.values()][0]);
    globalThis.location = { pathname: '/x/', search: '?' + new URLSearchParams({ state: url.searchParams.get('state'), ...answer }) };
    globalThis.history = { replaceState: (a, b, path) => { globalThis.location = { pathname: path, search: '' }; } };
    return { url, attempt, kept };
}

test('the sign-in follows PKCE and gives access that can be refreshed without the user', async () => {
    const { url, attempt, kept } = await signIn({ code: 'code' }), p = url.searchParams;
    assert.match(attempt.verifier, /^[\w-]{43,128}$/);
    assert.equal(p.get('code_challenge'), require('node:crypto').createHash('sha256').update(attempt.verifier).digest('base64url'));
    assert.equal(url.origin + url.pathname, 'https://www.dropbox.com/oauth2/authorize');
    assert.deepEqual([p.get('code_challenge_method'), p.get('token_access_type'), p.get('redirect_uri'), p.get('state')], ['S256', 'offline', URI, attempt.state]);
    assert.equal(p.get('scope'), 'files.metadata.read files.content.read files.content.write');
    assert.equal([...p.keys()].includes('client_secret'), false);

    const seen = respond(200, { access_token: 'abc', expires_in: 14400, refresh_token: 'r', scope: 's' });
    assert.deepEqual(await dropbox.completeSignIn(), { token: 'abc', expiresIn: 14400, refreshToken: 'r', scope: 's' });
    assert.deepEqual(Object.fromEntries(seen.options.body), { grant_type: 'authorization_code', code: 'code', code_verifier: attempt.verifier, client_id: 'key', redirect_uri: URI });
    assert.deepEqual([kept.size, location.search], [0, '']);
    assert.equal(await dropbox.completeSignIn(), null);

    // Dropbox gives no new refresh token
    const again = respond(200, { access_token: 'def', expires_in: 14400 });
    assert.deepEqual(await dropbox.refresh('r'), { token: 'def', expiresIn: 14400, refreshToken: undefined, scope: undefined });
    assert.deepEqual(Object.fromEntries(again.options.body), { grant_type: 'refresh_token', refresh_token: 'r', client_id: 'key' });
});

test('only a refresh that is refused for good ends the sign-in', async () => {
    for (const [status, body, expected] of [[400, { error: 'invalid_grant' }, 'signin'], [400, { error: 'invalid_request' }, 'service'], [401, { error: 'invalid_client' }, 'service'],
        [503, { error: 'temporarily_unavailable' }, 'service'], [502, '<html>', 'service'], [200, '<html>', 'service'], [200, {}, 'service']]) {
        respond(status, body);
        await assert.rejects(dropbox.refresh('r'), kind(expected));
    }
    globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch')); await assert.rejects(dropbox.refresh('r'), kind('network'));
});

test('a sign-in that was refused, incomplete or not begun here gives no access', async () => {
    respond(200, { access_token: 'abc' });
    for (const answer of [{ error: 'access_denied' }, { error: 'server_error' }, { code: 'c', state: 'dropbox.other' }, { code: 'c' }]) {
        await signIn(answer);
        await assert.rejects(dropbox.completeSignIn(), kind('service'));
    }
    // Access that would end within hours
    respond(200, { access_token: 'abc', expires_in: 14400 });
    await signIn({ code: 'c' });
    await assert.rejects(dropbox.completeSignIn(), /geen blijvende toegang/);
});

test('wrong settings are refused, and Dropbox is offered only at the registered address', () => {
    for (const config of [null, {}, { appKey: 'a b', redirectUri: URI }, { appKey: 'key', redirectUri: 'http://a.example/' }, { appKey: 'key', redirectUri: 'https://a.example/x' }]) {
        assert.throws(() => VrijLoonSync.services.dropbox(config), /^Error: dropbox\./);
    }
    globalThis.location = { href: URI + 'vrij-loon.html' }; assert.ok(dropbox.available());
    globalThis.location = { href: 'https://b.example/x/' }; assert.ok(!dropbox.available());
});

test('an upload replaces only the version that is known', async () => {
    let seen = respond(200, { rev: '2' });
    assert.equal(await dropbox.upload('t', 'content', NOW, '1'), '2');
    assert.deepEqual(seen.arg.mode, { '.tag': 'update', update: '1' });
    assert.deepEqual([seen.arg.path, seen.arg.autorename, seen.arg.strict_conflict], ['/vrijloon-backup.json', false, true]);
    assert.equal(seen.arg.client_modified, '2026-12-23T12:00:00Z');
    seen = respond(200, { rev: '1' });
    await dropbox.upload('t', 'content', NOW);
    assert.equal(seen.arg.mode, 'add');
});

test('failures at Dropbox get the right kind', async () => {
    const upload = () => dropbox.upload('t', 'x', NOW, '1'), download = () => dropbox.download('t');
    respond(409, { error_summary: 'path/conflict/file/..' }); await assert.rejects(upload(), kind('conflict'));
    respond(409, { error_summary: 'something/new/' }); await assert.rejects(upload(), kind('conflict'));
    respond(409, { error_summary: 'path/insufficient_space/' }); await assert.rejects(upload(), kind('service'));
    respond(401, { error_summary: 'expired_access_token/' }); await assert.rejects(upload(), kind('signin'));
    respond(401, { error_summary: 'missing_scope/' }); await assert.rejects(upload(), kind('permission'));
    respond(400, 'Error in call'); await assert.rejects(download(), kind('service'));
    respond(500, ''); await assert.rejects(download(), kind('service'));
    respond(409, { error_summary: 'path/restricted_content/' }); await assert.rejects(download(), kind('service'));
    globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch')); await assert.rejects(download(), kind('network'));
});

test('a download gives the content and its version, or null when there is nothing yet', async () => {
    respond(200, 'content', { 'Dropbox-API-Result': '{"rev":"7"}' });
    assert.deepEqual(await dropbox.download('t'), { text: 'content', rev: '7' });
    respond(409, { error_summary: 'path/not_found/..' });
    assert.equal(await dropbox.download('t'), null);
    respond(200, 'content'); await assert.rejects(dropbox.download('t'), kind('service'));
});

test('the copy of the day is replaced', async () => {
    const seen = respond(200, { rev: '1' });
    await dropbox.saveCopy('t', 'content', NOW);
    assert.deepEqual([seen.arg.path, seen.arg.mode, seen.arg.client_modified], ['/geschiedenis/2026-12-23.json', 'overwrite', '2026-12-23T12:00:00Z']);
    // A failed copy says nothing about the current backup
    respond(409, { error_summary: 'path/conflict/file/' });
    await assert.rejects(dropbox.saveCopy('t', 'x', NOW), kind('service'));
});

test('the list has all pages, newest first, without duplicates and foreign files', async () => {
    const file = (path, created) => ({ '.tag': 'file', path_lower: path, client_modified: created });
    const pages = [
        { entries: [{ '.tag': 'folder', path_lower: '/geschiedenis' }, file('/geschiedenis/2026-10-30.json', '2026-10-30T10:00:00Z'), file('/foto.jpg', '2026-12-24T10:00:00Z')], has_more: true, cursor: 'c' },
        { entries: [file('/geschiedenis/2026-12-23.json', '2026-12-23T12:00:00Z'), file('/vrijloon-backup.json', '2026-12-23T12:00:00Z'), file('/geschiedenis/notitie.txt', '2026-12-23T12:00:00Z'),
            file('/geschiedenis/2026-12-23 (1).json', '2026-12-23T10:59:00Z')], has_more: false }
    ], seen = [];
    globalThis.fetch = (url, options) => { seen.push([url.split('/files/')[1], JSON.parse(options.body)]); return Promise.resolve(new Response(JSON.stringify(pages[seen.length - 1]))); };
    assert.deepEqual(await dropbox.list('t'), [
        { path: '/vrijloon-backup.json', created: '2026-12-23T12:00:00Z', current: true, dayPath: '/geschiedenis/2026-12-23.json' },
        { path: '/geschiedenis/2026-10-30.json', created: '2026-10-30T10:00:00Z', current: false, dayPath: '/geschiedenis/2026-10-30.json' }
    ]);
    assert.deepEqual(seen, [['list_folder', { path: '', recursive: true }], ['list_folder/continue', { cursor: 'c' }]]);
    respond(401, { error_summary: 'missing_scope/..' }); await assert.rejects(dropbox.list('t'), kind('permission'));
});

test('the versions of a file come from all pages', async () => {
    const pages = [
        { entries: [{ rev: 'c3', client_modified: '2026-12-23T12:00:00Z' }, { rev: 'b2', client_modified: '2026-12-23T11:00:00Z' }], has_more: true },
        { entries: [{ rev: 'a1', client_modified: '2026-12-23T10:00:00Z' }], has_more: false }
    ], seen = [];
    globalThis.fetch = (url, options) => { seen.push([url.split('/files/')[1], JSON.parse(options.body)]); return Promise.resolve(new Response(JSON.stringify(pages[seen.length - 1]))); };
    assert.deepEqual(await dropbox.versions('t', '/geschiedenis/2026-12-23.json'), [
        { path: 'rev:c3', created: '2026-12-23T12:00:00Z' }, { path: 'rev:b2', created: '2026-12-23T11:00:00Z' }, { path: 'rev:a1', created: '2026-12-23T10:00:00Z' }
    ]);
    assert.deepEqual(seen, [['list_revisions', { path: '/geschiedenis/2026-12-23.json', limit: 100 }], ['list_revisions', { path: '/geschiedenis/2026-12-23.json', limit: 100, before_rev: 'b2' }]]);
});
