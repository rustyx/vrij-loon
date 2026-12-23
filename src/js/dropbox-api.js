// Encryption of the backup and the calls to Dropbox. Has no part in the page, see test/dropbox-api.test.js.
;(function(window) {
    "use strict";

    // The user sees these names in Dropbox
    var BACKUP_PATH = '/vrijloon-backup.json',
        HISTORY_FOLDER = '/geschiedenis/',
        FORMAT = 'vrij-loon-backup',
        VERSION = 1,
        ITERATIONS = 600000,
        subtle = window.crypto && window.crypto.subtle;

    // kind: 'signin', 'permission', 'conflict', 'network', 'password', 'file' or 'dropbox'. The user sees the message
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
        if(!header || header.format !== FORMAT) throw failure('file', 'Het bestand in Dropbox is geen backup van Vrij Loon');
        if(header.version !== VERSION) throw failure('file', 'De backup in Dropbox is gemaakt met een nieuwere versie van Vrij Loon');
        if(typeof header.salt != 'string' || typeof header.iv != 'string' || typeof header.data != 'string' || isNaN(Date.parse(header.created)) ||
                !(header.iterations >= 100000 && header.iterations <= 10000000)) {
            throw failure('file', 'De backup in Dropbox is beschadigd');
        }
        return header;
    }

    function decrypt(header, key) {
        var iv, data;
        try {
            iv = fromBase64(header.iv);
            data = fromBase64(header.data);
        } catch (e) {
            return Promise.reject(failure('file', 'De backup in Dropbox is beschadigd'));
        }
        return subtle.decrypt({ name: 'AES-GCM', iv: iv, additionalData: authenticatedHeader(header) }, key.cryptoKey, data).then(function(bytes) {
            return new Uint8Array(bytes);
        }, function() {
            throw failure('password', 'Dit is niet het wachtwoord van deze backup');
        });
    }

    function createSignIn() {
        var verifier = base64url(randomBytes(48));
        return sha256(verifier).then(function(challenge) {
            return { verifier: verifier, challenge: challenge, state: base64url(randomBytes(16)) };
        });
    }

    function request(url, options) {
        return window.fetch(url, options).catch(function() {
            throw failure('network', 'Dropbox is niet bereikbaar');
        });
    }

    // Throws the failure for an answer that is not ok. replacing: any 409 means that the file in Dropbox has changed
    function throwFailure(response, replacing) {
        return response.text().then(function(text) {
            var reason = text;
            try {
                reason = JSON.parse(text).error_summary || text;
            } catch (e) { /* not JSON, as with a 400 */ }
            reason = String(reason).substr(0, 200);

            if(response.status == 401 && /^missing_scope/.test(reason)) throw failure('permission', 'Vrij Loon heeft nog een toestemming van Dropbox nodig');
            if(response.status == 401) throw failure('signin', 'De aanmelding bij Dropbox is verlopen');
            if(response.status == 409 && /insufficient_space/.test(reason)) throw failure('dropbox', 'Uw Dropbox is vol');
            if(response.status == 409 && replacing && !/no_write_permission/.test(reason)) throw failure('conflict', 'De backup in Dropbox is intussen veranderd');
            throw failure('dropbox', 'Dropbox gaf een fout (' + response.status + '): ' + reason);
        });
    }

    function sendFile(token, text, created, target) {
        return request('https://content.dropboxapi.com/2/files/upload', {
            method: 'POST',
            headers: {
                'Authorization': 'Bearer ' + token,
                'Content-Type': 'application/octet-stream',
                'Dropbox-API-Arg': JSON.stringify(Object.assign({
                    autorename: false,
                    mute: true,
                    client_modified: created.replace(/\.\d+Z$/, 'Z') // Dropbox takes whole seconds only
                }, target))
            },
            body: text
        });
    }

    function requestList(token, route, args) {
        return request('https://api.dropboxapi.com/2/files/' + route, {
            method: 'POST',
            cache: 'no-store',
            headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify(args)
        }).then(function(response) {
            return response.ok ? response.json() : throwFailure(response);
        });
    }

    // One copy for each day by the user's clock
    function copyName(created) {
        var d = new Date(created);
        function pad(number) { return ('0' + number).slice(-2); }
        return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-') + '.json';
    }

    var client = {
        signInUrl: function(appKey, redirectUri, signIn) {
            return 'https://www.dropbox.com/oauth2/authorize?' + new URLSearchParams({
                client_id: appKey,
                response_type: 'code',
                redirect_uri: redirectUri,
                code_challenge: signIn.challenge,
                code_challenge_method: 'S256',
                token_access_type: 'online',
                scope: 'files.metadata.read files.content.read files.content.write',
                state: signIn.state
            });
        },
        exchangeCode: function(appKey, redirectUri, code, verifier) {
            return request('https://api.dropboxapi.com/oauth2/token', {
                method: 'POST',
                body: new URLSearchParams({ grant_type: 'authorization_code', code: code, code_verifier: verifier, client_id: appKey, redirect_uri: redirectUri })
            }).then(function(response) {
                return response.ok ? response.json() : throwFailure(response);
            }).then(function(answer) {
                if(!answer.access_token || !(answer.expires_in > 0)) throw failure('dropbox', 'Dropbox gaf een onverwacht antwoord op de aanmelding');
                return { token: answer.access_token, expiresIn: answer.expires_in };
            });
        },
        // The current backup unless a path is given, which can be that of a version; null if there is no such file
        download: function(token, path) {
            return request('https://content.dropboxapi.com/2/files/download', {
                method: 'POST',
                cache: 'no-store',
                headers: { 'Authorization': 'Bearer ' + token, 'Dropbox-API-Arg': JSON.stringify({ path: path || BACKUP_PATH }) }
            }).then(function(response) {
                if(response.status == 409) {
                    return response.clone().text().then(function(text) {
                        return /path\/not_found/.test(text) ? null : throwFailure(response);
                    });
                }
                if(!response.ok) return throwFailure(response);

                return response.text().then(function(text) {
                    var rev = JSON.parse(response.headers.get('Dropbox-API-Result') || '{}').rev;
                    if(!rev) throw failure('dropbox', 'Dropbox gaf geen versienummer van de backup');
                    return { text: text, rev: rev };
                });
            });
        },
        // Replaces only the version rev; without one there must be no backup yet
        upload: function(token, text, created, rev) {
            return sendFile(token, text, created, {
                path: BACKUP_PATH,
                mode: rev ? { '.tag': 'update', update: rev } : 'add',
                strict_conflict: true
            }).then(function(response) {
                return response.ok ? response.json() : throwFailure(response, true);
            }).then(function(answer) {
                if(!answer.rev) throw failure('dropbox', 'Dropbox gaf geen versienummer van de backup');
                return answer.rev;
            });
        },
        // Replaces an earlier copy of the same day
        saveCopy: function(token, text, created) {
            return sendFile(token, text, created, { path: HISTORY_FOLDER + copyName(created), mode: 'overwrite' }).then(function(response) {
                if(!response.ok) return throwFailure(response);
            });
        },
        // The current backup and the copies, newest first: { path, created, current, dayPath }.
        // dayPath is the copy of the day, whose versions are the other backups of that day
        list: function(token) {
            var files = [];

            function collect(answer) {
                files = files.concat(answer.entries);
                return answer.has_more ? requestList(token, 'list_folder/continue', { cursor: answer.cursor }).then(collect) : files;
            }
            return requestList(token, 'list_folder', { path: '', recursive: true }).then(collect).then(function() {
                var backups = files.filter(function(file) {
                        return file['.tag'] == 'file' && (file.path_lower == BACKUP_PATH ||
                            file.path_lower.indexOf(HISTORY_FOLDER) === 0 && /^\d{4}-\d\d-\d\d\.json$/.test(file.path_lower.substr(HISTORY_FOLDER.length)));
                    }).map(function(file) {
                        var current = file.path_lower == BACKUP_PATH;
                        return {
                            path: file.path_lower,
                            created: file.client_modified,
                            current: current,
                            dayPath: current ? null : file.path_lower
                        };
                    }),
                    current = backups.filter(function(backup) { return backup.current; })[0];

                return backups.filter(function(backup) {
                    // The current backup is usually the same as one of the copies
                    if(!current || backup.current || backup.created != current.created) return true;
                    current.dayPath = backup.dayPath;
                    return false;
                }).sort(function(a, b) {
                    return new Date(b.created) - new Date(a.created) || b.current - a.current;
                });
            });
        },
        // All that Dropbox still has of the file, newest first: { path, created }
        versions: function(token, path) {
            var versions = [];

            function collect(answer) {
                versions = versions.concat(answer.entries);
                return answer.has_more && answer.entries.length ? next(versions[versions.length - 1].rev) : versions;
            }
            function next(beforeRev) {
                return requestList(token, 'list_revisions', Object.assign({ path: path, limit: 100 }, beforeRev && { before_rev: beforeRev })).then(collect);
            }
            return next().then(function() {
                return versions.map(function(version) { return { path: 'rev:' + version.rev, created: version.client_modified }; });
            });
        },
        revoke: function(token) {
            return request('https://api.dropboxapi.com/2/auth/token/revoke', { method: 'POST', headers: { 'Authorization': 'Bearer ' + token } });
        }
    };

    window.VrijLoonDropboxApi = {
        supported: !!subtle,
        failure: failure,
        sha256: sha256,
        deriveKey: deriveKey,
        encrypt: encrypt,
        readHeader: readHeader,
        decrypt: decrypt,
        createSignIn: createSignIn,
        client: client
    };
}(window));
