// Signing in by leaving the page and coming back to it: OAuth 2 with PKCE, which needs no secret.
// config: redirectUri, the address of the page that is registered at the service
;(function(window) {
    "use strict";

    var sync = window.VrijLoonSync,
        failure = sync.failure;

    sync.redirect = function(id, config) {
        var stored = 'vrij-loon.' + id + '.sign-in';

        if(!/^(https:\/\/[^\/]+|http:\/\/localhost(:\d+)?)\/([^?#]*\/)?$/.test(config.redirectUri)) {
            throw new Error(id + '.redirectUri is geen https-adres dat eindigt op een /');
        }

        return {
            // The service returns only to that address, and another address has data of its own
            available: function() {
                return window.location.href.indexOf(config.redirectUri) === 0;
            },
            // address: that of the service, to which params are added. The page is left, so the promise is never resolved
            begin: function(address, params) {
                // The state begins with the service, since several can return to the same page
                var attempt = { verifier: sync.randomText(48), state: id + '.' + sync.randomText(16) };
                return sync.sha256(attempt.verifier).then(function(challenge) {
                    window.sessionStorage.setItem(stored, JSON.stringify(attempt));
                    window.location.assign(address + '?' + new URLSearchParams(Object.assign({
                        response_type: 'code',
                        redirect_uri: config.redirectUri,
                        code_challenge: challenge,
                        code_challenge_method: 'S256',
                        state: attempt.state
                    }, params)));
                    return new Promise(function() {});
                });
            },
            // Resolves to the parameters with which to get the access, or to null if the user did not just sign in at this service
            complete: function() {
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
        };
    };
}(window));
