// Content reads/writes go through our own Netlify Function
// (netlify/functions/github-content.js), which holds the real GitHub
// token as a server-side environment variable — the browser never sees
// it. Earlier approaches (Netlify's Git Gateway, then embedding the token
// directly in this page) both failed: Git Gateway hit a platform-level
// restriction, and GitHub's own secret-scanning auto-revoked the embedded
// token within moments of it being committed.
const API_ROOT = "/.netlify/functions/github-content?path=";
const FILES = ["choirs.html", "orchestras.html", "apply.html", "musical-directors.html", "contact.html"];
let fileCache = {}; // filename -> { content, sha }

// ---- Direct Identity API auth (no widget) ----
// This still gates who can get into the page at all (a real login is
// required), even though the GitHub writes above use the embedded token
// rather than this session once inside.
const SESSION_KEY = 'nsym_admin_session';

function getSession() {
  const raw = localStorage.getItem(SESSION_KEY);
  return raw ? JSON.parse(raw) : null;
}
function saveTokenResponse(data) {
  const expires_at = Date.now() + (data.expires_in * 1000) - 60000; // refresh 1 min early
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at
  }));
}
function clearSession() { localStorage.removeItem(SESSION_KEY); }

async function ensureValidToken() {
  const session = getSession();
  if (!session) return null;
  if (Date.now() < session.expires_at) return session.access_token;
  const res = await fetch('/.netlify/identity/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: session.refresh_token })
  });
  if (!res.ok) { clearSession(); return null; }
  const data = await res.json();
  saveTokenResponse(data);
  return data.access_token;
}

function showApp() {
  document.getElementById('login-gate').classList.add('hidden');
  document.getElementById('admin-app').classList.remove('hidden');
  init();
}

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('login-msg');
  msg.className = '';
  msg.textContent = 'Logging in…';
  const email = document.getElementById('login-email').value;
  const password = document.getElementById('login-password').value;
  try {
    const res = await fetch('/.netlify/identity/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'password', username: email, password: password })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error_description || err.msg || ('Login failed (' + res.status + ')'));
    }
    const data = await res.json();
    saveTokenResponse(data);
    msg.textContent = '';
    showApp();
  } catch (err) {
    msg.textContent = err.message;
    msg.className = 'error';
  }
});

// "Forgot password?" — asks Netlify Identity to email a recovery link. The
// link lands on the site root with #recovery_token=, index.html forwards it
// to accept-invite.html, and that page lets the person set a new password.
document.getElementById('forgot-link').addEventListener('click', async (e) => {
  e.preventDefault();
  const out = document.getElementById('forgot-msg');
  const email = document.getElementById('login-email').value.trim();
  if (!email) { out.textContent = 'Type your email address above first, then click "Forgot password?" again.'; return; }
  out.textContent = 'Sending…';
  try {
    await fetch('/.netlify/identity/recover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    });
  } catch (err) { /* same message either way; don't reveal which emails exist */ }
  out.textContent = 'If that email has an account, a reset link is on its way. Check your spam folder too.';
});

document.getElementById('logout-btn').addEventListener('click', () => {
  clearSession();
  location.reload();
});

// If already logged in from a previous visit, skip straight to the app
if (getSession()) showApp();

// Every call to the GitHub proxy carries the Identity access token — the
// function rejects anything without a valid one, so the login is enforced
// server-side, not just by hiding this page.
async function apiFetch(path, opts = {}) {
  const token = await ensureValidToken();
  if (!token) { clearSession(); location.reload(); throw new Error("Session expired — please log in again"); }
  const headers = Object.assign({}, opts.headers, { Authorization: "Bearer " + token });
  return fetch(API_ROOT + path, Object.assign({}, opts, { headers }));
}

async function loadFile(name) {
  const res = await apiFetch(name);
  if (!res.ok) throw new Error("Failed to load " + name + " (" + res.status + ")");
  const data = await res.json();
  // GitHub sends base64 of UTF-8 bytes; decode them as UTF-8 (atob alone gives
  // Latin-1, and saving that back double-encodes characters like — and · each time)
  const bytes = Uint8Array.from(atob(data.content.replace(/\n/g, "")), c => c.charCodeAt(0));
  const content = new TextDecoder("utf-8").decode(bytes);
  fileCache[name] = { content, sha: data.sha };
}

function getFieldValue(content, id) {
  const re = new RegExp('id="' + id + '"[^>]*>([\\s\\S]*?)<\\/(span|input)>', 'i');
  // For simple <span id="...">TEXT</span> fields
  const simple = new RegExp('id="' + id + '">([\\s\\S]*?)</span>', 'i');
  const m = content.match(simple);
  return m ? m[1] : null;
}

function getStatusValue(content, id) {
  // <span id="s-x"><span class="badge STATUS">LABEL</span> TEXT</span>
  const re = new RegExp('id="' + id + '"><span class="badge (\\w+)">\\w+</span>\\s*([\\s\\S]*?)</span>', 'i');
  const m = content.match(re);
  return m ? { status: m[1], text: m[2].trim() } : null;
}

function getDescValue(content, id) {
  // <div class="desc-edit" id="ID"> <p>...</p> <p>...</p> </div>
  const re = new RegExp('<div class="desc-edit" id="' + id + '">([\\s\\S]*?)</div>', 'i');
  const m = content.match(re);
  if (!m) return null;
  const paras = m[1].trim().split(/<\/p>\s*<p>/i).map(p =>
    p.replace(/^\s*<p>/i, '').replace(/<\/p>\s*$/i, '').trim()
  );
  return paras.join('\n\n');
}

function setDescValue(content, id, text) {
  const paras = text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const inner = '\n      ' + paras.map(p => '<p>' + p + '</p>').join('\n      ') + '\n      ';
  const re = new RegExp('(<div class="desc-edit" id="' + id + '">)([\\s\\S]*?)(</div>)', 'i');
  return content.replace(re, (m, a, b, c) => a + inner + c);
}

function getLinkValue(content, id) {
  // <a href="HREF" id="ID">TEXT</a>
  const re = new RegExp('<a href="([^"]*)" id="' + id + '">([^<]*)</a>', 'i');
  const m = content.match(re);
  return m ? { href: m[1], text: m[2] } : null;
}

function setLinkValue(content, id, href, text) {
  const re = new RegExp('(<a href=")[^"]*("\\s+id="' + id + '">)[^<]*(</a>)', 'i');
  return content.replace(re, (m, a, b, c) => a + href + b + text + c);
}

function populateForm() {
  document.querySelectorAll('[data-id]').forEach(el => {
    const file = el.dataset.file;
    const id = el.dataset.id;
    const type = el.dataset.type;
    const content = fileCache[file].content;
    if (type === "status-select") {
      const v = getStatusValue(content, id);
      if (v) el.value = v.status;
    } else if (type === "status-text") {
      const v = getStatusValue(content, id);
      if (v) el.value = v.text;
    } else if (type === "desc") {
      const v = getDescValue(content, id);
      if (v !== null) el.value = v;
    } else if (type === "email" || type === "phone") {
      const v = getLinkValue(content, id);
      if (v) el.value = v.text;
    } else if (type === "href") {
      const v = getLinkValue(content, id);
      if (v) el.value = v.href;
    } else if (type === "linktext") {
      const v = getLinkValue(content, id);
      if (v) el.value = v.text;
    } else {
      const v = getFieldValue(content, id);
      if (v !== null) el.value = v;
    }
  });
}

function applyEdits() {
  const edited = {};
  FILES.forEach(f => edited[f] = fileCache[f].content);

  // simple text fields
  document.querySelectorAll('input[type=text]:not([data-type])').forEach(el => {
    const file = el.dataset.file, id = el.dataset.id;
    const re = new RegExp('(id="' + id + '">)([\\s\\S]*?)(</span>)', 'i');
    edited[file] = edited[file].replace(re, (m, a, b, c) => a + el.value + c);
  });

  // status date label
  document.querySelectorAll('[data-type="text"]').forEach(el => {
    const file = el.dataset.file, id = el.dataset.id;
    const re = new RegExp('(id="' + id + '">)([\\s\\S]*?)(</span>)', 'i');
    edited[file] = edited[file].replace(re, (m, a, b, c) => a + el.value + c);
  });

  // description textareas
  document.querySelectorAll('textarea[data-type="desc"]').forEach(el => {
    const file = el.dataset.file, id = el.dataset.id;
    edited[file] = setDescValue(edited[file], id, el.value);
  });

  // email field: one input controls both mailto: href and displayed text
  document.querySelectorAll('input[data-type="email"]').forEach(el => {
    const file = el.dataset.file, id = el.dataset.id;
    const value = el.value.trim();
    edited[file] = setLinkValue(edited[file], id, "mailto:" + value, value);
  });

  // phone field: one input controls both tel: href (digits only) and displayed text
  document.querySelectorAll('input[data-type="phone"]').forEach(el => {
    const file = el.dataset.file, id = el.dataset.id;
    const value = el.value.trim();
    edited[file] = setLinkValue(edited[file], id, "tel:" + value.replace(/\D/g, ''), value);
  });

  // href/linktext pairs: two separate inputs sharing the same data-id
  const linkIds = [...new Set([...document.querySelectorAll('[data-type=href]')].map(e => e.dataset.id))];
  linkIds.forEach(id => {
    const hrefInput = document.querySelector('input[data-type=href][data-id="' + id + '"]');
    const textInput = document.querySelector('input[data-type=linktext][data-id="' + id + '"]');
    const file = hrefInput.dataset.file;
    edited[file] = setLinkValue(edited[file], id, hrefInput.value.trim(), textInput.value);
  });

  // status blocks: pair select + text by data-id
  const statusIds = [...new Set([...document.querySelectorAll('[data-type=status-select]')].map(e => e.dataset.id))];
  statusIds.forEach(id => {
    const select = document.querySelector('select[data-id="' + id + '"]');
    const text = document.querySelector('input[data-type=status-text][data-id="' + id + '"]');
    const file = select.dataset.file;
    const labelMap = { open: "Open", waitlist: "Waitlist", closed: "Closed" };
    const re = new RegExp('(id="' + id + '"><span class="badge )\\w+(">)\\w+(</span>\\s*)[\\s\\S]*?(</span>)', 'i');
    edited[file] = edited[file].replace(re, (m, a, b, c, d) =>
      a + select.value + b + labelMap[select.value] + c + text.value + d);
  });

  return edited;
}

async function saveFile(name, content, sha) {
  const res = await apiFetch(name, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "Update " + name + " via admin panel",
      content: btoa(unescape(encodeURIComponent(content))),
      sha: sha
    })
  });
  if (!res.ok) throw new Error("Failed to save " + name + " (" + res.status + ")");
}

document.getElementById('edit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('save-msg');
  msg.textContent = "Saving…";
  try {
    const edited = applyEdits();
    for (const file of FILES) {
      if (edited[file] !== fileCache[file].content) {
        await saveFile(file, edited[file], fileCache[file].sha);
      }
    }
    const photoPaths = Object.keys(pendingPhotos);
    for (const path of photoPaths) {
      await savePhoto(path, pendingPhotos[path].dataUrl);
      delete pendingPhotos[path];
    }
    document.querySelectorAll('.photo-field.changed').forEach(f => f.classList.remove('changed'));
    msg.textContent = "Saved! Live in about 10\u201330 seconds.";
    await init(); // refresh cache/sha for further edits
  } catch (err) {
    msg.textContent = "Error: " + err.message;
  }
});

async function init() {
  const loadMsg = document.getElementById('load-msg');
  loadMsg.textContent = "Loading current content…";
  loadMsg.classList.remove('hidden');
  try {
    for (const f of FILES) await loadFile(f);
    populateForm();
    loadMsg.classList.add('hidden');
    document.getElementById('edit-form').classList.remove('hidden');
  } catch (err) {
    loadMsg.textContent = "Couldn't load content: " + err.message + " — try logging out and back in, or let Carl know.";
  }
}

// ---- Photo uploads ----
const pendingPhotos = {}; // path -> { file, dataUrl }

document.querySelectorAll('#photo-grid input[type=file]').forEach(input => {
  input.addEventListener('change', () => {
    const file = input.files[0];
    if (!file) return;
    const path = input.dataset.path;
    const reader = new FileReader();
    reader.onload = () => {
      pendingPhotos[path] = { file, dataUrl: reader.result };
      const field = input.closest('.photo-field');
      field.querySelector('.thumb').src = reader.result;
      field.classList.add('changed');
    };
    reader.readAsDataURL(file);
  });
});

async function savePhoto(path, dataUrl) {
  const base64 = dataUrl.split(',')[1];
  // Need the current sha to update an existing file
  const getRes = await apiFetch(path);
  const sha = getRes.ok ? (await getRes.json()).sha : undefined;
  const body = { message: "Update " + path + " via admin panel", content: base64 };
  if (sha) body.sha = sha;
  const res = await apiFetch(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error("Failed to save " + path + " (" + res.status + ")");
}

