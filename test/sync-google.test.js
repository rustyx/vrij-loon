const test = require('node:test'), assert = require('node:assert');

globalThis.window = globalThis;
for (const name of ['file', 'redirect', 'google']) require(`../src/js/sync-${name}.js`);
const SCOPE = 'https://www.googleapis.com/auth/drive.file', ID = '1-a.apps.googleusercontent.com', NOW = '2026-12-23T12:00:00.000Z', FOLDER = 'application/vnd.google-apps.folder';
const URI = 'https://a.example/x/', service = () => VrijLoonSync.services.google({ clientId: ID, redirectUri: URI, tokenUrl: 'google-token.php' });
const kind = k => e => { assert.equal(e.kind, k, e.message); return true; };
const error = (reason, message) => ({ error: { message, errors: [{ reason }] } });

// A small Drive. hidden: files that the list does not have yet; fail(url, options) can answer in its place
function drive(files = []) {
    const d = { files, hidden: new Set(), fail: () => null, sent: [], pageSize: 2, n: 0 };
    globalThis.fetch = async (address, options = {}) => {
        const url = new URL(address), path = url.pathname, method = options.method || 'GET', p = url.searchParams, [, id, , revision] = path.split('/files/')[1]?.match(/^([^/]+)(\/revisions(?:\/(.+))?)?$/) || [];
        const json = (body, status = 200) => new Response(JSON.stringify(body), { status }), file = d.files.find(f => f.id === id);
        assert.equal(options.headers.Authorization, 'Bearer t');
        const failed = d.fail(url, method); if (failed) return json(failed[1], failed[0]);
        if (method !== 'GET') {
            let metadata, text;
            if (path.startsWith('/upload/')) {
                const boundary = options.headers['Content-Type'].match(/^multipart\/related; boundary=(\S+)$/)[1], parts = options.body.split('--' + boundary);
                assert.equal(parts.length, 4); assert.equal(parts[3], '--\r\n');
                [metadata, text] = parts.slice(1, 3).map(part => part.slice(part.indexOf('\r\n\r\n') + 4, -2)); metadata = JSON.parse(metadata);
            } else metadata = JSON.parse(options.body);
            const target = file || { id: 'f' + ++d.n, createdTime: new Date(1e12 + d.n).toISOString(), revisions: [] };
            if (!file) d.files.push(target);
            Object.assign(target, metadata);
            if (text !== undefined) { target.headRevisionId = 'r' + ++d.n; target.text = text; target.revisions.push({ id: target.headRevisionId, modifiedTime: metadata.modifiedTime, keepForever: p.get('keepRevisionForever') === 'true', text }); }
            d.sent.push([method, target.name, p.get('keepRevisionForever')]);
            return json({ id: target.id, headRevisionId: target.headRevisionId });
        }
        if (path === '/drive/v3/files') {
            assert.equal(p.get('q'), "trashed=false and 'me' in owners");
            const all = d.files.filter(f => !f.trashed && !d.hidden.has(f.id)), from = +(p.get('pageToken') || 0);
            return json({ files: all.slice(from, from + d.pageSize), nextPageToken: from + d.pageSize < all.length ? String(from + d.pageSize) : undefined });
        }
        if (!file) return json(error('notFound', 'File not found'), 404);
        if (path.endsWith('/revisions')) return json({ revisions: file.revisions });
        if (p.get('alt') === 'media') return new Response(revision ? file.revisions.find(r => r.id === revision).text : file.text);
        return json(file);
    };
    return d;
}

test('the first backup makes a folder that the user sees, and later ones replace the file', async () => {
    const d = drive(), s = service(), rev = await s.upload('t', 'one', NOW, null);
    await s.saveCopy('t', 'one', NOW);
    const [folder, backup, history, copy] = d.files;
    assert.deepEqual([folder.name, folder.mimeType, folder.parents], ['Vrij Loon', FOLDER, undefined]);
    assert.deepEqual([backup.name, backup.parents, backup.modifiedTime, backup.text], ['vrijloon-backup.json', [folder.id], NOW, 'one']);
    assert.deepEqual([history.name, history.parents, copy.name, copy.parents], ['geschiedenis', [folder.id], '2026-12-23.json', [history.id]]);

    const next = await s.upload('t', 'two', NOW, rev);
    await s.saveCopy('t', 'two', NOW);
    assert.notEqual(next, rev);
    assert.equal(d.files.length, 4);
    assert.deepEqual(await s.download('t', null, next), { text: 'two', rev: next });
    // Only the copies need versions that can be downloaded
    assert.deepEqual(d.sent.filter(x => x[2]).map(x => x[2]), ['false', 'true', 'false', 'true']);
});

test('files that the list does not have yet are not made twice', async () => {
    const d = drive(), s = service(), hide = () => d.files.forEach(f => d.hidden.add(f.id));
    const rev = await s.upload('t', 'one', NOW, null); hide();
    await s.saveCopy('t', 'one', NOW); hide();
    await s.saveCopy('t', 'one', NOW);
    assert.equal(d.files.length, 4);
    // After a reload only the known version is left to go by
    assert.equal((await service().download('t', null, rev)).rev, rev);
    // What the user has thrown away is not used
    d.files.forEach(f => { f.trashed = true; });
    assert.equal(await s.download('t', null, rev), null);
    d.files.length = 0;
    assert.equal(await s.download('t', null, rev), null);
});

test('an upload replaces only the version that is known', async () => {
    const d = drive(), rev = await service().upload('t', 'one', NOW, null);
    await assert.rejects(service().upload('t', 'x', NOW, null), kind('conflict'));
    await service().upload('t', 'two', NOW, rev);
    await assert.rejects(service().upload('t', 'x', NOW, rev), kind('conflict'));
    assert.equal(d.files[1].text, 'two');
    d.files.length = 0;
    await assert.rejects(service().upload('t', 'x', NOW, rev), kind('conflict'));
});

test('two backups with the same name: every browser uses the oldest', async () => {
    const f = (id, createdTime) => ({ id, name: 'vrijloon-backup.json', createdTime, modifiedTime: createdTime, headRevisionId: 'h', text: id, revisions: [] });
    drive([f('new', '2026-12-23T12:00:00Z'), f('old', '2026-12-23T11:00:00Z')]);
    assert.deepEqual(await service().download('t', null, 'new/h'), { text: 'old', rev: 'old/h' });
    assert.deepEqual(await service().list('t'), [{ path: 'old', created: '2026-12-23T11:00:00Z', current: true, dayPath: null }]);
});

test('the list has the backup and the copies, and the other versions of a day can be downloaded', async () => {
    const d = drive(), s = service();
    for (const [text, time] of [['one', '10:00'], ['two', '11:00'], ['three', '12:00']]) await s.saveCopy('t', text, `2026-12-23T${time}:00.000Z`);
    await s.saveCopy('t', 'old', '2026-10-30T12:00:00.000Z');
    await s.upload('t', 'three', NOW, null);
    d.files.push({ id: 'x', name: 'notitie.txt', createdTime: NOW, modifiedTime: NOW });
    const list = await s.list('t'), copy = d.files.find(f => f.name === '2026-12-23.json');
    assert.deepEqual(list.map(b => [b.created, b.current]), [[NOW, true], ['2026-10-30T12:00:00.000Z', false]]);
    assert.equal(list[0].dayPath, copy.id);

    copy.revisions[0].keepForever = false; // cannot be downloaded
    const versions = await s.versions('t', list[0].dayPath);
    assert.deepEqual(versions.map(v => v.created), ['2026-12-23T11:00:00.000Z']);
    assert.equal((await s.download('t', versions[0].path)).text, 'two');
    assert.equal((await s.download('t', list[1].path)).text, 'old');
    assert.equal(await s.download('t', 'gone'), null);
});

test('a copy that cannot be kept forever is still saved', async () => {
    const d = drive(), s = service();
    await s.saveCopy('t', 'one', NOW);
    d.fail = url => url.searchParams.get('keepRevisionForever') === 'true' && [403, error('x', 'limit')];
    await s.saveCopy('t', 'two', NOW);
    assert.equal(d.files.find(f => f.name === '2026-12-23.json').text, 'two');
    d.fail = url => url.pathname.startsWith('/upload/') && [500, {}];
    await assert.rejects(s.saveCopy('t', 'three', NOW), kind('service'));
});

test('failures at Google get the right kind', async () => {
    const d = drive(), list = () => service().list('t');
    for (const [status, body, expected, message] of [[401, error('authError', ''), 'signin', /verlopen/], [403, error('insufficientPermissions', ''), 'permission', /toestemming/],
        [403, error('storageQuotaExceeded', ''), 'service', /vol/], [403, error('accessNotConfigured', 'Drive API is off'), 'service', /403.*Drive API is off/], [503, 'x', 'service', /503/], [404, {}, 'service', /404/]]) {
        d.fail = () => [status, body];
        await assert.rejects(list(), e => kind(expected)(e) && assert.match(e.message, message) === undefined);
    }
    globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch')); await assert.rejects(list(), kind('network'));
});

// Signs in at Google, which returns with answer, after which the script answers with status and body
async function signIn(answer, status, body) {
    const kept = new Map(), seen = {}, s = service();
    globalThis.sessionStorage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) };
    globalThis.history = { replaceState: (a, b, path) => { globalThis.location = { pathname: path, search: '' }; } };
    seen.url = new URL(await new Promise(resolve => { globalThis.location = { assign: resolve }; s.signIn(); }));
    globalThis.location = { pathname: '/x/', search: '?' + new URLSearchParams({ state: seen.url.searchParams.get('state'), ...answer }) };
    globalThis.fetch = async (address, options) => { seen.address = address; seen.body = Object.fromEntries(options.body); return new Response(JSON.stringify(body), { status }); };
    seen.access = s.completeSignIn();
    return seen;
}

test('the sign-in asks for the app\'s own files only, for lasting access, and leaves the secret to the script', async () => {
    const { url, address, body, access } = await signIn({ code: 'c' }, 200, { access_token: 't', expires_in: 3599, refresh_token: '1//r', scope: 'openid ' + SCOPE }), p = url.searchParams;
    assert.equal((await access).token, 't'); assert.equal((await access).refreshToken, '1//r');
    assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.deepEqual([p.get('client_id'), p.get('scope'), p.get('redirect_uri'), p.get('access_type'), p.get('prompt'), p.get('code_challenge_method')], [ID, SCOPE, URI, 'offline', 'consent select_account', 'S256']);
    assert.match(p.get('state'), /^google\./);
    const seen = await signIn({ code: 'c' }, 200, {}); await assert.rejects(seen.access, kind('service'));
    assert.equal(seen.address, 'google-token.php');
    assert.deepEqual([seen.body.grant_type, seen.body.code, seen.body.code_verifier.length > 42, seen.body.client_secret], ['authorization_code', 'c', true, undefined]);

    globalThis.fetch = async (address, options) => { assert.deepEqual([address, Object.fromEntries(options.body)], ['google-token.php', { grant_type: 'refresh_token', refresh_token: '1//r' }]); return new Response('{"access_token":"u","expires_in":3599}'); };
    assert.deepEqual(await service().refresh('1//r'), { token: 'u', expiresIn: 3599, refreshToken: undefined, scope: undefined });
});

test('a sign-in without the access that is needed is none', async () => {
    const good = { access_token: 't', expires_in: 1, refresh_token: 'r', scope: SCOPE };
    for (const [answer, status, body, message] of [[{ error: 'access_denied' }, 200, good, /geen toestemming/], [{ code: 'c' }, 200, { ...good, scope: 'openid' }, /geen toestemming gegeven voor Google Drive/],
        [{ code: 'c' }, 200, { ...good, refresh_token: undefined }, /geen blijvende toegang/], [{ code: 'c' }, 401, { error: 'invalid_client', error_description: 'The provided client secret is invalid.' }, /401.*client secret/]]) {
        const { access } = await signIn(answer, status, body);
        await assert.rejects(access, e => kind('service')(e) && assert.match(e.message, message) === undefined);
    }
});

test('wrong settings are refused, among which a script on another website', () => {
    const good = { clientId: ID, redirectUri: URI, tokenUrl: 'google-token.php' };
    for (const config of [null, {}, { ...good, clientId: 'x' }, { ...good, clientId: 'x.apps.googleusercontent.com.evil.example' }, { ...good, redirectUri: undefined }, { ...good, redirectUri: 'http://a.example/x/' },
        { ...good, tokenUrl: undefined }, { ...good, tokenUrl: 'https://b.example/token' }, { ...good, tokenUrl: '//b.example/token' }]) {
        assert.throws(() => VrijLoonSync.services.google(config), /^Error: google\./);
    }
});
