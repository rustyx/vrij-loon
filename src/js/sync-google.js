// The backup in the user's own Google Drive, in a folder that the user sees. The functions are explained in sync-dropbox.js.
//
// With the scope drive.file the app sees only the files it made itself. Drive differs from Dropbox in three ways:
//   - Files have an id, and names need not be unique. If two browsers both made a file, all use the oldest.
//   - An upload cannot demand that the file is still the known version, so upload() looks just before it. Should another browser
//     save in between, then that one finds a newer backup the next time, and its data is still in the copy of the day.
//   - Only versions that are marked 'keep forever' can be downloaded, at most 200 of a file.
//
// Google gives access only to who knows the client secret, which a page cannot keep. So a script on the website adds it: tokenUrl.
;(function(window) {
    "use strict";

    var sync = window.VrijLoonSync,
        failure = sync.failure,
        SCOPE = 'https://www.googleapis.com/auth/drive.file',
        FILES = 'https://www.googleapis.com/drive/v3/files',
        UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files',
        FOLDER_TYPE = 'application/vnd.google-apps.folder',
        FOLDER_NAME = 'Vrij Loon',
        FILE_FIELDS = 'id,name,mimeType,trashed,createdTime,modifiedTime,headRevisionId';

    // Throws the failure for an answer that is not ok
    function throwFailure(response) {
        return response.text().then(function(text) {
            var error = {}, reason, e;
            try {
                error = JSON.parse(text).error || {};
            } catch (ignored) { /* not JSON */ }
            reason = ((error.errors || [])[0] || {}).reason;

            if(response.status == 401) throw failure('signin', 'De aanmelding bij Google is verlopen');
            if(reason == 'insufficientPermissions') throw failure('permission', 'Vrij Loon heeft nog een toestemming van Google nodig');
            e = failure('service', reason == 'storageQuotaExceeded' ? 'Uw Google Drive is vol' :
                'Google Drive gaf een fout (' + response.status + '): ' + String(error.message || text).substr(0, 200));
            e.status = response.status;
            throw e;
        });
    }

    function request(token, url, params, options) {
        return window.fetch(url + '?' + new URLSearchParams(params), Object.assign({ cache: 'no-store' }, options, {
            headers: Object.assign({ 'Authorization': 'Bearer ' + token }, options && options.headers)
        })).catch(function() {
            throw failure('network', 'Google Drive is niet bereikbaar');
        }).then(function(response) {
            return response.ok ? response : throwFailure(response);
        });
    }
    function requestJson(token, url, params, options) {
        return request(token, url, params, options).then(function(response) { return response.json(); });
    }
    function isMissing(e) {
        return e.status == 404;
    }

    // All pages of a list. name: that of the list in the answer
    function requestAll(token, url, name, params) {
        var items = [];

        function next(pageToken) {
            return requestJson(token, url, Object.assign({ pageSize: 1000 }, params, pageToken && { pageToken: pageToken })).then(function(answer) {
                items = items.concat(answer[name] || []);
                return answer.nextPageToken ? next(answer.nextPageToken) : items;
            });
        }
        return next();
    }

    function createFolder(token, name, parent) {
        return requestJson(token, FILES, { fields: 'id' }, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: name, mimeType: FOLDER_TYPE, parents: parent && [parent] })
        }).then(function(folder) { return folder.id; });
    }

    // Replaces the content of the file id, or without an id makes a file in the folder parent. Resolves to { id, headRevisionId }
    function sendFile(token, text, created, target) {
        var boundary = 'vrij-loon-' + sync.randomText(16),
            metadata = target.id ? {} : { name: target.name, parents: [target.parent], mimeType: 'application/json' };

        metadata.modifiedTime = created;
        return requestJson(token, UPLOAD + (target.id ? '/' + target.id : ''), {
            uploadType: 'multipart',
            fields: 'id,headRevisionId',
            keepRevisionForever: !!target.keep
        }, {
            method: target.id ? 'PATCH' : 'POST',
            headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
            body: [
                '--' + boundary, 'Content-Type: application/json; charset=UTF-8', '', JSON.stringify(metadata),
                '--' + boundary, 'Content-Type: application/json', '', text,
                '--' + boundary + '--', ''
            ].join('\r\n')
        });
    }

    // The rev that the rest of the app knows. It holds the id too, by which a file is found at once
    function revOf(file) {
        return file ? file.id + '/' + file.headRevisionId : null;
    }

    // The first file or folder with the name, or undefined
    function find(files, name, isFolder) {
        return files.filter(function(file) {
            return file.name === name && (file.mimeType === FOLDER_TYPE) === !!isFolder;
        })[0];
    }

    // config: clientId of the web application at Google; redirectUri, the address of the page that is registered there;
    // and tokenUrl, the address of the script, which may be relative to the page
    sync.services.google = function(config) {
        if(!config || !/^[\w-]+\.apps\.googleusercontent\.com$/.test(config.clientId)) {
            throw new Error('google.clientId is geen client-ID van Google');
        }

        var made = [], access = sync.redirect('google', config, {
            name: 'Google',
            signInUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
            signInParams: {
                client_id: config.clientId,
                scope: SCOPE,
                access_type: 'offline',
                // Without consent, Google gives a refresh token only the first time that the user signs in
                prompt: 'consent select_account'
            },
            tokenUrl: config.tokenUrl
        });

        if(!config.tokenUrl || new URL(config.tokenUrl, config.redirectUri).origin !== new URL(config.redirectUri).origin) {
            throw new Error('google.tokenUrl is geen adres op deze website');
        }

        // The files and folders of the app, oldest first.
        // Google does not promise that the list has a file that was just made, so look those up if they are not in it.
        // rev: the version of the current backup that this browser knows, if any
        function allFiles(token, rev) {
            return requestAll(token, FILES, 'files', {
                q: "trashed=false and 'me' in owners",
                fields: 'nextPageToken,files(' + FILE_FIELDS + ')'
            }).then(function(files) {
                var known = made.concat(rev ? rev.split('/')[0] : []).filter(function(id, i, all) {
                    return all.indexOf(id) === i && !files.some(function(file) { return file.id === id; });
                });

                return Promise.all(known.map(function(id) {
                    return requestJson(token, FILES + '/' + id, { fields: FILE_FIELDS }).catch(function(e) {
                        if(!isMissing(e)) throw e;
                        return { trashed: true };
                    });
                })).then(function(more) {
                    return files.concat(more.filter(function(file) { return !file.trashed; }));
                });
            }).then(function(files) {
                return files.sort(function(a, b) { return new Date(a.createdTime) - new Date(b.createdTime); });
            });
        }

        function remember(id) {
            made.push(id);
            return id;
        }
        function folder(token, files, name, parent) {
            var existing = find(files, name, true);
            return existing ? Promise.resolve(existing.id) : createFolder(token, name, parent).then(remember);
        }
        function appFolder(token, files) {
            return folder(token, files, FOLDER_NAME);
        }
        function historyFolder(token, files) {
            var existing = find(files, sync.HISTORY_FOLDER, true);
            return existing ? Promise.resolve(existing.id) : appFolder(token, files).then(function(parent) {
                return folder(token, files, sync.HISTORY_FOLDER, parent);
            });
        }

        // path: the id of a file, or 'id/revision' for a version of it
        function readFile(token, path) {
            return request(token, FILES + '/' + path.replace('/', '/revisions/'), { alt: 'media' }).then(function(response) {
                return response.text();
            });
        }

        return Object.assign({}, access, {
            name: 'Google Drive',
            account: 'Google-account',
            versionsKept: Infinity,
            // Google can only withdraw the access of all browsers together, after which the app may never see its earlier files again,
            // even if the user allows it anew. So that is left to the user
            disconnectNote: 'Vrij Loon staat nog bij de verbonden apps van uw Google-account. Trekt u de toegang daar in, dan kan Vrij Loon deze backups mogelijk niet meer openen.',

            completeSignIn: function() {
                return access.completeSignIn().then(function(answer) {
                    // The user can sign in and yet refuse the access
                    if(answer && String(answer.scope).split(' ').indexOf(SCOPE) < 0) throw failure('service', 'U hebt geen toestemming gegeven voor Google Drive.');
                    return answer;
                });
            },
            download: function(token, path, rev) {
                if(path) {
                    return readFile(token, path).then(function(text) { return { text: text, rev: null }; }, function(e) {
                        if(!isMissing(e)) throw e;
                        return null;
                    });
                }
                return allFiles(token, rev).then(function(files) {
                    var backup = find(files, sync.BACKUP_NAME);
                    return backup ? readFile(token, backup.id).then(function(text) { return { text: text, rev: revOf(backup) }; }) : null;
                });
            },
            upload: function(token, text, created, rev) {
                return allFiles(token, rev).then(function(files) {
                    var backup = find(files, sync.BACKUP_NAME);

                    if(revOf(backup) !== (rev || null)) throw failure('conflict', 'De backup in Google Drive is intussen veranderd');
                    if(backup) return sendFile(token, text, created, { id: backup.id });

                    return appFolder(token, files).then(function(parent) {
                        return sendFile(token, text, created, { name: sync.BACKUP_NAME, parent: parent });
                    }).then(function(file) {
                        remember(file.id);
                        return file;
                    });
                }).then(revOf);
            },
            saveCopy: function(token, text, created) {
                var name = sync.copyName(created);

                return allFiles(token).then(function(files) {
                    var copy = find(files, name);

                    if(copy) {
                        return sendFile(token, text, created, { id: copy.id, keep: true }).catch(function(e) {
                            // Perhaps there are 200 versions already. The copy itself matters more than its versions
                            if(e.status != 400 && e.status != 403) throw e;
                            return sendFile(token, text, created, { id: copy.id });
                        });
                    }
                    return historyFolder(token, files).then(function(parent) {
                        return sendFile(token, text, created, { name: name, parent: parent, keep: true });
                    }).then(function(file) { remember(file.id); });
                });
            },
            list: function(token) {
                return allFiles(token).then(function(files) {
                    var current = find(files, sync.BACKUP_NAME);
                    return sync.arrangeBackups(files.filter(function(file) {
                        return file === current || sync.isCopyName(file.name);
                    }).map(function(file) {
                        return { path: file.id, created: file.modifiedTime, current: file === current };
                    }));
                });
            },
            versions: function(token, path) {
                return Promise.all([
                    requestAll(token, FILES + '/' + path + '/revisions', 'revisions', { fields: 'nextPageToken,revisions(id,modifiedTime,keepForever)' }),
                    requestJson(token, FILES + '/' + path, { fields: 'headRevisionId' })
                ]).then(function(answers) {
                    return answers[0].filter(function(revision) {
                        return revision.keepForever && revision.id !== answers[1].headRevisionId;
                    }).map(function(revision) {
                        return { path: path + '/' + revision.id, created: revision.modifiedTime };
                    }).sort(function(a, b) {
                        return new Date(b.created) - new Date(a.created);
                    });
                });
            }
        });
    };
}(window));
