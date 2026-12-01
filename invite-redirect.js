// Netlify's invite/recovery emails always link to the site root with a
// token in the URL hash — redirect straight to our own accept-invite
// page (which talks to Netlify Identity's API directly) rather than
// relying on Netlify's bundled widget, which has a bug where it tries
// to complete invite signups with an empty password automatically.
if (location.hash && /invite_token=|recovery_token=/.test(location.hash)) {
  location.replace('accept-invite.html' + location.hash);
}
