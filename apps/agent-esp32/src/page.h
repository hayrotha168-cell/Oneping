#pragma once
#include <pgmspace.h>

static const char PAGE[] PROGMEM = R"HTML(<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OnePing agent</title>
<link rel="icon" href="/logo.png">
<style>
*{box-sizing:border-box}
body{margin:0 auto;max-width:760px;padding:20px;font:15px/1.5 system-ui,sans-serif;color:#0a0a0a;background:#fff}
h1{display:flex;align-items:center;gap:10px;margin:0;font-size:20px}h2{margin:0 0 12px;font:600 12px ui-monospace,monospace;letter-spacing:.12em;text-transform:uppercase}
.sub{color:#666;font-size:13px}
.card{margin-top:16px;padding:16px;border:1px solid #ddd;border-radius:10px}
label{display:block;margin-top:12px;font-size:13px;color:#444}
input{display:block;width:100%;margin-top:4px;padding:9px 10px;font-size:16px;border:1px solid #bbb;border-radius:7px}
button{margin-top:14px;padding:9px 16px;font-size:15px;border:1px solid #000;border-radius:7px;background:#000;color:#fff;cursor:pointer}
button.plain{background:#fff;color:#000}button:disabled{opacity:.5}
table{width:100%;margin-top:10px;border-collapse:collapse}td{padding:7px 6px;border-top:1px solid #eee;font-size:14px;overflow-wrap:anywhere}
.mono{font-family:ui-monospace,monospace;font-size:13px}.right{text-align:right;white-space:nowrap}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;background:#a3a3a3}
.up{background:#16a34a}.down{background:#dc2626}.unstable{background:#d97706}
.msg{margin-top:12px;padding:10px 12px;border-radius:7px;background:#fef2f2;color:#991b1b;font-size:14px}
.msg.ok{background:#f0fdf4;color:#166534}[hidden]{display:none!important}
</style>
</head>
<body>
<h1><img src="/logo.png" width="40" height="40" alt="">OnePing agent</h1>
<div class="sub mono" id="info">Loading…</div>
<div class="msg" id="msg" role="status" hidden></div>

<form class="card" id="setup" hidden>
<h2>Connect to a site</h2>
<div class="sub">The install key is on the site's Install tab in the OnePing dashboard.</div>
<label>API URL<input name="api_url" required autocapitalize="off" spellcheck="false"></label>
<label>Install key<input name="install_key" required maxlength="64" autocapitalize="characters" autocomplete="off" spellcheck="false"></label>
<label id="pw">Choose a password for this page (8+ characters, user name: admin)<input name="password" type="password" minlength="8" maxlength="63" autocomplete="new-password"></label>
<label>WiFi name (optional: used when the LAN cable has no network)<input name="wifi_ssid" maxlength="32" autocapitalize="off" autocomplete="off"></label>
<label>WiFi password<input name="wifi_password" type="password" maxlength="63" autocomplete="off"></label>
<button>Connect</button>
</form>

<div id="main" hidden>
<div class="card"><h2 id="site"></h2><div id="sum"></div><table id="devices"></table></div>
<form class="card" id="wifi">
<h2>Backup WiFi</h2>
<div class="sub">Used only while the LAN cable has no network. Leave the name empty to turn it off.</div>
<label>WiFi name<input name="wifi_ssid" maxlength="32" autocapitalize="off" autocomplete="off"></label>
<label>WiFi password<input name="wifi_password" type="password" maxlength="63" autocomplete="off"></label>
<button class="plain">Save WiFi</button>
</form>
<form class="card" id="fw">
<h2>Firmware</h2>
<label>firmware.bin<input name="file" type="file" accept=".bin" required></label>
<button class="plain">Install</button>
<button class="plain" type="button" id="restart">Restart</button>
</form>
</div>

<script>
const $ = (id) => document.getElementById(id);
let note = null, filled = false;
const show = (text, ok) => {
  $('msg').hidden = !text; $('msg').textContent = text || ''; $('msg').className = ok ? 'msg ok' : 'msg';
};
async function post(path, body) {
  const form = body instanceof FormData;
  const res = await fetch(path, { method: 'POST',
    headers: form ? { 'X-OnePing': '1' } : { 'X-OnePing': '1', 'Content-Type': 'application/json' },
    body: form ? body : JSON.stringify(body || {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Error ' + res.status);
}
const cell = (row, text, cls) => {
  const td = row.insertCell(); td.textContent = text; if (cls) td.className = cls; return td;
};
function render(s) {
  const link = { lan: 'LAN cable', wifi: 'WiFi', none: 'no network' }[s.link];
  $('info').textContent = [s.hostname, 'v' + s.version, link + (s.ip ? ' ' + s.ip : '')].join(' · ');
  $('setup').hidden = s.registered; $('main').hidden = !s.registered;
  $('pw').hidden = s.has_password; $('setup').password.required = !s.has_password;
  if (!filled) {
    filled = true; $('setup').api_url.value = s.api_url;
    $('setup').wifi_ssid.value = $('wifi').wifi_ssid.value = s.wifi_ssid;
  }
  $('setup').querySelector('button').disabled = s.registering;
  if (note) show(note.text, note.ok);
  else if (s.registering) show(s.link === 'none' ? 'Waiting for the network…' : 'Connecting…', true);
  else if (s.message) show(s.message);
  else if (s.registered && !s.time_ok) show('Waiting for the time from the internet before monitoring starts.');
  else show('');
  if (!s.registered) return;
  const n = (k) => s.devices.filter((d) => d.status === k).length;
  $('site').textContent = s.site_name || 'Site';
  $('sum').textContent = `${n('up')} up · ${n('down')} down · ${n('unstable')} unstable · ` +
    `${s.connected ? 'API connected' : 'API offline'} · ${s.pending_events} events waiting` +
    (s.device_total > s.devices.length ? ` · only the first ${s.devices.length} of ${s.device_total} devices are monitored` : '');
  $('devices').replaceChildren();
  for (const d of s.devices) {
    const row = $('devices').insertRow();
    const dot = document.createElement('span'); dot.className = 'dot ' + d.status; dot.title = d.status;
    cell(row, '').append(dot);
    cell(row, d.name); cell(row, d.ip, 'mono');
    cell(row, d.latency_ms == null ? d.status : d.latency_ms + ' ms', 'mono right');
  }
}
async function refresh() {
  try {
    const res = await fetch('/api/status');
    if (res.status === 401) return location.reload();
    render(await res.json());
  } catch { show('Cannot reach the board. Still trying…'); }
}
const act = (form, fn) => form.addEventListener('submit', async (e) => {
  e.preventDefault(); note = null;
  const button = form.querySelector('button'); button.disabled = true;
  try { await fn(new FormData(form)); } catch (err) { note = { text: err.message }; }
  button.disabled = false; refresh();
});
act($('setup'), (f) => post('/api/setup', Object.fromEntries(f)));
act($('wifi'), async (f) => { await post('/api/wifi', Object.fromEntries(f)); note = { text: 'WiFi saved.', ok: true }; });
act($('fw'), async (f) => {
  note = { text: 'Installing. Keep the power on…', ok: true }; show(note.text, true);
  await post('/api/firmware', f);
  note = { text: 'Installed. The board is restarting…', ok: true }; setTimeout(() => location.reload(), 15000);
});
$('restart').addEventListener('click', () => post('/api/restart').then(
  () => { note = { text: 'Restarting…', ok: true }; setTimeout(() => location.reload(), 10000); },
  (err) => { note = { text: err.message }; }).then(refresh));
refresh(); setInterval(refresh, 5000);
</script>
</body>
</html>
)HTML";
