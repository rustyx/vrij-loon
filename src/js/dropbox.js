// Automatic encrypted backup to the user's own Dropbox. It never asks anything in the middle of the user's work:
// when it needs something, it shows a bar with a button.
;(function($, window) {
    "use strict";

    var dropboxApi = window.VrijLoonDropboxApi,
        client = dropboxApi.client,
        STATE = 'vrij-loon.dropbox',
        SIGN_IN = 'vrij-loon.dropbox.sign-in',
        MIN_PASSWORD_LENGTH = 8,
        LIST_PAGE = 25,
        VERSIONS_KEPT = 30 * 24 * 60 * 60 * 1000; // by Dropbox, on its smaller plans

    // The key is in IndexedDB, which unlike localStorage can hold it without making it readable
    function withKeys(mode, action) {
        return new Promise(function(resolve, reject) {
            var opening = window.indexedDB.open('vrij-loon-dropbox', 1);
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
    function loadKey() {
        return withKeys('readonly', function(keys) { return keys.get('backup'); });
    }
    function storeKey(key) {
        return withKeys('readwrite', function(keys) { return keys.put(key, 'backup'); }).then(function() { return key; });
    }
    function deleteKey() {
        return withKeys('readwrite', function(keys) { return keys.delete('backup'); });
    }

    // { token, expiresAt, rev, fingerprint, savedAt }, or null when not connected.
    // Read anew each time, since another tab may have changed it
    function loadState() {
        try {
            return JSON.parse(window.localStorage.getItem(STATE));
        } catch (e) {
            return null;
        }
    }
    function updateState(changes) {
        window.localStorage.setItem(STATE, JSON.stringify($.extend({}, loadState(), changes)));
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
    $.fn.vrijLoon.dropbox = function(app, config) {
        var busy = false, pending = null, delay;

        function find(name) {
            return app.container.find('[data-dropbox="' + name + '"]');
        }

        function show(status, bar, button, action) {
            var state = loadState();
            find('status').text(status || '');
            app.container.find('[data-dropbox-when="connected"]').toggleClass('hidden', !state);
            app.container.find('[data-dropbox-when="disconnected"]').toggleClass('hidden', !!state);
            find('bar').toggleClass('hidden', !bar);
            find('bar-text').text(bar || '');
            find('bar-button').text(button || '').off('click').on('click', action || $.noop);
        }
        function showBusy() {
            show('Bezig met Dropbox…');
        }
        function showSaved() {
            var savedAt = (loadState() || {}).savedAt;
            show(savedAt ? 'Laatste backup: ' + formatDate(savedAt) : 'Nog geen gegevens om te bewaren');
        }
        function showExpired(changed) {
            show('Aanmelding bij Dropbox verlopen', changed && 'De backup in Dropbox is niet bijgewerkt: de aanmelding is verlopen.', 'Verbind opnieuw', signIn);
        }
        function showPermissionNeeded() {
            show('Toestemming van Dropbox nodig', 'Om eerdere backups te tonen heeft Vrij Loon nog een toestemming van Dropbox nodig.', 'Verbind opnieuw', signIn);
        }
        function showQuestion(text, button) {
            show('Backup niet bijgewerkt', text, button, function() { sync({ check: true, ask: true }); });
        }
        function showPasswordNeeded() {
            showQuestion('Er is nog geen backup in Dropbox: kies eerst een wachtwoord.', 'Kies wachtwoord');
        }
        function showChoiceNeeded() {
            showQuestion('De backup in Dropbox komt uit een andere browser of van een andere computer.', 'Bekijk');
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
                dialog.find('[data-dropbox="explanation"]').text(options.explanation);
                dialog.find('[data-dropbox="new"]').toggleClass('hidden', !options.isNew);
                fields.eq(0).attr('autocomplete', options.isNew ? 'new-password' : 'current-password');
                dialog.find('[data-dropbox="forgotten"]').toggleClass('hidden', !options.canForget).off('click').on('click', function() {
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
                dialog.off('.dropbox').one('shown.bs.modal.dropbox', function() {
                    fields.eq(0).trigger('focus');
                }).one('hidden.bs.modal.dropbox', function() {
                    fields.val('');
                    resolve(outcome);
                }).modal();
            });
        }

        // Resolves to a key that is not stored yet, or null
        function askNewPassword() {
            return passwordDialog({
                title: 'Kies een wachtwoord voor de backup',
                explanation: 'Met dit wachtwoord wordt de backup versleuteld voordat die naar Dropbox gaat. U hebt het nodig om de backup op een andere computer of in een andere browser terug te zetten.',
                isNew: true,
                check: function(password) { return dropboxApi.deriveKey(password); }
            });
        }

        // Resolves to { json }, 'forgotten' or null. options: ask, canForget, and isCopy for a copy from the history.
        // A copy can have an older password, so its key does not replace that of the current backup
        function open(header, options) {
            var storedKey;

            function openWith(key) {
                return dropboxApi.decrypt(header, key).then(app.unpack).then(function(json) { return { json: json }; });
            }
            return loadKey().then(function(key) {
                storedKey = key;
                if(!key || key.salt !== header.salt) throw dropboxApi.failure('password');
                return openWith(key);
            }).catch(function(e) {
                if(e.kind != 'password') throw e;
                return !options.ask ? null : passwordDialog({
                    title: 'Wachtwoord van de backup',
                    explanation: 'Voer het wachtwoord in van de backup van ' + formatDate(header.created) + '.' +
                        (options.isCopy ? ' Hebt u het wachtwoord later gewijzigd? Dan is hier het oude nodig.' : ''),
                    canForget: options.canForget,
                    check: function(password) {
                        return dropboxApi.deriveKey(password, header).then(function(key) {
                            return openWith(key).then(function(content) {
                                return options.isCopy && storedKey ? content : storeKey(key).then(function() { return content; });
                            });
                        });
                    }
                });
            });
        }

        // Resolves to 'restore', 'replace' or null
        function choiceDialog(text, canReplace) {
            return new Promise(function(resolve) {
                var dialog = find('choice'), choice = null;
                dialog.find('[data-dropbox="choice-text"]').text(text);
                dialog.find('[data-choice="replace"]').toggleClass('hidden', !canReplace);
                dialog.find('[data-choice]').off('click').on('click', function() {
                    choice = $(this).data('choice');
                    dialog.modal('hide');
                });
                dialog.off('.dropbox').one('hidden.bs.modal.dropbox', function() { resolve(choice); }).modal();
            });
        }

        function backupItem(backup, date, note) {
            return $('<div class="radio">').append($('<label>').append(
                $('<input type="radio" name="backup">').data('backup', backup),
                document.createTextNode(date + ' '),
                $('<small class="text-muted">').text(note || '')
            ));
        }

        // A button that shows or hides the other backups of the day under the item, and asks Dropbox for them the first time.
        // The current backup has an item of its own
        function versionsButton(item, backup, currentCreated, token) {
            var list = $('<div class="dropbox-versions hidden">').appendTo(item),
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
                client.versions(token, backup.dayPath).then(function(versions) {
                    versions = versions.filter(function(version) { return version.created != backup.created && version.created != currentCreated; });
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
        function listDialog(backups, token) {
            return new Promise(function(resolve) {
                var dialog = find('list'), chosen = null, shown = 0,
                    items = dialog.find('[data-dropbox="items"]').empty(),
                    more = dialog.find('[data-dropbox="more"]'),
                    current = backups.filter(function(backup) { return backup.current; })[0];

                function showMore() {
                    var added = backups.slice(shown, shown + LIST_PAGE).map(function(backup) {
                        var item = $('<div>').append(backupItem(backup, formatDate(backup.created), backup.current && 'huidige backup'));
                        if(backup.dayPath && Date.now() - new Date(backup.created) < VERSIONS_KEPT) {
                            item.children('.radio').append(versionsButton(item, backup, current && current.created, token));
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
                dialog.find('[data-dropbox="saved-first"]').toggleClass('hidden', app.snapshot().empty);
                dialog.find('form').off('submit').on('submit', function() {
                    chosen = items.find('input:checked').data('backup');
                    dialog.modal('hide');
                    return false;
                });
                dialog.off('.dropbox').one('shown.bs.modal.dropbox', function() {
                    items.find('input').first().trigger('focus');
                }).one('hidden.bs.modal.dropbox', function() { resolve(chosen); }).modal();
            });
        }

        function fingerprintOf(json) {
            return dropboxApi.sha256(app.fingerprint(json));
        }

        function encryptJson(json, key, created) {
            return app.pack(json).then(function(bytes) { return dropboxApi.encrypt(bytes, key, created); });
        }

        // Saves the current backup and then the copy of the day.
        // rev is the version that may be replaced, null if there is no backup yet.
        // newKey is stored only once the backup made with it is in Dropbox.
        // options.restoredFrom is the date of the backup that was just restored: it keeps that date and needs no copy
        function save(rev, options, newKey) {
            return (newKey ? Promise.resolve(newKey) : loadKey()).then(function(key) {
                return key || (options.ask ? askNewPassword().then(function(chosen) { return chosen && storeKey(chosen); }) : null);
            }).then(function(key) {
                var data = app.snapshot(), created = options.restoredFrom || new Date().toISOString(), text;

                function storeNewKey() {
                    return newKey && storeKey(newKey);
                }

                if(!key) return showPasswordNeeded();
                if(data.empty && !rev) return Promise.resolve(storeNewKey()).then(showSaved);

                showBusy();
                return encryptJson(data.json, key, created).then(function(encrypted) {
                    text = encrypted;
                    return client.upload((loadState() || {}).token, text, created, rev);
                }).then(function(newRev) {
                    // Without a fingerprint the data counts as changed, so that a copy that fails is tried again
                    if(loadState()) updateState({ rev: newRev, fingerprint: null, savedAt: created });
                    return storeNewKey();
                }).then(function() {
                    var state = loadState();
                    if(!state) return show();

                    return (options.restoredFrom ? Promise.resolve() : client.saveCopy(state.token, text, created)).then(function() {
                        return fingerprintOf(data.json);
                    }).then(function(fingerprint) {
                        if(loadState()) updateState({ fingerprint: fingerprint });
                        showSaved();
                    });
                });
            });
        }

        // First saves the data in this browser as the copy of the day, unless it is in Dropbox already.
        // If that fails, nothing is replaced
        function replaceData(json) {
            var data = app.snapshot(), created = new Date().toISOString();

            return fingerprintOf(data.json).then(function(fingerprint) {
                var state = loadState() || {};
                if(data.empty || fingerprint === state.fingerprint) return;

                return loadKey().then(function(key) {
                    return encryptJson(data.json, key, created);
                }).then(function(text) {
                    return client.saveCopy(state.token, text, created);
                });
            }).then(function() {
                if(app.snapshot().json !== data.json) throw dropboxApi.failure('changed', 'De gegevens in deze browser zijn intussen gewijzigd. Probeer het opnieuw');
                app.restore(json);
            });
        }

        // Dropbox has something else than this browser last saved
        function handleOtherVersion(remote, options) {
            var header = dropboxApi.readHeader(remote.text), empty = app.snapshot().empty;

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

                    return choiceDialog('In Dropbox staat een backup van ' + formatDate(header.created) + '. ' + (empty ?
                        'In deze browser staan nog geen gegevens.' :
                        'Die is anders dan de gegevens in deze browser. Terugzetten vervangt de gegevens in deze browser, die eerst in Dropbox worden bewaard; vervangen overschrijft de backup in Dropbox.'), !empty
                    ).then(function(choice) {
                        if(choice == 'replace') return save(remote.rev, options);
                        if(choice != 'restore') return showChoiceNeeded();

                        return replaceData(content.json).then(function() {
                            return fingerprintOf(app.snapshot().json);
                        }).then(function(fingerprint) {
                            updateState({ rev: remote.rev, fingerprint: fingerprint, savedAt: header.created });
                            app.notify('Backup teruggezet', 'Uit Dropbox, van ' + formatDate(header.created), 'success');
                            showSaved();
                        });
                    });
                });
            });
        }

        // Resolves to the date of the backup that was restored, or to nothing
        function chooseAndRestore() {
            var token = loadState().token, header;

            return client.list(token).then(function(backups) {
                if(backups.length) return listDialog(backups, token);
                app.notify('Niets terug te zetten', 'Er staat nog geen backup in Dropbox.', 'warning');
            }).then(function(backup) {
                return backup && client.download(token, backup.path).then(function(remote) {
                    if(!remote) throw dropboxApi.failure('dropbox', 'Deze backup staat niet meer in Dropbox');
                    header = dropboxApi.readHeader(remote.text);
                    return open(header, { ask: true, isCopy: !backup.current });
                }).then(function(content) {
                    return content && Promise.all([fingerprintOf(content.json), fingerprintOf(app.snapshot().json)]).then(function(fingerprints) {
                        if(fingerprints[0] === fingerprints[1]) {
                            app.notify('Niets terug te zetten', 'Deze backup is gelijk aan de gegevens in deze browser.', 'success');
                            return;
                        }
                        return replaceData(content.json).then(function() {
                            app.notify('Backup teruggezet', 'Uit Dropbox, van ' + formatDate(header.created), 'success');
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

                return key && save(loadState().rev, {}, key).then(notifyOutcome, function(e) {
                    return notifyOutcome().then(function() { throw e; });
                });
            });
        }

        // check: see whether Dropbox has another version; ask: dialogs may appear;
        // restore: the user wants to restore a backup; changePassword: the user wants to change the password
        function step(options) {
            var state = loadState(), data = app.snapshot();
            if(!state) return Promise.resolve(show());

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

                return client.download(state.token).then(function(remote) {
                    if(remote && (remote.rev !== state.rev || data.empty)) return handleOtherVersion(remote, options);
                    if(remote && !changed) return showSaved();
                    return save(remote ? remote.rev : null, options);
                });
            });
        }

        function sync(options) {
            if(busy) {
                pending = $.extend({}, pending, options);
                return;
            }
            busy = true;
            step(options).catch(function(e) {
                if(e.kind != 'conflict') throw e;
                return step({ check: true, ask: options.ask });
            }).catch(function(e) {
                if(e.kind == 'conflict') return showChoiceNeeded();
                if(e.kind == 'permission') return showPermissionNeeded();
                if(e.kind == 'signin') {
                    if(loadState()) updateState({ token: null });
                    return showExpired(true);
                }
                showQuestion('De backup naar Dropbox is niet gelukt. ' + e.message + (e.kind == 'file' ?
                    '. Hernoem of verwijder het bestand vrijloon-backup.json in Dropbox om opnieuw te beginnen.' : '.'), 'Probeer opnieuw');
            }).then(function() {
                var next = pending;
                busy = false;
                pending = null;
                if(next) sync(next);
            });
        }

        function signIn() {
            dropboxApi.createSignIn().then(function(attempt) {
                window.sessionStorage.setItem(SIGN_IN, JSON.stringify(attempt));
                window.location.assign(client.signInUrl(config.appKey, config.redirectUri, attempt));
            }).catch(function(e) {
                app.notify('Verbinden met Dropbox mislukt', e.message, 'danger');
            });
        }

        // After the return from Dropbox. Resolves to whether the user has just signed in
        function completeSignIn() {
            var answer = new URLSearchParams(window.location.search), attempt;
            if(!answer.has('state') || !(answer.has('code') || answer.has('error'))) return Promise.resolve(false);

            window.history.replaceState(null, '', window.location.pathname);
            attempt = JSON.parse(window.sessionStorage.getItem(SIGN_IN));
            window.sessionStorage.removeItem(SIGN_IN);

            return Promise.resolve().then(function() {
                if(!attempt || attempt.state !== answer.get('state')) throw new Error('De aanmelding is niet in dit tabblad begonnen. Probeer het opnieuw.');
                if(answer.get('error') == 'access_denied') throw new Error('U hebt geen toestemming gegeven.');
                if(!answer.has('code')) throw new Error(answer.get('error_description') || answer.get('error'));

                return client.exchangeCode(config.appKey, config.redirectUri, answer.get('code'), attempt.verifier);
            }).then(function(access) {
                // A minute to spare, so that the sign-in does not expire during an upload
                updateState({ token: access.token, expiresAt: Date.now() + (access.expiresIn - 60) * 1000 });
                return true;
            }).catch(function(e) {
                app.notify('Verbinden met Dropbox mislukt', e.message, 'danger');
                return false;
            });
        }

        function disconnect() {
            var token = (loadState() || {}).token;
            window.localStorage.removeItem(STATE);
            Promise.all([deleteKey(), token && client.revoke(token)]).then(function() {
                app.notify('Dropbox ontkoppeld', 'De backups blijven in uw Dropbox staan tot u ze verwijdert.', 'success');
            }).catch(function(e) {
                app.notify('Dropbox niet volledig ontkoppeld', e.message + '. Trek de toegang in bij de verbonden apps in uw Dropbox-account.', 'warning');
            });
            show();
        }

        function whenSignedIn(options) {
            return function() {
                if(isSignedIn(loadState())) sync(options); else signIn();
            };
        }

        var actions = {
            connect: signIn,
            restore: whenSignedIn({ ask: true, restore: true }),
            password: whenSignedIn({ ask: true, changePassword: true }),
            disconnect: disconnect
        };
        app.container.find('[data-dropbox-action]').on('click', function(event) {
            event.preventDefault();
            actions[$(this).data('dropbox-action')]();
        });
        $(window).on('online', function() { sync({ check: true }); });
        find('menu').removeClass('hidden');
        show();

        completeSignIn().then(function(signedIn) {
            sync({ check: true, ask: signedIn });
        });

        return {
            // After each change of the data. Waits a moment, since changes can follow each other closely
            changed: function() {
                clearTimeout(delay);
                delay = setTimeout(function() { sync({}); }, 1000);
            }
        };
    };
}(jQuery, window));
