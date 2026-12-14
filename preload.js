const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => ipcRenderer.on(channel, (_e, data) => cb(data));
const inv = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const send = (channel) => (...args) => ipcRenderer.send(channel, ...args);

contextBridge.exposeInMainWorld('island', {
  // events from the app
  onStats: on('stats'), onPeek: on('peek'), onTogglePin: on('toggle-pin'), onSettings: on('settings'),
  onZone: on('zone'), onZoneOpen: on('zone-open'), onDevice: on('device'), onArt: on('art'),
  // window
  setMode: inv('set-mode'), setInteractive: send('interactive'), setVisible: send('visible'),
  setSetting: send('set-setting'), lineMenu: send('line-menu'), copyText: send('copy-text'),
  // system
  volume: send('volume'), media: inv('media'),
  closeApp: inv('close-app'), killPid: inv('kill-pid'),
  micMute: inv('mic-mute'), togglesGet: inv('toggles-get'), toggle: inv('toggle'),
  accessLog: inv('access-log'), accessClear: send('access-clear'),
  // developer tools
  ports: inv('ports'), openPort: send('open-port'),
  dockerList: inv('docker-list'), dockerAct: inv('docker-act'),
  gitStatus: inv('git-status'), gitPick: inv('git-pick'), runCommand: inv('run-command')
});
