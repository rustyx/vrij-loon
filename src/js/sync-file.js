// The backup file, the same at every service: its encryption, its name and those of the earlier backups.
// Has no part in the page, see test/sync-file.test.js
;(function(window) {
    "use strict";

    var FORMAT = 'vrij-loon-backup',
        VERSION = 1,
        ITERATIONS = 600000,
        subtle = window.crypto && window.crypto.subtle;

    // kind: 'signin', 'popup', 'permission', 'conflict', 'network', 'password', 'file' or 'service'. The user sees the message
    function failure(kind, message) {
        var e = new Error(message);
        e.kind = kind;
        return e;
    }

    function toBase64(bytes) {
        var text = '';
        for(var i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
        return window.btoa(text);
    }

    function fromBase64(text) {
        var raw = window.atob(text), bytes = new Uint8Array(raw.length);
        for(var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        return bytes;
    }

    function base64url(bytes) {
        return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    function randomBytes(count) {
        return window.crypto.getRandomValues(new Uint8Array(count));
    }

    function utf8(text) {
        return new window.TextEncoder().encode(text);
    }

    function sha256(text) {
        return subtle.digest('SHA-256', utf8(text)).then(function(hash) { return base64url(new Uint8Array(hash)); });
    }

    // Makes a new key, or with the header of a file the key of that file.
    // The key cannot be read out of the browser, and the password is not kept.
    function deriveKey(password, header) {
        var salt = header ? header.salt : toBase64(randomBytes(16)),
            iterations = header ? header.iterations : ITERATIONS;

        return subtle.importKey('raw', utf8(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']).then(function(base) {
            return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(salt), iterations: iterations },
                                    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        }).then(function(cryptoKey) {
            return { cryptoKey: cryptoKey, salt: salt, iterations: iterations };
        });
    }

    // Everything in the file but the data itself, which is authenticated along with it
    function authenticatedHeader(header) {
        return utf8(JSON.stringify([header.format, header.version, header.created, header.salt, header.iterations]));
    }

    function encrypt(bytes, key, created) {
        var iv = randomBytes(12),
            header = { format: FORMAT, version: VERSION, created: created, salt: key.salt, iterations: key.iterations };

        return subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: authenticatedHeader(header) }, key.cryptoKey, bytes).then(function(data) {
            header.iv = toBase64(iv);
            header.data = toBase64(new Uint8Array(data));
            return JSON.stringify(header);
        });
    }

    function readHeader(text) {
        var header;
        try {
            header = JSON.parse(text);
        } catch (e) {
            header = null;
        }
        if(!header || header.format !== FORMAT) throw failure('file', 'Het bestand is geen backup van Vrij Loon');
        if(header.version !== VERSION) throw failure('file', 'De backup is gemaakt met een nieuwere versie van Vrij Loon');
        if(typeof header.salt != 'string' || typeof header.iv != 'string' || typeof header.data != 'string' || isNaN(Date.parse(header.created)) ||
                !(header.iterations >= 100000 && header.iterations <= 10000000)) {
            throw failure('file', 'De backup is beschadigd');
        }
        return header;
    }

    function decrypt(header, key) {
        var iv, data;
        try {
            iv = fromBase64(header.iv);
            data = fromBase64(header.data);
        } catch (e) {
            return Promise.reject(failure('file', 'De backup is beschadigd'));
        }
        return subtle.decrypt({ name: 'AES-GCM', iv: iv, additionalData: authenticatedHeader(header) }, key.cryptoKey, data).then(function(bytes) {
            return new Uint8Array(bytes);
        }, function() {
            throw failure('password', 'Dit is niet het wachtwoord van deze backup');
        });
    }

    // One copy for each day by the user's clock
    function copyName(created) {
        var d = new Date(created);
        function pad(number) { return ('0' + number).slice(-2); }
        return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-') + '.json';
    }

    // Services write the same time in different ways
    function isSameTime(a, b) {
        return new Date(a).getTime() === new Date(b).getTime();
    }

    function isCopyName(name) {
        return /^\d{4}-\d\d-\d\d\.json$/.test(name);
    }

    // Makes the list for the user of the current backup and the copies, each { path, created, current }: newest first, with
    // as dayPath the copy of the day, whose versions are the other backups of that day
    function arrangeBackups(backups) {
        var current = backups.filter(function(backup) { return backup.current; })[0],
            // The current backup is usually the same as one of the copies
            same = current && backups.filter(function(backup) { return !backup.current && isSameTime(backup.created, current.created); })[0];

        return backups.filter(function(backup) {
            return backup !== same;
        }).map(function(backup) {
            return Object.assign({}, backup, { dayPath: !backup.current ? backup.path : same ? same.path : null });
        }).sort(function(a, b) {
            return new Date(b.created) - new Date(a.created) || b.current - a.current;
        });
    }

    window.VrijLoonSync = {
        supported: !!subtle,
        // The user sees these names at the service
        BACKUP_NAME: 'vrijloon-backup.json',
        HISTORY_FOLDER: 'geschiedenis',
        copyName: copyName,
        isCopyName: isCopyName,
        isSameTime: isSameTime,
        arrangeBackups: arrangeBackups,
        failure: failure,
        randomText: function(bytes) { return base64url(randomBytes(bytes)); },
        sha256: sha256,
        deriveKey: deriveKey,
        encrypt: encrypt,
        readHeader: readHeader,
        decrypt: decrypt,
        // By the name they have in config.json. Each makes a service from its settings, see sync-dropbox.js
        services: {}
    };
}(window));
