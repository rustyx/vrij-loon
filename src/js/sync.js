// Automatic encrypted backup to services of the user's own, such as Dropbox. Each has its own connection, state and key, and
// saves on its own, so that one goes on when another needs something. It never asks anything in the middle of the user's work:
// when it needs something, it shows a bar with a button.
;(function($, window) {
    "use strict";

    var file = window.VrijLoonSync,
        KEYS = 'vrij-loon-dropbox', // named after the first service, but holds the keys of all
        MIN_PASSWORD_LENGTH = 8,
        SAVE_DELAY = 1000,
        RENEWAL_PATIENCE = 10000,
        LIST_PAGE = 25;

    // The key is in IndexedDB, which unlike localStorage can hold it without making it readable
    function withKeys(mode, action) {
        return new Promise(function(resolve, reject) {
            var opening = window.indexedDB.open(KEYS, 1);
            opening.onupgradeneeded = function() { opening.result.createObjectStore('keys'); };
            opening.onerror = function() { reject(opening.error); };
            opening.onsuccess = function() {
                var transaction = opening.result.transaction('keys', mode),
                    request = action(transaction.objectStore('keys'));
                transaction.oncomplete = function() { opening.result.close(); resolve(request.result); };
                transaction.onabort = transaction.onerror = function() { opening.result.close(); reject(transaction.error); };
            };
        });
    }
    function keyName(id) {
        return id == 'dropbox' ? 'backup' : id;
    }
    // Resolves to the keys of all services, with that of the service id first. own: whether that one is there
    function loadKeys(id) {
        return withKeys('readonly', function(keys) { return keys.get(keyName(id)); }).then(function(own) {
            return withKeys('readonly', function(keys) { return keys.getAll(); }).then(function(all) {
                return { own: !!own, keys: own ? [own].concat(all) : all };
            });
        });
    }
    function storeKey(id, key) {
        return withKeys('readwrite', function(keys) { return keys.put(key, keyName(id)); }).then(function() { return key; });
    }

    // The state of the connection to a service: { account, token, expiresAt, refreshToken, rev, fingerprint, savedAt }, or null when not connected.
    // Read anew each time, since another tab may have changed it
    function stateName(id) {
        return 'vrij-loon.' + id;
    }
    function loadState(id) {
        try {
            return JSON.parse(window.localStorage.getItem(stateName(id)));
        } catch (e) {
            return null;
        }
    }
    function storeState(id, state) {
        window.localStorage.setItem(stateName(id), JSON.stringify(state));
    }
    // For a short time there was one connection at a time, of which the state named the service
    function moveOldState() {
        var state = loadState('dropbox');
        if(!state || !state.service) return;

        var id = state.service;
        delete state.service;
        window.localStorage.removeItem(stateName('dropbox'));
        storeState(id, state);
    }
    function isSignedIn(state) {
        return !!state && !!state.token && state.expiresAt > Date.now();
    }

    function formatDate(iso) {
        return new Date(iso).toLocaleString('nl-NL', { dateStyle: 'long', timeStyle: 'short' });
    }
    function formatTime(iso) {
        return new Date(iso).toLocaleTimeString('nl-NL', { timeStyle: 'medium' });
    }

    // app: container, snapshot(), fingerprint(json), pack(json), unpack(bytes), restore(json) and notify(title, text, status)
    // service: see sync-dropbox.js; id: its name in config.json
    // page: menu and bar, the elements of this service; inTurn(action), which waits until no other service asks the user something;
    // restored(), called after the data was replaced; and isAlone(), whether no other service is connected
    function syncWith(app, id, service, page) {
        var busy = false, pending = null, delay, renewing = false, renewalFailed = false;

        function connection() {
            return loadState(id);
        }
        // Unless the user has meanwhile disconnected the service
        function updateState(changes) {
            var state = connection();
            if(state) storeState(id, $.extend(state, changes));
        }
        function token() {
            return (connection() || {}).token;
        }
        function loadKey() {
            return loadKeys(id).then(function(stored) { return stored.keys[0]; });
        }

        // Of a dialog, which the services share
        function find(name) {
            return app.container.find('.modal[data-sync="' + name + '"]').find('[data-sync="service"]').text(service.name).end();
        }

        function show(status, bar, button, action) {
            var state = connection();
            page.menu.find('[data-sync="status"]').text(status || '');
            page.menu.find('[data-sync-when="connected"]').toggleClass('hidden', !state);
            page.menu.find('[data-sync-when="disconnected"]').toggleClass('hidden', !!state);
            page.bar.toggleClass('hidden', !bar);
            page.bar.find('[data-sync="bar-text"]').text(bar || '');
            page.bar.find('[data-sync="bar-button"]').text(button || '').off('click').on('click', action || $.noop);
        }
        function showBusy() {
            show('Bezig met ' + service.name + '…');
        }
        function showSaved() {
            var savedAt = (connection() || {}).savedAt;
            show(savedAt ? 'Laatste backup: ' + formatDate(savedAt) : 'Nog geen gegevens om te bewaren');
        }
        function showExpired(changed) {
            service.prepare();
            show('Aanmelding bij ' + service.name + ' verlopen', changed && 'De backup in ' + service.name + ' is niet bijgewerkt: de aanmelding is verlopen.', 'Verbind opnieuw', signIn);
        }
        function showPermissionNeeded() {
            service.prepare();
            show('Toestemming van ' + service.name + ' nodig', 'Vrij Loon heeft nog een toestemming van ' + service.name + ' nodig.', 'Verbind opnieuw', signIn);
        }
        function showQuestion(text, button) {
            show('Backup niet bijgewerkt', text, button, function() { sync({ check: true, ask: true }); });
        }
        function showPasswordNeeded() {
            showQuestion('Er is nog geen backup in ' + service.name + ': kies eerst een wachtwoord.', 'Kies wachtwoord');
        }
        function showChoiceNeeded() {
            showQuestion('De backup in ' + service.name + ' komt uit een andere browser of van een andere computer.', 'Bekijk');
        }

        // Resolves to the outcome of options.check(password), 'forgotten', or null when cancelled
        function passwordDialog(options) {
            return new Promise(function(resolve) {
                var dialog = find('password'), outcome = null,
                    fields = dialog.find('input[type="password"]').val(''),
                    button = dialog.find('[type="submit"]').prop('disabled', false);

                function showError(text) {
                    dialog.find('.alert-danger').toggleClass('hidden', !text).text(text || '');
                }
                function close(value) {
                    outcome = value;
                    dialog.modal('hide');
                }

                showError();
                dialog.find('.modal-title').text(options.title);
                dialog.find('[data-sync="explanation"]').text(options.explanation);
                dialog.find('[data-sync="new"]').toggleClass('hidden', !options.isNew);
                fields.eq(0).attr('autocomplete', options.isNew ? 'new-password' : 'current-password');
                dialog.find('[data-sync="forgotten"]').toggleClass('hidden', !options.canForget).off('click').on('click', function() {
                    close('forgotten');
                    return false;
                });
                dialog.find('form').off('submit').on('submit', function() {
                    var password = fields.eq(0).val();
                    if(options.isNew && Array.from(password).length < MIN_PASSWORD_LENGTH) {
                        showError('Kies een wachtwoord van minstens ' + MIN_PASSWORD_LENGTH + ' tekens.');
                    } else if(options.isNew && password !== fields.eq(1).val()) {
                        showError('De twee wachtwoorden zijn niet gelijk.');
                    } else {
                        showError();
                        button.prop('disabled', true);
                        options.check(password).then(close, function(e) {
                            button.prop('disabled', false);
                            showError(e.message);
                        });
                    }
                    return false;
                });
                dialog.off('.sync').one('shown.bs.modal.sync', function() {
                    fields.eq(0).trigger('focus');
                }).one('hidden.bs.modal.sync', function() {
                    fields.val('');
                    resolve(outcome);
                }).modal();
            });
        }

        // Resolves to a key that is not stored yet, or null
        function askNewPassword() {
            return passwordDialog({
                title: 'Kies een wachtwoord voor de backup in ' + service.name,
                explanation: 'Met dit wachtwoord wordt de backup versleuteld voordat die naar ' + service.name + ' gaat. U hebt het nodig om de backup op een andere computer of in een andere browser terug te zetten.',
                isNew: true,
                check: function(password) { return file.deriveKey(password); }
            });
        }

        // Resolves to { json }, 'forgotten' or null. options: ask, canForget, and isCopy for a copy from the history.
        // A copy can have an older password, so its key does not replace that of the current backup
        function open(header, options) {
            var stored;

            function openWith(key) {
                return file.decrypt(header, key).then(app.unpack).then(function(json) { return { json: json }; });
            }
            // Unless it is for a copy, the key that opened it becomes the one of this service
            function keep(key, content) {
                return options.isCopy && stored.keys.length ? content : storeKey(id, key).then(function() { return content; });
            }
            return loadKeys(id).then(function(answer) {
                stored = answer;
                // Perhaps it was made with the password of another service
                var key = stored.keys.filter(function(key) { return key.salt === header.salt; })[0];
                if(!key) throw file.failure('password');
                return openWith(key).then(function(content) { return keep(key, content); });
            }).catch(function(e) {
                if(e.kind != 'password') throw e;
                return !options.ask ? null : passwordDialog({
                    title: 'Wachtwoord van de backup in ' + service.name,
                    explanation: 'Voer het wachtwoord in van de backup van ' + formatDate(header.created) + '.' +
                        (options.isCopy ? ' Hebt u het wachtwoord later gewijzigd? Dan is hier het oude nodig.' : ''),
                    canForget: options.canForget,
                    check: function(password) {
                        return file.deriveKey(password, header).then(function(key) {
                            return openWith(key).then(function(content) { return keep(key, content); });
                        });
                    }
                });
            });
        }

        // Resolves to 'restore', 'replace' or null
        function choiceDialog(text, canReplace) {
            return new Promise(function(resolve) {
                var dialog = find('choice'), choice = null;
                dialog.find('[data-sync="choice-text"]').text(text);
                dialog.find('[data-choice="replace"]').toggleClass('hidden', !canReplace);
                dialog.find('[data-choice]').off('click').on('click', function() {
                    choice = $(this).data('choice');
                    dialog.modal('hide');
                });
                dialog.off('.sync').one('hidden.bs.modal.sync', function() { resolve(choice); }).modal();
            });
        }

        function backupItem(backup, date, note) {
            return $('<div class="radio">').append($('<label>').append(
                $('<input type="radio" name="backup">').data('backup', backup),
                document.createTextNode(date + ' '),
                $('<small class="text-muted">').text(note || '')
            ));
        }

        // A button that shows or hides the other backups of the day under the item, and asks the service for them the first time.
        // The current backup has an item of its own
        function versionsButton(item, backup, currentCreated) {
            var list = $('<div class="sync-versions hidden">').appendTo(item),
                button = $('<button type="button" class="btn btn-link btn-xs" aria-expanded="false">').text('Toon alle van deze dag');

            function toggle() {
                var hide = !list.hasClass('hidden');
                // Never leave something chosen that cannot be seen
                if(hide && list.find('input:checked').length) item.find('input').first().prop('checked', true);
                list.toggleClass('hidden', hide);
                button.text(hide ? 'Toon alle van deze dag' : 'Verberg').attr('aria-expanded', String(!hide));
            }
            button.on('click', function() {
                if(list.children().length) return toggle();

                button.prop('disabled', true);
                service.versions(token(), backup.dayPath).then(function(versions) {
                    versions = versions.filter(function(version) { return !file.isSameTime(version.created, backup.created) && !file.isSameTime(version.created, currentCreated); });
                    list.append(versions.length ? versions.map(function(version) {
                        return backupItem(version, formatTime(version.created));
                    }) : $('<p class="text-muted">').text('Er zijn geen andere backups van deze dag.'));
                }).catch(function(e) {
                    list.append($('<p class="text-danger">').text(e.message + '.'));
                }).then(function() {
                    button.prop('disabled', false);
                    toggle();
                });
            });
            return button;
        }

        // Resolves to the chosen backup or null
        function listDialog(backups) {
            return new Promise(function(resolve) {
                var dialog = find('list'), chosen = null, shown = 0,
                    items = dialog.find('[data-sync="items"]').empty(),
                    more = dialog.find('[data-sync="more"]'),
                    current = backups.filter(function(backup) { return backup.current; })[0];

                function showMore() {
                    var added = backups.slice(shown, shown + LIST_PAGE).map(function(backup) {
                        var item = $('<div>').append(backupItem(backup, formatDate(backup.created), backup.current && 'huidige backup'));
                        if(backup.dayPath && Date.now() - new Date(backup.created) < service.versionsKept) {
                            item.children('.radio').append(versionsButton(item, backup, current && current.created));
                        }
                        return item;
                    });
                    items.append(added);
                    if(shown) added[0].find('input').trigger('focus');
                    shown += LIST_PAGE;
                    more.toggleClass('hidden', shown >= backups.length);
                }

                showMore();
                items.find('input').first().prop('checked', true);
                more.off('click').on('click', showMore);
                dialog.find('[data-sync="saved-first"]').toggleClass('hidden', app.snapshot().empty);
                dialog.find('form').off('submit').on('submit', function() {
                    chosen = items.find('input:checked').data('backup');
                    dialog.modal('hide');
                    return false;
                });
                dialog.off('.sync').one('shown.bs.modal.sync', function() {
                    items.find('input').first().trigger('focus');
                }).one('hidden.bs.modal.sync', function() { resolve(chosen); }).modal();
            });
        }

        function fingerprintOf(json) {
            return file.sha256(app.fingerprint(json));
        }

        function encryptJson(json, key, created) {
            return app.pack(json).then(function(bytes) { return file.encrypt(bytes, key, created); });
        }

        // Saves the current backup and then the copy of the day.
        // rev is the version that may be replaced, null if there is no backup yet.
        // newKey is stored only once the backup made with it is at the service.
        // options.restoredFrom is the date of the backup that was just restored: it keeps that date and needs no copy
        function save(rev, options, newKey) {
            var shared = false;

            return (newKey ? Promise.resolve(newKey) : loadKeys(id).then(function(stored) {
                shared = !stored.own && stored.keys.length > 0;
                return stored.keys[0];
            })).then(function(key) {
                return key || (options.ask ? askNewPassword().then(function(chosen) { return chosen && storeKey(id, chosen); }) : null);
            }).then(function(key) {
                var data = app.snapshot(), created = options.restoredFrom || new Date().toISOString(), text;

                if(!key) return showPasswordNeeded();
                if(data.empty && !rev) return Promise.resolve(newKey && storeKey(id, newKey)).then(showSaved);

                showBusy();
                return encryptJson(data.json, key, created).then(function(encrypted) {
                    text = encrypted;
                    return service.upload(token(), text, created, rev);
                }).then(function(newRev) {
                    // Without a fingerprint the data counts as changed, so that a copy that fails is tried again
                    updateState({ rev: newRev, fingerprint: null, savedAt: created });
                    return connection() && (newKey || shared) && storeKey(id, key);
                }).then(function() {
                    if(!connection()) return show();
                    if(shared && !page.isAlone()) app.notify('Backup in ' + service.name, 'Deze backup heeft hetzelfde wachtwoord als uw andere backup.', 'success');

                    return (options.restoredFrom ? Promise.resolve() : service.saveCopy(token(), text, created)).then(function() {
                        return fingerprintOf(data.json);
                    }).then(function(fingerprint) {
                        updateState({ fingerprint: fingerprint });
                        showSaved();
                    });
                });
            });
        }

        // First saves the data in this browser as the copy of the day, unless the service has it already.
        // If that fails, nothing is replaced
        function replaceData(json) {
            var data = app.snapshot(), created = new Date().toISOString();

            return fingerprintOf(data.json).then(function(fingerprint) {
                if(data.empty || fingerprint === (connection() || {}).fingerprint) return;

                return loadKey().then(function(key) {
                    return encryptJson(data.json, key, created);
                }).then(function(text) {
                    return service.saveCopy(token(), text, created);
                });
            }).then(function() {
                if(app.snapshot().json !== data.json) throw file.failure('changed', 'De gegevens in deze browser zijn intussen gewijzigd. Probeer het opnieuw');
                app.restore(json);
                page.restored();
            });
        }

        // The service has something else than this browser last saved
        function handleOtherVersion(remote, options) {
            var header = file.readHeader(remote.text), empty = app.snapshot().empty;

            return open(header, { ask: options.ask, canForget: !empty }).then(function(content) {
                if(!content) return showChoiceNeeded();
                if(content == 'forgotten') {
                    return askNewPassword().then(function(key) {
                        return key ? save(remote.rev, options, key) : showChoiceNeeded();
                    });
                }
                return Promise.all([fingerprintOf(content.json), fingerprintOf(app.snapshot().json)]).then(function(fingerprints) {
                    if(fingerprints[0] === fingerprints[1]) {
                        updateState({ rev: remote.rev, fingerprint: fingerprints[0], savedAt: header.created });
                        return showSaved();
                    }
                    if(!options.ask) return showChoiceNeeded();

                    return choiceDialog('In ' + service.name + ' staat een backup van ' + formatDate(header.created) + '. ' + (empty ?
                        'In deze browser staan nog geen gegevens.' :
                        'Die is anders dan de gegevens in deze browser. Terugzetten vervangt de gegevens in deze browser, die eerst in ' + service.name + ' worden bewaard; vervangen overschrijft de backup in ' + service.name + '.'), !empty
                    ).then(function(choice) {
                        if(choice == 'replace') return save(remote.rev, options);
                        if(choice != 'restore') return showChoiceNeeded();

                        return replaceData(content.json).then(function() {
                            return fingerprintOf(app.snapshot().json);
                        }).then(function(fingerprint) {
                            updateState({ rev: remote.rev, fingerprint: fingerprint, savedAt: header.created });
                            app.notify('Backup teruggezet', 'Uit ' + service.name + ', van ' + formatDate(header.created), 'success');
                            showSaved();
                        });
                    });
                });
            });
        }

        // Resolves to the date of the backup that was restored, or to nothing
        function chooseAndRestore() {
            var header;

            return service.list(token()).then(function(backups) {
                if(backups.length) return listDialog(backups);
                app.notify('Niets terug te zetten', 'Er staat nog geen backup in ' + service.name + '.', 'warning');
            }).then(function(backup) {
                return backup && service.download(token(), backup.path).then(function(remote) {
                    if(!remote) throw file.failure('service', 'Deze backup staat niet meer in ' + service.name);
                    header = file.readHeader(remote.text);
                    return open(header, { ask: true, isCopy: !backup.current });
                }).then(function(content) {
                    return content && Promise.all([fingerprintOf(content.json), fingerprintOf(app.snapshot().json)]).then(function(fingerprints) {
                        if(fingerprints[0] === fingerprints[1]) {
                            app.notify('Niets terug te zetten', 'Deze backup is gelijk aan de gegevens in deze browser.', 'success');
                            return;
                        }
                        return replaceData(content.json).then(function() {
                            app.notify('Backup teruggezet', 'Uit ' + service.name + ', van ' + formatDate(header.created), 'success');
                            return header.created;
                        });
                    });
                });
            }).catch(function(e) {
                if(e.kind == 'signin' || e.kind == 'permission') throw e;
                app.notify('Terugzetten mislukt', e.message + '.', 'danger');
            });
        }

        function changePassword() {
            return askNewPassword().then(function(key) {
                function notifyOutcome() {
                    return loadKey().then(function(storedKey) {
                        if(storedKey && storedKey.salt === key.salt) {
                            app.notify('Wachtwoord gewijzigd', 'Eerdere backups houden het wachtwoord waarmee ze zijn gemaakt.', 'success');
                        } else {
                            app.notify('Wachtwoord niet gewijzigd', 'Het oude wachtwoord geldt nog. Wijzig het opnieuw als de backup is bijgewerkt.', 'danger');
                        }
                    });
                }

                return key && save((connection() || {}).rev, {}, key).then(notifyOutcome, function(e) {
                    return notifyOutcome().then(function() { throw e; });
                });
            });
        }

        // check: see whether the service has another version; ask: dialogs may appear;
        // restore: the user wants to restore a backup; changePassword: the user wants to change the password
        function step(options) {
            var state = connection(), data = app.snapshot();
            if(!state) return Promise.resolve(show());

            if(!isSignedIn(state) && state.refreshToken && !options.refreshed) {
                return service.refresh(state.refreshToken).then(function(access) {
                    if(connection()) connect(access);
                    return step($.extend({}, options, { refreshed: true }));
                });
            }
            return fingerprintOf(data.json).then(function(fingerprint) {
                var changed = fingerprint !== state.fingerprint;

                if(!isSignedIn(state)) return showExpired(changed);
                if(options.changePassword) return changePassword();
                if(options.restore) {
                    return chooseAndRestore().then(function(date) { return step({ check: !!date, ask: !!date, restoredFrom: date }); });
                }
                if(!changed && !options.check) return showSaved();
                showBusy();
                if(state.rev && !options.check && !data.empty) return save(state.rev, options);

                return service.download(state.token, null, state.rev).then(function(remote) {
                    if(remote && (remote.rev !== state.rev || data.empty)) return handleOtherVersion(remote, options);
                    if(remote && !changed) return showSaved();
                    return save(remote ? remote.rev : null, options);
                });
            });
        }

        function attempt(options) {
            return step(options).catch(function(e) {
                if(e.kind != 'conflict') throw e;
                return step({ check: true, ask: options.ask });
            }).catch(function(e) {
                if(e.kind == 'conflict') return showChoiceNeeded();
                if(e.kind == 'permission') return showPermissionNeeded();
                if(e.kind == 'signin') {
                    updateState({ token: null, refreshToken: null });
                    return options.ask ? showExpired(true) : step({}); // which tells it only if there is something to save
                }
                showQuestion('De backup naar ' + service.name + ' is niet gelukt. ' + e.message + (e.kind == 'file' ?
                    '. Hernoem of verwijder het bestand ' + file.BACKUP_NAME + ' in ' + service.name + ' om opnieuw te beginnen.' : '.'), 'Probeer opnieuw');
            });
        }

        function sync(options) {
            if(busy) {
                pending = $.extend({}, pending, options);
                return;
            }
            busy = true;
            // A question is asked as a whole, since the answer to that of another service can change the data
            (options.ask ? page.inTurn(function() { return attempt(options); }) : attempt(options)).then(function() {
                var next = pending;
                busy = false;
                pending = null;
                if(next) sync(next);
            });
        }

        function syncAfter(time, options) {
            clearTimeout(delay);
            delay = setTimeout(function() { sync(options); }, time);
        }

        function showSignInFailure(e) {
            app.notify('Verbinden met ' + service.name + ' mislukt', e.message, 'danger');
        }

        function connect(access) {
            renewing = renewalFailed = false;
            storeState(id, $.extend(connection(), {
                account: access.account,
                refreshToken: access.refreshToken,
                token: access.token,
                expiresAt: Date.now() + (access.expiresIn - 60) * 1000 // so that it does not expire during an upload
            }));
        }

        function signIn() {
            service.signIn((connection() || {}).account).then(function(access) {
                connect(access);
                sync({ check: true, ask: true });
            }).catch(function(e) {
                // Loading the script of the service can take so long that the browser no longer sees the click
                if(e.kind == 'popup') show('', e.message, 'Verbind met ' + service.name, signIn);
                else showSignInFailure(e);
            });
        }

        // Renews an expired sign-in along with a change by the user, since the browser allows a window only shortly after a click.
        // If that fails, it is left to the button in the bar, so that no window appears at each change.
        // Returns whether the renewal is under way
        function renew() {
            var state = connection(), activation = window.navigator.userActivation;

            if(renewing) return true;
            if(!state || isSignedIn(state) || !service.staysOnPage || !state.account || renewalFailed || activation && !activation.isActive) return false;

            renewing = true;
            service.signIn(state.account).then(function(access) {
                // The user may have disconnected in the meantime
                renewing = false;
                if(!connection()) return;
                connect(access);
                syncAfter(0, { check: true });
            }).catch(function() {
                renewing = false;
                renewalFailed = true;
                syncAfter(0, {});
            });
            return true;
        }

        // Resolves to whether the user has just come back from signing in
        function completeSignIn() {
            return service.completeSignIn().then(function(access) {
                if(access) connect(access);
                return !!access;
            }).catch(function(e) {
                showSignInFailure(e);
                return false;
            });
        }

        function disconnect() {
            var state = connection();
            if(!state) return show();

            window.localStorage.removeItem(stateName(id));
            Promise.all([
                withKeys('readwrite', function(keys) { return page.isAlone() ? keys.clear() : keys.delete(keyName(id)); }),
                isSignedIn(state) && service.revoke(state.token)
            ]).then(function() {
                app.notify(service.name + ' ontkoppeld', 'De backups blijven in uw ' + service.name + ' staan tot u ze verwijdert. ' + (service.disconnectNote || ''), 'success');
            }).catch(function(e) {
                app.notify(service.name + ' niet volledig ontkoppeld', e.message + '. Trek de toegang in bij de verbonden apps in uw ' + service.account + '.', 'warning');
            });
            show();
        }

        function whenSignedIn(options) {
            return function() {
                var state = connection();
                if(isSignedIn(state) || state && state.refreshToken) sync(options); else signIn();
            };
        }

        var actions = {
            connect: signIn,
            restore: whenSignedIn({ ask: true, restore: true }),
            password: whenSignedIn({ ask: true, changePassword: true }),
            disconnect: disconnect
        };
        page.menu.find('[data-sync-action]').on('click', function(event) {
            event.preventDefault();
            actions[$(this).data('sync-action')]();
        });
        $(window).on('online', function() { sync({ check: true }); });
        show();

        completeSignIn().then(function(signedIn) {
            sync({ check: true, ask: signedIn });
        });

        return {
            // After each change of the data. Waits a moment, since changes can follow each other closely.
            // During a renewal it waits longer, after which the bar tells that the sign-in has expired
            changed: function() {
                syncAfter(renew() ? RENEWAL_PATIENCE : SAVE_DELAY, {});
            }
        };
    }

    // config: the settings of each service, by its name in VrijLoonSync.services. Returns nothing if no service can be used here
    $.fn.vrijLoon.sync = function(app, config) {
        var menu = app.container.find('[data-sync="menu"]').detach(), bar = app.container.find('[data-sync="bar"]').detach(),
            menuPlace = app.container.find('[data-sync="menus"]'), barPlace = app.container.find('[data-sync="bars"]'),
            question = Promise.resolve(), syncs = {};

        moveOldState();
        Object.keys(file.services).filter(function(id) {
            return config[id] !== undefined;
        }).map(function(id) {
            return { id: id, service: file.services[id](config[id]) };
        }).filter(function(candidate) {
            return file.supported && candidate.service.available();
        }).forEach(function(candidate) {
            var id = candidate.id,
                page = {
                    menu: menu.clone().attr('data-service', id).appendTo(menuPlace),
                    bar: bar.clone().attr('data-service', id).appendTo(barPlace),
                    inTurn: function(action) {
                        question = question.then(action, action);
                        return question;
                    },
                    restored: function() {
                        Object.keys(syncs).forEach(function(other) { if(other != id) syncs[other].changed(); });
                    },
                    isAlone: function() {
                        return !Object.keys(file.services).some(function(other) { return other != id && loadState(other); });
                    }
                };
            page.menu.find('[data-sync="service"]').text(candidate.service.name);
            syncs[id] = syncWith(app, id, candidate.service, page);
        });
        menuPlace.toggleClass('hidden', $.isEmptyObject(syncs));

        return $.isEmptyObject(syncs) ? undefined : {
            changed: function() {
                Object.keys(syncs).forEach(function(id) { syncs[id].changed(); });
            }
        };
    };
}(jQuery, window));
