/* Microsoft sign-in (OAuth 2.0 + PKCE) straight from the phone. No server in between. */
(function () {
  'use strict';
  const AUTH = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
  const SCOPE = 'openid offline_access Mail.Read';
  const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const rand = n => b64url(crypto.getRandomValues(new Uint8Array(n)));

  let accessToken = null, accessExpiry = 0;

  const Auth = {
    async signIn() {
      const c = window.APP_CONFIG;
      const verifier = rand(48), state = rand(16);
      const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      sessionStorage.setItem('pkce', JSON.stringify({ verifier, state }));
      const p = new URLSearchParams({
        client_id: c.CLIENT_ID, response_type: 'code', redirect_uri: c.REDIRECT_URI, response_mode: 'query',
        scope: SCOPE, state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account'
      });
      location.assign(`${AUTH}/authorize?${p}`);
    },
    // Called on page load: picks up ?code= from Microsoft and clears it from the address bar.
    takeRedirect() {
      const q = new URLSearchParams(location.search);
      if (!q.has('code') && !q.has('error')) return null;
      history.replaceState(null, '', location.pathname);
      const saved = JSON.parse(sessionStorage.getItem('pkce') || 'null');
      sessionStorage.removeItem('pkce');
      if (q.has('error')) return { error: q.get('error_description') || q.get('error') };
      if (!saved || saved.state !== q.get('state')) return { error: 'Sign-in check failed. Please try again.' };
      return { code: q.get('code'), verifier: saved.verifier };
    },
    async redeem(code, verifier) {
      return token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: window.APP_CONFIG.REDIRECT_URI });
    },
    async refresh(refreshToken) {
      return token({ grant_type: 'refresh_token', refresh_token: refreshToken, redirect_uri: window.APP_CONFIG.REDIRECT_URI });
    },
    getAccess() { return Date.now() < accessExpiry - 60000 ? accessToken : null; },
    clear() { accessToken = null; accessExpiry = 0; }
  };

  async function token(fields) {
    const body = new URLSearchParams({ client_id: window.APP_CONFIG.CLIENT_ID, scope: SCOPE, ...fields });
    const r = await fetch(`${AUTH}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    const j = await r.json();
    if (!r.ok) { const e = new Error(j.error_description || j.error || 'Sign-in failed'); e.code = j.error; throw e; }
    accessToken = j.access_token;
    accessExpiry = Date.now() + (j.expires_in || 3600) * 1000;
    return j.refresh_token || null; // new refresh token (they rotate)
  }

  window.Auth = Auth;
})();
