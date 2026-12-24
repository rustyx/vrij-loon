const test = require('node:test'), assert = require('node:assert');

globalThis.window = globalThis;
require('../src/js/sync-file.js');
const api = globalThis.VrijLoonSync;
const bytes = t => new TextEncoder().encode(t), text = b => new TextDecoder().decode(b);
const NOW = '2026-12-23T12:00:00.000Z';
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

test('there is one copy a day, by the user\'s clock', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'Europe/Amsterdam';
    try {
        assert.equal(api.copyName('2026-12-23T23:30:05.123Z'), '2026-12-24.json');
    } finally {
        if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
    }
});

test('the list is newest first, and a copy that is the current backup is not in it twice', () => {
    const current = { path: 'c', created: '2026-12-23T12:00:00Z', current: true }, old = { path: 'o', created: '2026-10-30T10:00:00Z', current: false },
        same = { path: 's', created: '2026-12-23T12:00:00.000Z', current: false };
    assert.deepEqual(api.arrangeBackups([old, same, current]), [{ ...current, dayPath: 's' }, { ...old, dayPath: 'o' }]);
    assert.deepEqual(api.arrangeBackups([old, current]), [{ ...current, dayPath: null }, { ...old, dayPath: 'o' }]);
    assert.deepEqual(api.arrangeBackups([]), []);
});
