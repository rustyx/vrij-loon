// The backup in the user's own OneDrive, in the folder of the app. The functions are explained in sync-dropbox.js.
//
// The versions that OneDrive keeps of a file are few, and Microsoft does not say whether an app that may only use its own folder
// can read them. So each earlier backup is a file of its own, named after its time by the user's clock.
;(function(window) {
    "use strict";

    var sync = window.VrijLoonSync,
        failure = sync.failure,
        // For personal accounts. Those of organizations mostly need the consent of an administrator
        SIGN_IN = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/',
        SCOPE = 'Files.ReadWrite.AppFolder offline_access',
        FOLDER = 'https://graph.microsoft.com/v1.0/me/drive/special/approot',
        // Microsoft took half a minute to set up a OneDrive that was never used before
        SETUP_TRIES = 10,
        SETUP_WAIT = 5000,
        COPY_NAME = /^(\d{4}-\d\d-\d\d) \d\d\.\d\d\.\d\d\.json$/;

    function copyName(created) {
        var d = new Date(created);
        function pad(number) { return ('0' + number).slice(-2); }
        return sync.copyName(created).replace('.json', ' ' + [d.getHours(), d.getMinutes(), d.getSeconds()].map(pad).join('.') + '.json');
    }
    function dayOf(path) {
        return COPY_NAME.exec(path.split('/').pop())[1];
    }

    function request(url, options) {
        return window.fetch(url, Object.assign({ cache: 'no-store' }, options)).catch(function() {
            throw failure('network', 'OneDrive is niet bereikbaar');
        });
    }

    // Throws the failure for an answer that is not ok
    function throwFailure(response) {
        return response.text().then(function(text) {
            var error = {}, e;
            try {
                error = JSON.parse(text).error || {};
            } catch (ignored) { /* not JSON */ }

            if(response.status == 401) throw failure('signin', 'De aanmelding bij Microsoft is verlopen');
            e = failure('service', response.status == 507 || error.code == 'quotaLimitReached' ? 'Uw OneDrive is vol' :
                'OneDrive gaf een fout (' + response.status + '): ' + String(error.message || text).substr(0, 200));
            e.status = response.status;
            throw e;
        });
    }

    function call(token, url, options) {
        return request(url, Object.assign({}, options, {
            headers: Object.assign({ 'Authorization': 'Bearer ' + token }, options && options.headers)
        })).then(function(response) {
            return response.ok ? response.json() : throwFailure(response);
        });
    }

    // The address of a file or folder in the folder of the app
    function address(path) {
        return FOLDER + ':/' + path.split('/').map(encodeURIComponent).join('/') + ':';
    }

    // Resolves to the properties of the file, or null if there is none
    function getFile(token, path) {
        return call(token, address(path).slice(0, -1)).catch(function(e) {
            if(e.status != 404) throw e;
            return null;
        });
    }
    // The content is at an address of its own, since a browser does not follow the redirect to it
    function readFile(file) {
        return request(file['@microsoft.graph.downloadUrl']).then(function(response) {
            return response.ok ? response.text() : throwFailure(response);
        });
    }

    function sendFile(token, text, path, params, headers) {
        return call(token, address(path) + '/content' + (params || ''), {
            method: 'PUT',
            headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
            body: text
        });
    }

    // The first use of a OneDrive makes Microsoft set it up, and until that is done it answers with 404 or 503
    function whenSetUp(action, tries) {
        return action().catch(function(e) {
            if(e.status != 404 && e.status != 503) throw e;
            if(tries <= 1) throw failure('service', 'Microsoft is uw OneDrive waarschijnlijk nog aan het klaarmaken. Probeer het over een paar minuten opnieuw');

            return new Promise(function(resolve) { window.setTimeout(resolve, SETUP_WAIT); }).then(function() {
                return whenSetUp(action, tries - 1);
            });
        });
    }

    // Asking for the folder of the app creates it. Writing a file in it does not
    function sendFirstFile(token, text) {
        return whenSetUp(function() {
            return call(token, FOLDER).then(function() {
                return sendFile(token, text, sync.BACKUP_NAME, '?@microsoft.graph.conflictBehavior=fail');
            });
        }, SETUP_TRIES);
    }

    // Unlike the eTag, this changes only with the content
    function revOf(file) {
        if(file && !file.cTag) throw failure('service', 'OneDrive gaf geen versienummer van de backup');
        return file ? file.cTag : null;
    }

    // config: clientId of the app at Microsoft, and redirectUri, the address of the page that is registered there
    sync.services.onedrive = function(config) {
        if(!config || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(config.clientId)) {
            throw new Error('onedrive.clientId is geen client-ID van Microsoft');
        }
        var redirect = sync.redirect('onedrive', config), copies = [];

        function requestAccess(grant) {
            return request(SIGN_IN + 'token', {
                method: 'POST',
                body: new URLSearchParams(Object.assign({ client_id: config.clientId, scope: SCOPE }, grant))
            }).then(function(response) {
                return response.json().catch(function() { return {}; }).then(function(answer) {
                    // The user has withdrawn the access, or the 24 hours are over that it can be refreshed
                    if(answer.error == 'invalid_grant' || answer.error == 'interaction_required') throw failure('signin', 'De aanmelding bij Microsoft is verlopen');
                    if(!response.ok) throw failure('service', 'Microsoft gaf een fout (' + response.status + '): ' + String(answer.error_description || answer.error || '').substr(0, 200));
                    if(!answer.access_token || !(answer.expires_in > 0)) throw failure('service', 'Microsoft gaf een onverwacht antwoord op de aanmelding');
                    return { token: answer.access_token, expiresIn: Number(answer.expires_in), refreshToken: answer.refresh_token };
                });
            });
        }

        // All earlier backups, newest first: { path, created }
        function allCopies(token) {
            var files = [];

            function next(url) {
                return call(token, url).then(function(answer) {
                    files = files.concat(answer.value);
                    return answer['@odata.nextLink'] ? next(answer['@odata.nextLink']) : files;
                });
            }
            return next(address(sync.HISTORY_FOLDER) + '/children?$top=200').catch(function(e) {
                if(e.status != 404) throw e;
                return [];
            }).then(function(files) {
                return files.filter(function(file) {
                    return file.file && COPY_NAME.test(file.name);
                }).map(function(file) {
                    return { path: sync.HISTORY_FOLDER + '/' + file.name, created: file.lastModifiedDateTime };
                }).sort(function(a, b) {
                    return new Date(b.created) - new Date(a.created);
                });
            });
        }

        // The current backup, with the date in it: a backup that was restored keeps its own
        function currentBackup(token) {
            return getFile(token, sync.BACKUP_NAME).then(function(file) {
                return file && readFile(file).then(function(text) {
                    var created = file.lastModifiedDateTime;
                    try {
                        created = sync.readHeader(text).created;
                    } catch (e) { /* not a backup, which the user is told when choosing it */ }
                    return { path: sync.BACKUP_NAME, created: created, current: true };
                });
            });
        }

        function createHistoryFolder(token) {
            return call(token, FOLDER + '/children', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: sync.HISTORY_FOLDER, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' })
            }).catch(function(e) {
                if(e.status != 409) throw e; // another browser was first
            });
        }

        return {
            name: 'OneDrive',
            account: 'Microsoft-account',
            staysOnPage: false,
            versionsKept: Infinity,
            disconnectNote: 'De toestemming voor Vrij Loon kunt u intrekken in de instellingen van uw Microsoft-account.',

            available: redirect.available,
            prepare: function() {},
            // Without select_account, Microsoft takes the account that the browser is signed in to, which may not be the one with the backup
            signIn: function() {
                return redirect.begin(SIGN_IN + 'authorize', { client_id: config.clientId, scope: SCOPE, response_mode: 'query', prompt: 'select_account' });
            },
            completeSignIn: function() {
                return redirect.complete().then(function(grant) { return grant && requestAccess(grant); });
            },
            refresh: function(refreshToken) {
                return requestAccess({ grant_type: 'refresh_token', refresh_token: refreshToken });
            },
            download: function(token, path) {
                return getFile(token, path || sync.BACKUP_NAME).then(function(file) {
                    return file && readFile(file).then(function(text) { return { text: text, rev: revOf(file) }; });
                });
            },
            // Microsoft does not say that an upload heeds If-Match, so look just before it too
            upload: function(token, text, created, rev) {
                return getFile(token, sync.BACKUP_NAME).then(function(file) {
                    if(revOf(file) !== (rev || null)) throw failure('conflict', 'De backup in OneDrive is intussen veranderd');

                    return file ? sendFile(token, text, sync.BACKUP_NAME, '', { 'If-Match': file.eTag }) : sendFirstFile(token, text);
                }).then(revOf, function(e) {
                    throw e.status == 409 || e.status == 412 ? failure('conflict', 'De backup in OneDrive is intussen veranderd') : e;
                });
            },
            saveCopy: function(token, text, created) {
                var path = sync.HISTORY_FOLDER + '/' + copyName(created);

                return sendFile(token, text, path).catch(function(e) {
                    if(e.status != 404 && e.status != 409) throw e;
                    // There may be no folder yet
                    return createHistoryFolder(token).then(function() { return sendFile(token, text, path); });
                }).then(function() {});
            },
            // The last backup of each day. The others are found by versions()
            list: function(token) {
                return Promise.all([currentBackup(token), allCopies(token)]).then(function(answers) {
                    var current = answers[0], days = {};

                    copies = answers[1].map(function(copy) {
                        var same = current && copy.path === sync.HISTORY_FOLDER + '/' + copyName(current.created);
                        return { path: copy.path, created: same ? current.created : copy.created, current: false };
                    });
                    return sync.arrangeBackups(copies.filter(function(copy) {
                        var day = dayOf(copy.path), isLast = !days[day];
                        days[day] = true;
                        return isLast;
                    }).concat(current || []));
                });
            },
            versions: function(token, path) {
                return Promise.resolve(copies.filter(function(copy) { return dayOf(copy.path) === dayOf(path); }));
            },
            // Microsoft offers a page no way to do this
            revoke: function() { return Promise.resolve(); }
        };
    };
}(window));
