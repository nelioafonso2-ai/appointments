/* Microsoft app registration "Appointments" (personal accounts, SPA redirect https://nelioafonso2-ai.github.io/appointments/). Not a secret. */
window.APP_CONFIG = {
  CLIENT_ID: 'b184fb70-91dd-4a2d-bd7b-2f1c1053c784',
  // Must match the redirect URI registered with Microsoft exactly.
  REDIRECT_URI: location.origin + location.pathname.replace(/index\.html$/, ''),
  BACKFILL_YEARS: 3,
  SEARCH_TERMS: ['AXA', 'Doctors PA', 'appointment', 'consultation', 'claim', 'clinic', 'hospital', 'specialist', 'referral', 'x-ray', 'scan']
};
