// Developer tools, quick toggles, mic mute, and service checks. Everything here runs only when asked
// (a tab is open or a button is pressed), except the optional health checks, which run on a slow timer.
const { execFile, exec } = require('child_process');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const si = require('systeminformation');

const isWin = process.platform === 'win32';

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: opts.timeout || 8000, maxBuffer: 4 * 1024 * 1024 },
      (err, out) => resolve({ err, out: String(out || '') }));
  });
}
const enc = (s) => Buffer.from(s, 'utf16le').toString('base64');
const ps = (script, timeout) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc(script)], { timeout: timeout || 15000 });

/* ---------------- system-wide microphone mute (Windows Core Audio) ---------------- */
const CS_MIC = `
using System;
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int NotImpl1(); int NotImpl2();
  int GetChannelCount(out int c);
  int SetMasterVolumeLevel(float l, ref Guid g);
  int SetMasterVolumeLevelScalar(float l, ref Guid g);
  int GetMasterVolumeLevel(out float l);
  int GetMasterVolumeLevelScalar(out float l);
  int SetChannelVolumeLevel(uint n, float l, ref Guid g);
  int SetChannelVolumeLevelScalar(uint n, float l, ref Guid g);
  int GetChannelVolumeLevel(uint n, out float l);
  int GetChannelVolumeLevelScalar(uint n, out float l);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid g);
  int GetMute(out bool m);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int ctx, IntPtr p, out IAudioEndpointVolume v); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int NotImpl1(); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d); }
[ComImport, Guid("BCDE0395-E52F-4F9F-9BA0-0E42E9F86BA0")] class MMDeviceEnumeratorComObject { }
public class Mic {
  public static string State(bool toggle) {
    var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
    IMMDevice dev; en.GetDefaultAudioEndpoint(1, 0, out dev);
    Guid iid = typeof(IAudioEndpointVolume).GUID; IAudioEndpointVolume v;
    dev.Activate(ref iid, 23, IntPtr.Zero, out v);
    bool m; v.GetMute(out m);
    if (toggle) { Guid g = Guid.Empty; v.SetMute(!m, ref g); m = !m; }
    return m ? "muted" : "live";
  }
}
`;
async function micMute(action) {
  if (!isWin) return null;
  const script = "Add-Type -TypeDefinition @'\n" + CS_MIC + "\n'@\n[Mic]::State(" + (action === 'toggle' ? '$true' : '$false') + ')';
  const { out } = await ps(script, 20000);
  const t = out.trim().split(/\r?\n/).pop();
  return t === 'muted' || t === 'live' ? t : null;
}

/* ---------------- quick toggles: dark mode, Wi-Fi, Bluetooth ---------------- */
const REG_THEME = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';
async function darkMode(toggle) {
  if (!isWin) return null;
  const q = await run('reg', ['query', REG_THEME, '/v', 'AppsUseLightTheme']);
  const m = q.out.match(/AppsUseLightTheme\s+REG_DWORD\s+0x([0-9a-fA-F]+)/);
  let dark = m ? parseInt(m[1], 16) === 0 : false;
  if (toggle) {
    const v = dark ? '1' : '0';
    await run('reg', ['add', REG_THEME, '/v', 'AppsUseLightTheme', '/t', 'REG_DWORD', '/d', v, '/f']);
    await run('reg', ['add', REG_THEME, '/v', 'SystemUsesLightTheme', '/t', 'REG_DWORD', '/d', v, '/f']);
    dark = !dark;
  }
  return dark;
}

const radioScript = (kind, toggle) => `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
Function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
[Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Radios.RadioAccessStatus,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
Await ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus]) | Out-Null
$list = [System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]]
$radios = Await ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) $list
$r = $radios | Where-Object { $_.Kind -eq '${kind}' } | Select-Object -First 1
if (-not $r) { 'none'; return }
if (${toggle ? '$true' : '$false'}) {
  $new = if ($r.State -eq 'On') { 'Off' } else { 'On' }
  Await ($r.SetStateAsync($new)) ([Windows.Devices.Radios.RadioAccessStatus]) | Out-Null
  $radios = Await ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) $list
  $r = $radios | Where-Object { $_.Kind -eq '${kind}' } | Select-Object -First 1
}
$r.State.ToString()
`;
// Returns true (on), false (off) or null (no such radio / not available).
async function radio(kind, toggle) {
  if (!isWin || !['WiFi', 'Bluetooth'].includes(kind)) return null;
  const { out } = await ps(radioScript(kind, !!toggle), 20000);
  const t = out.trim().split(/\r?\n/).pop();
  return t === 'On' ? true : t === 'Off' ? false : null;
}

/* ---------------- ports: what is listening on this machine ---------------- */
let isProtected = () => false;
function setProtectedCheck(fn) { isProtected = fn; }

async function ports() {
  try {
    const conns = await si.networkConnections();
    const seen = new Set(), out = [];
    for (const c of conns) {
      if (c.state !== 'LISTEN' || !c.localPort || c.localPort < 1024) continue;
      const a = String(c.localAddress || '');
      if (!['127.0.0.1', '::1', '0.0.0.0', '::', 'localhost'].includes(a)) continue;
      if (seen.has(c.localPort)) continue;
      const proc = String(c.process || '').replace(/\.exe$/i, '');
      if (!proc || isProtected(proc)) continue;
      seen.add(c.localPort);
      out.push({ port: c.localPort, proc, pid: c.pid || 0, local: a === '127.0.0.1' || a === '::1' });
    }
    return out.sort((x, y) => x.port - y.port).slice(0, 14);
  } catch { return []; }
}

/* ---------------- docker ---------------- */
const NAME_OK = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
async function dockerList() {
  const { err, out } = await run('docker', ['ps', '-a', '--format', '{{.Names}}|{{.State}}|{{.Image}}|{{.Ports}}'], { timeout: 6000 });
  if (err) return null;                       // docker missing or the engine is not running
  return out.split(/\r?\n/).filter(Boolean).slice(0, 12).map((l) => {
    const [name, state, image, ports] = l.split('|');
    return { name, running: state === 'running', state, image, ports: ports || '' };
  });
}
async function dockerAct(action, name) {
  if (!['start', 'stop', 'restart'].includes(action) || !NAME_OK.test(String(name))) return false;
  const { err } = await run('docker', [action, name], { timeout: 30000 });
  return !err;
}

/* ---------------- git (read-only) ---------------- */
async function gitStatus(repo) {
  if (!repo) return null;
  const { err, out } = await run('git', ['-C', repo, 'status', '--porcelain=v1', '-b'], { timeout: 8000 });
  if (err) return { name: path.basename(repo), error: 'Not a git repository, or git is not installed' };
  const lines = out.split(/\r?\n/).filter(Boolean);
  const head = (lines[0] || '').replace(/^## /, '');
  const branch = head.replace(/^No commits yet on /, '').split('...')[0].trim();
  const ahead = (head.match(/ahead (\d+)/) || [])[1];
  const behind = (head.match(/behind (\d+)/) || [])[1];
  return { name: path.basename(repo), branch, ahead: +ahead || 0, behind: +behind || 0, changed: Math.max(0, lines.length - 1) };
}

/* ---------------- your own commands (npm test, build, ...) ---------------- */
function runCommand(cmd, cwd) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    exec(cmd, { cwd: cwd || os.homedir(), timeout: 10 * 60 * 1000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      const tail = (String(stdout) + '\n' + String(stderr)).trim().split(/\r?\n/).slice(-3).join('\n').slice(0, 400);
      resolve({ ok: !err, ms: Date.now() - t0, tail });
    });
  });
}

/* ---------------- service health ---------------- */
function checkUrl(url) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    try {
      const lib = url.toLowerCase().startsWith('https') ? https : http;
      const req = lib.get(url, { timeout: 5000 }, (res) => { res.resume(); finish({ ok: res.statusCode < 500, status: res.statusCode, ms: Date.now() - t0 }); });
      req.on('timeout', () => { req.destroy(); finish({ ok: false, status: 0, ms: 5000 }); });
      req.on('error', () => finish({ ok: false, status: 0, ms: Date.now() - t0 }));
    } catch { finish({ ok: false, status: 0, ms: 0 }); }
  });
}

module.exports = { micMute, darkMode, radio, ports, dockerList, dockerAct, gitStatus, runCommand, checkUrl, setProtectedCheck };
