const test = require('node:test'), assert = require('node:assert');

globalThis.window = globalThis;
for (const name of ['file', 'redirect', 'onedrive']) require(`../src/js/sync-${name}.js`);
const URI = 'https://a.example/x/', ID = '01234567-89ab-cdef-0123-456789abcdef', ROOT = '/v1.0/me/drive/special/approot';
const service = () => VrijLoonSync.services.onedrive({ clientId: ID, redirectUri: URI });
const kind = k => e => { assert.equal(e.kind, k, e.message); return true; };
const header = created => JSON.stringify({ format: 'vrij-loon-backup', version: 1, created, salt: 's', iterations: 600000, iv: 'i', data: 'd' });

// A small OneDrive with the files by path. ignoreMatch: as if If-Match does nothing; fail(url, method) can answer in its place
function drive() {
    const d = { files: new Map(), root: false, folder: false, fail: () => null, calls: [], n: 0, now: '2026-12-23T12:00:00Z' };
    globalThis.fetch = async (address, options = {}) => {
        const url = new URL(address), method = options.method || 'GET', path = decodeURIComponent(url.pathname), json = (body, status = 200) => new Response(JSON.stringify(body), { status });
        const error = (status, code) => json({ error: { code, message: code } }, status);
        d.calls.push(method + ' ' + path.replace(ROOT, ''));
        if (url.host === 'download.example') { assert.equal(options.headers, undefined); return new Response(d.files.get(path.slice(1)).text); }
        assert.equal(options.headers.Authorization, 'Bearer t');
        const failed = d.fail(url, method); if (failed) return error(...failed);
        if (path === ROOT) { d.root = true; return json({ name: 'Vrij Loon' }); }
        if (!d.root) return error(404, 'itemNotFound');
        if (method === 'POST') { assert.equal(path, ROOT + '/children'); if (d.folder) return error(409, 'nameAlreadyExists'); assert.equal(JSON.parse(options.body).name, 'geschiedenis'); d.folder = true; return json({}, 201); }
        const [, name, rest] = path.match(/approot:\/(.*?)(?::(\/.*))?$/), file = d.files.get(name);
        const item = (name, f) => ({ name: name.split('/').pop(), file: {}, cTag: f.cTag, eTag: 'e' + f.cTag, lastModifiedDateTime: f.at, '@microsoft.graph.downloadUrl': 'https://download.example/' + encodeURIComponent(name) });
        if (method === 'PUT') {
            assert.equal(rest, '/content');
            if (name.includes('/') && !d.folder) return error(404, 'itemNotFound');
            if (file && url.searchParams.get('@microsoft.graph.conflictBehavior') === 'fail') return error(409, 'nameAlreadyExists');
            d.before?.(); const match = options.headers['If-Match']; if (match && match !== 'e' + d.files.get(name)?.cTag) return error(412, 'preconditionFailed');
            d.files.set(name, { text: options.body, cTag: 'c' + ++d.n, at: d.now });
            return json(item(name, d.files.get(name)));
        }
        if (rest === '/children') {
            if (!d.folder) return error(404, 'itemNotFound');
            const all = [...d.files].filter(([n]) => n.startsWith(name + '/')).map(([n, f]) => item(n, f)), from = +(url.searchParams.get('from') || 0);
            return json({ value: all.slice(from, from + 2), '@odata.nextLink': from + 2 < all.length ? `https://graph.microsoft.com${ROOT}:/geschiedenis:/children?from=${from + 2}` : undefined });
        }
        return file ? json(item(name, file)) : error(404, 'itemNotFound');
    };
    return d;
}

test('an upload replaces only the version that is known', async () => {
    const d = drive(), s = service(), rev = await s.upload('t', 'one', '', null);
    assert.deepEqual(await s.download('t'), { text: 'one', rev });
    const next = await s.upload('t', 'two', '', rev);
    assert.notEqual(next, rev);
    await assert.rejects(s.upload('t', 'x', '', rev), kind('conflict'));
    await assert.rejects(s.upload('t', 'x', '', null), kind('conflict'));
    // Another browser saves between the look and the upload
    d.before = () => { d.before = null; d.files.set('vrijloon-backup.json', { text: 'other', cTag: 'z', at: d.now }); };
    await assert.rejects(s.upload('t', 'x', '', next), kind('conflict'));
    assert.equal(d.files.get('vrijloon-backup.json').text, 'other');
    d.files.clear();
    await assert.rejects(s.upload('t', 'x', '', next), kind('conflict'));
    assert.equal(await s.download('t'), null);
});

test('the first backup waits until Microsoft has set up a OneDrive that was never used', async () => {
    const wait = globalThis.setTimeout, waits = []; globalThis.setTimeout = (f, ms) => { waits.push(ms); setImmediate(f); };
    try {
        const d = drive(), s = service(); let busy = 3;
        d.fail = (url, method) => url.pathname === ROOT && busy-- > 0 ? [503, 'serviceNotAvailable'] : null;
        const rev = await s.upload('t', 'one', '', null);
        assert.deepEqual(await s.download('t'), { text: 'one', rev });
        assert.deepEqual(waits, [5000, 5000, 5000]);
        // Once there is a backup, a failure is told at once
        d.fail = (url, method) => method === 'PUT' ? [503, 'serviceNotAvailable'] : null;
        await assert.rejects(s.upload('t', 'two', '', rev), e => kind('service')(e) && /503/.test(e.message));
        assert.equal(waits.length, 3);

        const never = drive(); never.fail = url => url.pathname === ROOT ? [503, 'serviceNotAvailable'] : null;
        await assert.rejects(service().upload('t', 'x', '', null), e => kind('service')(e) && /klaarmaken/.test(e.message));
        assert.equal(never.calls.filter(c => c === 'GET ').length, 10);
        // Other failures are not waited for
        waits.length = 0; drive().fail = url => url.pathname === ROOT ? [401, 'x'] : null;
        await assert.rejects(service().upload('t', 'x', '', null), kind('signin'));
        assert.equal(waits.length, 0);
    } finally { globalThis.setTimeout = wait; }
});

test('each earlier backup is a file of its own, in a folder that is made once', async () => {
    const tz = process.env.TZ; process.env.TZ = 'Europe/Amsterdam';
    try {
        const d = drive(), s = service(); d.root = true;
        await s.saveCopy('t', 'one', '2026-12-23T23:30:05.123Z');
        await s.saveCopy('t', 'two', '2026-12-23T23:31:05.123Z');
        assert.deepEqual([...d.files.keys()], ['geschiedenis/2026-12-24 00.30.05.json', 'geschiedenis/2026-12-24 00.31.05.json']);
        assert.equal(d.calls.filter(c => c.startsWith('POST')).length, 1);
        assert.equal((await s.download('t', 'geschiedenis/2026-12-24 00.30.05.json')).text, 'one');
    } finally {
        if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
    }
});

test('the list has the last backup of each day, and the others of that day can be shown', async () => {
    const d = drive(), s = service();
    assert.deepEqual(await s.list('t'), []);
    d.root = true;
    const save = async created => { d.now = created.replace('.500Z', 'Z').replace(/:00Z$/, ':01Z'); await s.saveCopy('t', header(created), created); };
    for (const created of ['2026-10-30T12:00:00.500Z', '2026-12-23T10:00:00.500Z', '2026-12-23T11:00:00.500Z', '2026-12-23T12:00:00.500Z']) await save(created);
    await s.upload('t', header('2026-12-23T12:00:00.500Z'), '', null);
    d.files.set('geschiedenis/notitie.txt', { text: '', cTag: 'n', at: d.now });
    const list = await s.list('t');
    assert.deepEqual(list.map(b => [b.created, b.current]), [['2026-12-23T12:00:00.500Z', true], ['2026-10-30T12:00:01Z', false]]);
    const versions = await s.versions('t', list[0].dayPath);
    // The current backup is among them under the same time, by which it is left out
    assert.deepEqual(versions.map(v => v.created), ['2026-12-23T12:00:00.500Z', '2026-12-23T11:00:01Z', '2026-12-23T10:00:01Z']);
    assert.equal((await s.versions('t', list[1].dayPath)).length, 1);
});

test('failures at OneDrive get the right kind', async () => {
    const d = drive();
    for (const [status, code, expected, message] of [[401, 'InvalidAuthenticationToken', 'signin', /verlopen/], [507, 'x', 'service', /vol/], [403, 'accessDenied', 'service', /403.*accessDenied/], [503, 'x', 'service', /503/]]) {
        d.fail = () => [status, code];
        await assert.rejects(service().list('t'), e => kind(expected)(e) && assert.match(e.message, message) === undefined);
        await assert.rejects(service().saveCopy('t', 'x', d.now), kind(expected));
    }
    globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch')); await assert.rejects(service().list('t'), kind('network'));
});

test('the sign-in asks for the app\'s own folder only, and is refreshed without the user or a secret', async () => {
    const kept = new Map(), left = await new Promise(resolve => {
        globalThis.sessionStorage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) };
        globalThis.location = { assign: resolve }; service().signIn();
    }), url = new URL(left), p = url.searchParams;
    assert.equal(url.origin + url.pathname, 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize');
    assert.deepEqual([p.get('client_id'), p.get('scope'), p.get('redirect_uri'), p.get('code_challenge_method'), p.get('prompt')], [ID, 'Files.ReadWrite.AppFolder offline_access', URI, 'S256', 'select_account']);
    globalThis.history = { replaceState: (a, b, path) => { globalThis.location = { pathname: path, search: '' }; } };
    let body, answer = [200, { access_token: 'a', expires_in: 3600, refresh_token: 'r' }];
    globalThis.fetch = async (u, o) => { assert.equal(u, 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token'); body = Object.fromEntries(o.body); return new Response(JSON.stringify(answer[1]), { status: answer[0] }); };

    // The return from another service is not for this one
    globalThis.location = { pathname: '/x/', search: '?state=dropbox.x&code=c' };
    assert.equal(await service().completeSignIn(), null);
    globalThis.location = { pathname: '/x/', search: '?' + new URLSearchParams({ state: p.get('state'), code: 'c' }) };
    const access = { token: 'a', expiresIn: 3600, refreshToken: 'r', scope: undefined };
    assert.deepEqual(await service().completeSignIn(), access);
    assert.deepEqual([body.grant_type, body.code, body.redirect_uri, body.client_secret], ['authorization_code', 'c', URI, undefined]);
    assert.deepEqual(await service().refresh('old'), access);
    assert.deepEqual([body.grant_type, body.refresh_token, body.client_secret], ['refresh_token', 'old', undefined]);
    for (const [status, reply, expected] of [[400, { error: 'invalid_grant' }, 'signin'], [400, { error: 'x', error_description: 'y' }, 'service'], [200, {}, 'service']]) {
        answer = [status, reply]; await assert.rejects(service().refresh('old'), kind(expected));
    }
});

test('wrong settings are refused', () => {
    for (const config of [null, {}, { clientId: 'x', redirectUri: URI }, { clientId: ID, redirectUri: 'https://a.example/x' }]) assert.throws(() => VrijLoonSync.services.onedrive(config), /^Error: onedrive\./);
});
