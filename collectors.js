const si = require('systeminformation');
const { execFile, spawn } = require('child_process');
const os = require('os');

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 7000, maxBuffer: 8 * 1024 * 1024 },
      (err, out) => resolve(err ? '' : String(out)));
  });
}

const clean = (n) => String(n || '').replace(/\.exe$/i, '');
const IGNORE = new Set(['system', 'registry', 'memory compression', 'idle', 'system idle process', 'secure system', 'vmmem']);
const PROTECTED = new Set([
  'system', 'registry', 'explorer', 'svchost', 'csrss', 'winlogon', 'wininit', 'services', 'lsass', 'dwm',
  'smss', 'fontdrvhost', 'sihost', 'taskhostw', 'runtimebroker', 'searchhost', 'startmenuexperiencehost',
  'systemd', 'init', 'launchd', 'kernel_task', 'finder', 'windowserver', 'loginwindow',
  'electron', 'status island',
  'msmpeng', 'nissrv', 'securityhealthservice', 'sgrmbroker', 'searchindexer', 'searchprotocolhost', 'audiodg',
  'wmiprvse', 'dllhost', 'conhost', 'ctfmon', 'spoolsv', 'lsaiso', 'unsecapp', 'textinputhost', 'shellexperiencehost',
  'applicationframehost', 'systemsettings', 'widgets', 'wudfhost', 'dasHost', 'compattelrunner'
].map((x) => x.toLowerCase()));
const isProtected = (n) => PROTECTED.has(String(n || '').toLowerCase());

let lastProcs = new Map(); // pid -> { name, path }

/* ---------------- memory: your installed apps only ---------------- */
const HELPERS = new Set([
  'msedgewebview2', 'backgroundtaskhost', 'crashpad_handler', 'openconsole', 'smartscreen', 'phoneexperiencehost',
  'gamebarpresencewriter', 'yourphone', 'widgetservice', 'userinit', 'consent', 'wermgr', 'werfault', 'taskmgr',
  'securityhealthsystray', 'rtkauduservice64', 'nvcontainer', 'nvdisplay.container', 'nvidia share', 'igfxem', 'igfxtray'
]);
// Windows paths that hold drivers, runtimes and built-in components rather than apps you chose to install.
const WIN_SYSTEM_PATH = /\\(windows defender|microsoft\\edgewebview|microsoft\\edgeupdate|common files|microsoft shared|windows kits|windows security|windowsapps\\microsoft\.(?!windowsterminal)|nvidia|intel|realtek|amd\\|waves|dolby|microsoft update health)/;
const FRIENDLY = {
  chrome: 'Chrome', brave: 'Brave', msedge: 'Edge', firefox: 'Firefox', opera: 'Opera', vivaldi: 'Vivaldi',
  code: 'VS Code', claude: 'Claude', node: 'Node.js', slack: 'Slack', discord: 'Discord', spotify: 'Spotify',
  teams: 'Teams', 'ms-teams': 'Teams', zoom: 'Zoom', figma: 'Figma', notion: 'Notion', docker: 'Docker',
  'docker desktop': 'Docker Desktop', winword: 'Word', excel: 'Excel', powerpnt: 'PowerPoint', outlook: 'Outlook',
  windowsterminal: 'Terminal', postman: 'Postman', whatsapp: 'WhatsApp', telegram: 'Telegram', steam: 'Steam',
  obs64: 'OBS', onedrive: 'OneDrive', cursor: 'Cursor', java: 'Java', python: 'Python'
};
const prettyName = (n) => FRIENDLY[String(n).toLowerCase()] || (n.charAt(0).toUpperCase() + n.slice(1));
const ME = (() => { try { return os.userInfo().username.toLowerCase(); } catch { return ''; } })();

async function memory() {
  const [mem, procs] = await Promise.all([si.mem(), si.processes()]);
  const list = procs.list;
  // Only trust a filter if the system actually reports the data it needs.
  const havePaths = list.some((p) => p.path);
  const haveUsers = !!ME && list.some((p) => p.user && String(p.user).toLowerCase().includes(ME));

  const isUserApp = (p) => {
    const name = clean(p.name).toLowerCase();
    if (!name || IGNORE.has(name) || HELPERS.has(name) || PROTECTED.has(name)) return false;
    if (haveUsers && !(p.user && String(p.user).toLowerCase().includes(ME))) return false;
    const path = String(p.path || '').toLowerCase();
    if (havePaths) {
      if (!path) return false;
      if (isWin && (/^[a-z]:\\windows\\/.test(path) || WIN_SYSTEM_PATH.test(path))) return false;
      if (isMac && !/(\/applications\/|^\/users\/)/.test(path)) return false;
      if (!isWin && !isMac && /^\/(usr\/(lib|libexec|sbin)|lib|sbin)\//.test(path)) return false;
    }
    return true;
  };

  const groups = new Map();
  const pmap = new Map();
  for (const p of list) {
    const name = clean(p.name);
    if (!name) continue;
    pmap.set(p.pid, { name, path: p.path || '' });
    if (!isUserApp(p)) continue;
    const g = groups.get(name) || { name, kb: 0, cpu: 0, pids: [] };
    g.kb += p.memRss || 0;
    g.cpu += p.cpu || 0;
    g.pids.push(p.pid);
    groups.set(name, g);
  }
  lastProcs = pmap;
  const GB = 1024 * 1024 * 1024;
  const rows = [...groups.values()].sort((a, b) => b.kb - a.kb)
    .map((g) => ({ name: g.name, label: prettyName(g.name), gb: g.kb / 1024 / 1024, cpu: g.cpu, count: g.pids.length }));
  return {
    totalGB: mem.total / GB,
    usedGB: (mem.total - mem.available) / GB,
    appsGB: rows.reduce((t, r) => t + r.gb, 0),
    apps: rows.slice(0, 6),
    cpuApps: [...rows].sort((a, b) => b.cpu - a.cpu).filter((r) => r.cpu > 0.2).slice(0, 6),
    names: rows.map((r) => r.name)
  };
}

/* ---------------- privacy: camera / mic / location ---------------- */
function prettyConsentKey(line) {
  let seg = line.trim().split('\\').pop();
  if (seg.includes('#')) seg = seg.split('#').pop();          // NonPackaged apps: C:#path#App.exe
  else if (seg.includes('_')) seg = seg.split('_')[0];         // Store apps: Publisher.App_hash
  seg = clean(seg);
  return seg.replace(/^Microsoft\./, '');
}

async function winConsent(capability) {
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\' + capability;
  const out = await run('reg', ['query', key, '/s']);
  const names = new Set();
  let cur = null, start = 0n, stop = 0n;
  const flush = () => { if (cur && start > 0n && stop === 0n) names.add(cur); };
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith('HKEY_')) { flush(); start = 0n; stop = 0n; cur = prettyConsentKey(line); continue; }
    let m = line.match(/LastUsedTimeStart\s+REG_QWORD\s+(0x[0-9a-fA-F]+)/);
    if (m) start = BigInt(m[1]);
    m = line.match(/LastUsedTimeStop\s+REG_QWORD\s+(0x[0-9a-fA-F]+)/);
    if (m) stop = BigInt(m[1]);
  }
  flush();
  return [...names];
}

async function privacy() {
  if (isWin) {
    const [camera, mic, location] = await Promise.all([winConsent('webcam'), winConsent('microphone'), winConsent('location')]);
    return { camera, mic, location };
  }
  if (!isMac) {
    const cam = await run('sh', ['-c', "lsof /dev/video* 2>/dev/null | awk 'NR>1{print $1}' | sort -u"]);
    const mic = await run('sh', ['-c', "pactl list source-outputs 2>/dev/null | grep 'application.name' | sed 's/.*= \"//;s/\"$//' | sort -u"]);
    const split = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);
    return { camera: split(cam), mic: split(mic), location: [] };
  }
  return { camera: [], mic: [], location: [] }; // macOS exposes no simple per-app indicator
}

/* ---------------- media (now playing) ---------------- */
function psEncode(script) { return Buffer.from(script, 'utf16le').toString('base64'); }

const PS_PRELUDE = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
Function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$s = $mgr.GetCurrentSession()
if ($s -eq $null) { return }
`;

const PS_READ = PS_PRELUDE + `
$p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
$i = $s.GetPlaybackInfo()
$t = $s.GetTimelineProperties()
$age = 0
try { $age = ((Get-Date).ToUniversalTime() - $t.LastUpdatedTime.UtcDateTime).TotalSeconds } catch {}
@{ title=$p.Title; artist=$p.Artist; status=$i.PlaybackStatus.ToString(); pos=$t.Position.TotalSeconds; dur=$t.EndTime.TotalSeconds; age=$age } | ConvertTo-Json -Compress
`;

const PS_CMD = { toggle: 'TryTogglePlayPauseAsync', next: 'TrySkipNextAsync', prev: 'TrySkipPreviousAsync' };

const PS_ART = PS_PRELUDE + `
$p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
if ($p.Thumbnail -eq $null) { return }
[Windows.Storage.Streams.IRandomAccessStreamWithContentType,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataReader,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
$stream = Await ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
$size = [uint32]$stream.Size
if ($size -le 0 -or $size -gt 3000000) { return }
$reader = [Windows.Storage.Streams.DataReader]::new($stream.GetInputStreamAt(0))
Await ($reader.LoadAsync($size)) ([uint32]) | Out-Null
$bytes = New-Object byte[] $size
$reader.ReadBytes($bytes)
[Convert]::ToBase64String($bytes)
`;

// Album art of whatever is playing (Windows only). Returns base64 or null.
async function mediaArt() {
  if (!isWin) return null;
  try {
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', psEncode(PS_ART)]);
    const t = out.trim();
    return t.length > 100 ? t : null;
  } catch { return null; }
}

let macApp = null;

async function media() {
  try {
    if (isWin) {
      const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', psEncode(PS_READ)]);
      if (!out.trim()) return null;
      const j = JSON.parse(out.trim());
      if (!j.title) return null;
      const playing = j.status === 'Playing';
      const dur = j.dur || 0;
      // Browsers report the position once, then stop. Add the time since that report so the bar keeps moving.
      const age = j.age > 0 && j.age < 86400 ? j.age : 0;
      let pos = (j.pos || 0) + (playing ? age : 0);
      if (dur > 0) pos = Math.min(pos, dur);
      return { title: j.title, artist: j.artist || '', playing, pos, dur };
    }
    if (isMac) {
      for (const name of ['Spotify', 'Music']) {
        const running = await run('osascript', ['-e', `application "${name}" is running`]);
        if (running.trim() !== 'true') continue;
        const out = await run('osascript', ['-e',
          `tell application "${name}" to return (name of current track) & "|" & (artist of current track) & "|" & (player state as string) & "|" & (player position as string) & "|" & (duration of current track as string)`]);
        const [title, artist, state, pos, dur] = out.trim().split('|');
        if (!title) continue;
        macApp = name;
        return { title, artist, playing: state === 'playing', pos: parseFloat(pos) || 0, dur: (parseFloat(dur) || 0) / (name === 'Spotify' ? 1000 : 1) };
      }
      return null;
    }
    const out = await run('playerctl', ['metadata', '--format', '{{title}}|{{artist}}|{{status}}|{{position}}|{{mpris:length}}']);
    if (!out.trim()) return null;
    const [title, artist, status, pos, len] = out.trim().split('|');
    return { title, artist, playing: status === 'Playing', pos: (parseFloat(pos) || 0) / 1e6, dur: (parseFloat(len) || 0) / 1e6 };
  } catch { return null; }
}

async function mediaControl(cmd) {
  try {
    if (cmd.startsWith('seek:')) {
      const sec = Number(cmd.slice(5));
      if (!Number.isFinite(sec) || sec < 0 || sec > 86400) return;
      if (isWin) {
        await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
          psEncode(PS_PRELUDE + `Await ($s.TryChangePlaybackPositionAsync([long](${Math.round(sec)} * 10000000))) ([bool]) | Out-Null`)]);
      } else if (isMac) {
        if (macApp) await run('osascript', ['-e', `tell application "${macApp}" to set player position to ${Math.round(sec)}`]);
      } else {
        await run('playerctl', ['position', String(Math.round(sec))]);
      }
      return;
    }
    if (isWin) {
      const method = PS_CMD[cmd];
      if (!method) return;
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
        psEncode(PS_PRELUDE + `Await ($s.${method}()) ([bool]) | Out-Null`)]);
    } else if (isMac) {
      const verb = { toggle: 'playpause', next: 'next track', prev: 'previous track' }[cmd];
      if (verb && macApp) await run('osascript', ['-e', `tell application "${macApp}" to ${verb}`]);
    } else {
      const verb = { toggle: 'play-pause', next: 'next', prev: 'previous' }[cmd];
      if (verb) await run('playerctl', [verb]);
    }
  } catch { /* ignore */ }
}

/* ---------------- sensors ---------------- */
async function sensors() {
  const [temp, load, bat, disks] = await Promise.all([si.cpuTemperature(), si.currentLoad(), si.battery(), si.fsSize()]);
  const d = disks.find((x) => x.mount === 'C:' || x.mount === '/') || disks[0];
  return {
    cpuTemp: temp && typeof temp.main === 'number' && temp.main > 0 ? temp.main : null,
    cpuLoad: load ? load.currentLoad : 0,
    battery: bat && bat.hasBattery ? { percent: bat.percent, charging: bat.isCharging, minutes: bat.timeRemaining } : null,
    diskFreeGB: d ? (d.size - d.used) / 1024 / 1024 / 1024 : null
  };
}

async function latency() {
  try { const ms = await si.inetLatency('1.1.1.1'); return typeof ms === 'number' ? Math.round(ms) : -1; }
  catch { return -1; }
}

/* ---------------- security heuristic ----------------
   Flags a process that has a live outbound connection to a public address
   AND is running from a temp or downloads folder. This is a heuristic, not antivirus. */
const isPrivate = (ip) => !ip || /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|::1|fe80|fc|fd)/i.test(ip);
const SUSPECT_PATH = /(\\temp\\|\\downloads\\|\\\$recycle\.bin\\|^\/tmp\/|\/downloads\/)/i;

async function security() {
  try {
    const conns = await si.networkConnections();
    for (const c of conns) {
      if (c.state !== 'ESTABLISHED' || !c.pid || isPrivate(c.peerAddress)) continue;
      const p = lastProcs.get(c.pid);
      if (p && SUSPECT_PATH.test(p.path)) {
        return { name: p.name, pid: c.pid, remote: c.peerAddress, path: p.path };
      }
    }
  } catch { /* ignore */ }
  return null;
}

/* ---------------- closing apps ---------------- */
function killPid(pid) {
  if (!pid || pid === process.pid) return false;
  try { process.kill(pid); return true; } catch { return false; }
}

async function killByName(name) {
  const target = clean(name).toLowerCase();
  if (!target || PROTECTED.has(target)) return false;
  const procs = await si.processes();
  let n = 0;
  for (const p of procs.list) {
    if (clean(p.name).toLowerCase() === target && killPid(p.pid)) n++;
  }
  return n > 0;
}

module.exports = { memory, privacy, media, mediaControl, sensors, latency, security, killPid, killByName };

/* ---------------- system volume (scroll on the line) ---------------- */
async function volume(action, steps) {
  try {
    if (isWin) {
      const key = action === 'mute' ? 173 : steps > 0 ? 175 : 174;   // media keys: mute / up / down
      const n = action === 'mute' ? 1 : Math.min(25, Math.abs(steps) * 2);
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `$w = New-Object -ComObject WScript.Shell; 1..${n} | ForEach-Object { $w.SendKeys([char]${key}) }`]);
    } else if (isMac) {
      if (action === 'mute') await run('osascript', ['-e', 'set volume output muted (not (output muted of (get volume settings)))']);
      else await run('osascript', ['-e', `set volume output volume ((output volume of (get volume settings)) + ${steps * 4})`]);
    } else if (action === 'mute') {
      await run('pactl', ['set-sink-mute', '@DEFAULT_SINK@', 'toggle']);
    } else {
      await run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', (steps > 0 ? '+' : '-') + Math.abs(steps) * 4 + '%']);
    }
  } catch { /* ignore */ }
}
module.exports.volume = volume;

/* ---------------- devices plugged in / removed (event driven, no polling) ----------------
   One long-lived PowerShell process waits for Windows' device-change event and only does work when
   something is actually plugged in or removed, so it costs essentially nothing while idle. */
const PS_DEVICES = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Snap {
  $h = @{}
  Get-PnpDevice -PresentOnly -Class AudioEndpoint,Mouse,Keyboard,Camera,Image,DiskDrive,WPD,Printer |
    Where-Object { $_.Status -eq 'OK' -and $_.FriendlyName } |
    ForEach-Object { $h[$_.InstanceId] = @{ n = $_.FriendlyName; c = $_.Class } }
  return $h
}
$prev = Snap
Write-Output '{"t":"ready"}'
Register-WmiEvent -Class Win32_DeviceChangeEvent -SourceIdentifier devchg | Out-Null
while ($true) {
  Wait-Event -SourceIdentifier devchg | Out-Null
  Start-Sleep -Milliseconds 1200
  Get-Event -SourceIdentifier devchg | Remove-Event
  $now = Snap
  foreach ($k in $now.Keys) { if (-not $prev.ContainsKey($k)) { Write-Output (@{ t = 'in'; n = $now[$k].n; c = $now[$k].c } | ConvertTo-Json -Compress) } }
  foreach ($k in $prev.Keys) { if (-not $now.ContainsKey($k)) { Write-Output (@{ t = 'out'; n = $prev[$k].n; c = $prev[$k].c } | ConvertTo-Json -Compress) } }
  $prev = $now
}
`;

function watchDevices(cb) {
  if (!isWin) return { stop() {} };
  let child;
  try {
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', psEncode(PS_DEVICES)],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return { stop() {} }; }
  let buf = '', ready = false, pending = [], timer = null;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const j = JSON.parse(line);
        if (j.t === 'ready') { ready = true; continue; }
        if (!ready) continue;
        pending.push(j);
        clearTimeout(timer);
        timer = setTimeout(() => { const batch = pending; pending = []; cb(batch); }, 700); // group a headset's several endpoints into one message
      } catch { /* ignore partial line */ }
    }
  });
  child.on('error', () => {});
  return { stop() { clearTimeout(timer); try { child.kill(); } catch { /* ignore */ } } };
}
module.exports.watchDevices = watchDevices;

/* ---------------- Bluetooth device battery (headphones etc.) ----------------
   Windows only exposes a battery percentage when the device reports one. It never exposes "charging". */
const PS_BT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$out = @()
Get-PnpDevice -Class Bluetooth -PresentOnly | Where-Object { $_.InstanceId -match '^(BTHENUM|BTHLE)\\DEV_' } | ForEach-Object {
  $p = Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2'
  if ($p -and $p.Data -ne $null -and $p.Data -ge 0 -and $p.Data -le 100) { $out += [pscustomobject]@{ name = $_.FriendlyName; level = [int]$p.Data } }
}
$out | ConvertTo-Json -Compress
`;
async function btBattery() {
  if (!isWin) return [];
  try {
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', psEncode(PS_BT)]);
    if (!out.trim()) return [];
    const j = JSON.parse(out.trim());
    const arr = Array.isArray(j) ? j : [j];
    const seen = new Set();
    return arr.filter((d) => d && d.name && !seen.has(d.name) && seen.add(d.name)).map((d) => ({ name: d.name, level: d.level }));
  } catch { return []; }
}
module.exports.btBattery = btBattery;

module.exports.mediaArt = mediaArt;
module.exports.isProtected = isProtected;
