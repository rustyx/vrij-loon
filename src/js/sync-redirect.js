// Signing in by leaving the page and coming back to it: OAuth 2 with PKCE
;(function(window) {
    "use strict";

    var sync = window.VrijLoonSync,
        failure = sync.failure;

    // id: that of the service. config: redirectUri, the address of the page that is registered at the service.
    // provider: name, that of the company; signInUrl and signInParams, of its page to sign in; tokenUrl and tokenParams, of where to get the access
    sync.redirect = function(id, config, provider) {
        var stored = 'vrij-loon.' + id + '.sign-in';

        if(!/^(https:\/\/[^\/]+|http:\/\/localhost(:\d+)?)\/([^?#]*\/)?$/.test(config.redirectUri)) {
            throw new Error(id + '.redirectUri is geen https-adres dat eindigt op een /');
        }

        // Only a 'signin' failure means that the user has to sign in again. After any other the refresh token may still be good
        function requestAccess(grant) {
            return window.fetch(provider.tokenUrl, {
                method: 'POST',
                body: new URLSearchParams(Object.assign(grant, provider.tokenParams))
            }).catch(function() {
                throw failure('network', provider.name + ' is niet bereikbaar');
            }).then(function(response) {
                return response.json().catch(function() { return {}; }).then(function(answer) {
                    if(answer.error == 'invalid_grant' || answer.error == 'interaction_required') throw failure('signin', 'De aanmelding bij ' + provider.name + ' is verlopen');
                    if(!response.ok) throw failure('service', provider.name + ' gaf een fout (' + response.status + ') bij de aanmelding: ' + String(answer.error_description || answer.error || '').substr(0, 200));
                    if(!answer.access_token || !(answer.expires_in > 0)) throw failure('service', provider.name + ' gaf een onverwacht antwoord op de aanmelding');
                    return { token: answer.access_token, expiresIn: Number(answer.expires_in), refreshToken: answer.refresh_token, scope: answer.scope };
                });
            });
        }

        // Resolves to the parameters with which to get the access, or to null if the user did not just sign in at this service
        function complete() {
            var answer = new URLSearchParams(window.location.search), attempt;
            if(String(answer.get('state')).indexOf(id + '.') !== 0 || !(answer.has('code') || answer.has('error'))) return Promise.resolve(null);

            window.history.replaceState(null, '', window.location.pathname);
            attempt = JSON.parse(window.sessionStorage.getItem(stored));
            window.sessionStorage.removeItem(stored);

            return Promise.resolve().then(function() {
                if(!attempt || attempt.state !== answer.get('state')) throw failure('service', 'De aanmelding is niet in dit tabblad begonnen. Probeer het opnieuw.');
                if(answer.get('error') == 'access_denied') throw failure('service', 'U hebt geen toestemming gegeven.');
                if(!answer.has('code')) throw failure('service', answer.get('error_description') || answer.get('error'));

                return { grant_type: 'authorization_code', code: answer.get('code'), code_verifier: attempt.verifier, redirect_uri: config.redirectUri };
            });
        }

        // These are explained in sync-dropbox.js
        return {
            // The service returns only to that address, and another address has data of its own
            available: function() {
                return window.location.href.indexOf(config.redirectUri) === 0;
            },
            signIn: function() {
                // The state begins with the service, since several can return to the same page
                var attempt = { verifier: sync.randomText(48), state: id + '.' + sync.randomText(16) };
                return sync.sha256(attempt.verifier).then(function(challenge) {
                    window.sessionStorage.setItem(stored, JSON.stringify(attempt));
                    window.location.assign(provider.signInUrl + '?' + new URLSearchParams(Object.assign({
                        response_type: 'code',
                        redirect_uri: config.redirectUri,
                        code_challenge: challenge,
                        code_challenge_method: 'S256',
                        state: attempt.state
                    }, provider.signInParams)));
                    return new Promise(function() {});
                });
            },
            completeSignIn: function() {
                return complete().then(function(grant) {
                    return grant && requestAccess(grant).then(function(access) {
                        // Without it the sign-in would end within hours
                        if(!access.refreshToken) throw failure('service', provider.name + ' gaf geen blijvende toegang');
                        return access;
                    });
                });
            },
            refresh: function(refreshToken) {
                return requestAccess({ grant_type: 'refresh_token', refresh_token: refreshToken });
            }
        };
    };
}(window));
