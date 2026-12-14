# Status Island
<p align="center">
  <img src="assets/desktop-control-center-readme.png" alt="Status Island screenshot" width="700">
</p>


A status island that lives behind a thin glowing line at the top centre of your screen. It never opens by itself.

## Run it

You need Node.js 18 or newer.

```
cd status-island
npm install
npm start
```

To build an installer: `npm run dist`, then run the `.exe` in the `dist` folder. Turn on Start at login from the tray menu.

## The line

| What | How |
|---|---|
| Open the island | Rest the cursor on the very top edge of the screen, at the line, for about a third of a second |
| Close it | Move the cursor away |
| Expand the panel | Click the pill |
| Volume | Scroll the wheel on the line |
| Mute | Middle-click the line |
| Play / pause | Double-click the line |
| Next / previous | Drag left or right along the line |
| Menu | Right-click the line |
| Keep it open | Ctrl+Alt+Space or the Pin button. Esc closes it |

The line is click-through except for the top 5 pixels of the screen around it, so Chrome's tabs and buttons work normally.

The line shows status: blue is calm, amber is caution, red and pulsing is an alert, green or red flashes when one of your commands finishes. It breathes faster the harder the CPU works. While music plays and nothing needs attention, it takes the colour of the album cover. A green dot beside it means a camera is in use, an amber dot means a microphone.

## Tabs

- **Apps:** a call card (app name, call timer, system-wide Mute mic button) while a camera or microphone is in use; who is using the camera, microphone or location; your biggest installed apps by memory or by CPU, each with a Quit button.
- **Music:** works with Spotify and any player Windows can see. Shows album art, a seek bar you can click, play, pause, next and previous.
- **System:** quick toggles (Dark mode, Wi-Fi, Bluetooth, Keep awake), CPU, battery, Bluetooth device batteries, network latency, time since a break, disk space, and the security alert.
- **Dev:** ports that are listening (Open and Kill), Docker containers (Start, Stop, Restart), read-only Git status for a repository you choose, your own one-click commands such as `npm test`, service health checks for URLs you list, and a screen colour picker.
- **Log:** who used your camera, microphone or location, and when.

The Theme button cycles Glass, Neon and Minimal.

When the island opens it picks the tab that fits: Apps during a call, Music while something plays.

## Pop-ups

Plugging in or removing a device (USB drive, headphones, mouse, keyboard, camera, phone, printer) briefly drops the pill with a short message and a soft sound. It is event driven, so it costs nothing while idle. Turn it off with "Device plug-in pop-ups" in the tray menu. Nothing else opens the island by itself.

## Battery use

I have not measured this on your PC, so treat these as design intentions, not numbers. To measure it yourself, open Settings, System, Power and battery, Battery usage, and look for Status Island, or use the Power usage column in Task Manager.

- On battery, background checks slow down (memory and CPU every 30 seconds instead of 8, camera and mic every 6 seconds instead of 3, cursor tracking a little slower).
- Everything pauses while the screen is locked or the PC sleeps.
- The panel's heavier checks (ports, Docker, Git, Bluetooth battery, quick toggles) only run while their tab is open.
- Device detection waits for a Windows event instead of polling.

## Limits, honestly

- **Spotify:** playback info and controls come from Windows, so they work with Spotify and other players. A Like button, Spotify's own volume, and playlists would need a Spotify developer login, which is not included.
- **Headphone battery:** shown only if the headphones report a level to Windows. Many do not. Windows never reports whether they are charging.
- **Incoming calls:** the island cannot answer or decline calls. It shows the call app, a timer and a mic mute button.
- **Notifications:** system notifications cannot be read by a plain desktop app, so they are not included.
- **Do not disturb:** Windows does not offer a dependable way to toggle it from an app, so it is not included.
- **Mic mute** changes the default microphone for the whole PC, not just one call app.
- **Quit, Kill, Close app** end the process immediately and lose unsaved work, so each needs a second click.
- **Your commands** run exactly as you type them, in the repository folder if you chose one.
- **Platforms:** built mainly for Windows. Device pop-ups, Bluetooth battery, mic mute, Wi-Fi and Bluetooth toggles are Windows only.


## License

Copyright (c) 2026 Shahid Afridi. All rights reserved.

This project is licensed under the PolyForm Noncommercial License 1.0.0.

You are welcome to:

* Download, install and use Status Island on your personal computer.
* Explore, study and experiment with the source code.
* Modify and customize the project for personal use.
* Share the original or modified project for noncommercial purposes, provided you comply with the license terms.

Restrictions

* Commercial use is not permitted without prior written permission from the copyright holder.
* You may not sell, rent, sublicense or commercially redistribute this project or modified versions.
* You may not include this project in a commercial product or service without separate permission.
* You must preserve the required copyright notices and include a copy of the license or its URL when distributing the software.

For commercial licensing or other permissions, please contact the copyright holder.

Full license: [PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0)

See the LICENSE file for the complete terms.
