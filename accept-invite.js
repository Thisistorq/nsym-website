function getTokenFromHash() {
  const hash = location.hash.replace(/^#/, '');
  const params = new URLSearchParams(hash);
  const invite = params.get('invite_token');
  const recovery = params.get('recovery_token');
  if (invite) return { type: 'signup', token: invite };
  if (recovery) return { type: 'recovery', token: recovery };
  return null;
}

function saveSession(data) {
  const expires_at = Date.now() + (data.expires_in * 1000) - 60000;
  localStorage.setItem('nsym_admin_session', JSON.stringify({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: expires_at
  }));
}

const info = getTokenFromHash();
const msg = document.getElementById('msg');

if (!info) {
  document.getElementById('heading').textContent = 'Link not recognized';
  document.getElementById('subheading').textContent = "This doesn't look like a valid invite or password-reset link. Use “Forgot password?” on the admin login page for a fresh one, or email hello@torqweb.nz.";
  document.getElementById('accept-form').style.display = 'none';
} else if (info.type === 'recovery') {
  document.getElementById('subheading').textContent = 'Choose a new password for your admin account.';
}

document.getElementById('accept-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const p1 = document.getElementById('password').value;
  const p2 = document.getElementById('password2').value;
  msg.className = '';
  if (p1 !== p2) {
    msg.textContent = "Passwords don't match.";
    msg.className = 'error';
    return;
  }
  msg.textContent = 'Setting your password…';
  try {
    const res = await fetch('/.netlify/identity/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: info.type, token: info.token, password: p1 })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error_description || err.msg || ('Request failed (' + res.status + ')'));
    }
    const data = await res.json();
    // GoTrue only applies `password` on /verify for invite (signup)
    // confirmations. For a "forgot password" recovery token it just logs
    // the user in and silently ignores the password, so the person gets in
    // once and then can't log back in. Always set the password explicitly
    // with the fresh access token so both flows really save it.
    const setRes = await fetch('/.netlify/identity/user', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + data.access_token },
      body: JSON.stringify({ password: p1 })
    });
    if (!setRes.ok) {
      const err = await setRes.json().catch(() => ({}));
      throw new Error(err.error_description || err.msg || ('Could not save password (' + setRes.status + ')'));
    }
    saveSession(data);
    msg.textContent = 'Success — taking you to the admin page…';
    msg.className = 'success';
    setTimeout(() => { location.href = 'admin.html'; }, 900);
  } catch (err) {
    msg.textContent = 'Error: ' + err.message + ' — if this keeps happening, use "Forgot password?" on the admin login page for a fresh link, or email hello@torqweb.nz.';
    msg.className = 'error';
  }
});
