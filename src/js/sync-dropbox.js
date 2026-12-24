// The backup in the user's own Dropbox, in the folder of the app.
//
// Every service has a name, the name of its account, versionsKept (how long, in ms) and staysOnPage (whether signIn does not
// leave the page, so that an expired sign-in can be renewed along with a change). And the same functions:
//   available()                          whether it can be used at this address
//   prepare()                            called when the user will probably sign in soon
//   signIn(account)                      resolves to { token, expiresIn, account }; Dropbox leaves the page instead
//   completeSignIn()                     the same after a return to the page, or null if the user did not just sign in
//   download(token, path, rev)           { text, rev }, or null if there is no such file. Without a path the current backup;
//                                        rev is then the version this browser knows, if any
//   upload(token, text, created, rev)    replaces only the version rev of the current backup and resolves to the new one;
//                                        without a rev there must be no backup yet
//   saveCopy(token, text, created)       the copy of the day; replaces an earlier one, which becomes a version of it
//   list(token)                          see arrangeBackups in sync-file.js
//   versions(token, path)                the versions of a copy that can still be downloaded, newest first: { path, created }.
//                                        The copy itself may be among them
//   revoke(token)
;(function(window) {
    "use strict";

    var sync = window.VrijLoonSync,
        failure = sync.failure,
        SIGN_IN = 'vrij-loon.dropbox.sign-in',
        BACKUP_PATH = '/' + sync.BACKUP_NAME,
        HISTORY_PATH = '/' + sync.HISTORY_FOLDER + '/';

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
            if(response.status == 409 && /insufficient_space/.test(reason)) throw failure('service', 'Uw Dropbox is vol');
            if(response.status == 409 && replacing && !/no_write_permission/.test(reason)) throw failure('conflict', 'De backup in Dropbox is intussen veranderd');
            throw failure('service', 'Dropbox gaf een fout (' + response.status + '): ' + reason);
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

    // config: appKey of the app at Dropbox, and redirectUri, the address of the page that is registered there
    sync.services.dropbox = function(config) {
        if(!config || !/^[a-z0-9]+$/.test(config.appKey)) throw new Error('dropbox.appKey is geen app key van Dropbox');
        if(!/^(https:\/\/[^\/]+|http:\/\/localhost(:\d+)?)\/([^?#]*\/)?$/.test(config.redirectUri)) {
            throw new Error('dropbox.redirectUri is geen https-adres dat eindigt op een /');
        }

        function signInUrl(attempt, challenge) {
            return 'https://www.dropbox.com/oauth2/authorize?' + new URLSearchParams({
                client_id: config.appKey,
                response_type: 'code',
                redirect_uri: config.redirectUri,
                code_challenge: challenge,
                code_challenge_method: 'S256',
                token_access_type: 'online',
                scope: 'files.metadata.read files.content.read files.content.write',
                state: attempt.state
            });
        }

        function exchangeCode(code, verifier) {
            return request('https://api.dropboxapi.com/oauth2/token', {
                method: 'POST',
                body: new URLSearchParams({ grant_type: 'authorization_code', code: code, code_verifier: verifier, client_id: config.appKey, redirect_uri: config.redirectUri })
            }).then(function(response) {
                return response.ok ? response.json() : throwFailure(response);
            }).then(function(answer) {
                if(!answer.access_token || !(answer.expires_in > 0)) throw failure('service', 'Dropbox gaf een onverwacht antwoord op de aanmelding');
                return { token: answer.access_token, expiresIn: answer.expires_in };
            });
        }

        return {
            name: 'Dropbox',
            account: 'Dropbox-account',
            staysOnPage: false,
            versionsKept: 30 * 24 * 60 * 60 * 1000, // on the smaller plans

            // Dropbox returns only to that address, and another address has data of its own
            available: function() {
                return window.location.href.indexOf(config.redirectUri) === 0;
            },
            prepare: function() {},
            signIn: function() {
                var attempt = { verifier: sync.randomText(48), state: sync.randomText(16) };
                return sync.sha256(attempt.verifier).then(function(challenge) {
                    window.sessionStorage.setItem(SIGN_IN, JSON.stringify(attempt));
                    window.location.assign(signInUrl(attempt, challenge));
                    return new Promise(function() {});
                });
            },
            completeSignIn: function() {
                var answer = new URLSearchParams(window.location.search), attempt;
                if(!answer.has('state') || !(answer.has('code') || answer.has('error'))) return Promise.resolve(null);

                window.history.replaceState(null, '', window.location.pathname);
                attempt = JSON.parse(window.sessionStorage.getItem(SIGN_IN));
                window.sessionStorage.removeItem(SIGN_IN);

                return Promise.resolve().then(function() {
                    if(!attempt || attempt.state !== answer.get('state')) throw failure('service', 'De aanmelding is niet in dit tabblad begonnen. Probeer het opnieuw.');
                    if(answer.get('error') == 'access_denied') throw failure('service', 'U hebt geen toestemming gegeven.');
                    if(!answer.has('code')) throw failure('service', answer.get('error_description') || answer.get('error'));

                    return exchangeCode(answer.get('code'), attempt.verifier);
                });
            },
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
                        if(!rev) throw failure('service', 'Dropbox gaf geen versienummer van de backup');
                        return { text: text, rev: rev };
                    });
                });
            },
            upload: function(token, text, created, rev) {
                return sendFile(token, text, created, {
                    path: BACKUP_PATH,
                    mode: rev ? { '.tag': 'update', update: rev } : 'add',
                    strict_conflict: true
                }).then(function(response) {
                    return response.ok ? response.json() : throwFailure(response, true);
                }).then(function(answer) {
                    if(!answer.rev) throw failure('service', 'Dropbox gaf geen versienummer van de backup');
                    return answer.rev;
                });
            },
            saveCopy: function(token, text, created) {
                return sendFile(token, text, created, { path: HISTORY_PATH + sync.copyName(created), mode: 'overwrite' }).then(function(response) {
                    if(!response.ok) return throwFailure(response);
                });
            },
            list: function(token) {
                var files = [];

                function collect(answer) {
                    files = files.concat(answer.entries);
                    return answer.has_more ? requestList(token, 'list_folder/continue', { cursor: answer.cursor }).then(collect) : files;
                }
                return requestList(token, 'list_folder', { path: '', recursive: true }).then(collect).then(function() {
                    return sync.arrangeBackups(files.filter(function(file) {
                        return file['.tag'] == 'file' && (file.path_lower == BACKUP_PATH ||
                            file.path_lower.indexOf(HISTORY_PATH) === 0 && sync.isCopyName(file.path_lower.substr(HISTORY_PATH.length)));
                    }).map(function(file) {
                        return { path: file.path_lower, created: file.client_modified, current: file.path_lower == BACKUP_PATH };
                    }));
                });
            },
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
    };
}(window));
