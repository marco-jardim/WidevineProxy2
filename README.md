# WidevineProxy2

> **Research fork** of [DevLARLEY/WidevineProxy2](https://github.com/DevLARLEY/WidevineProxy2) — for security research, protocol analysis, and interoperability study of Widevine DRM on authorized systems.

An extension-based proxy for Widevine/ClearKey EME challenges and license messages. \
Modifies the challenge before it reaches the web player and retrieves the decryption keys from the response.

## Fork Additions

This fork adds the following features on top of upstream:

### Block PlayReady
On Windows Chrome/Edge, many streaming sites prefer PlayReady over Widevine. When enabled, this toggle hooks `navigator.requestMediaKeySystemAccess` and rejects PlayReady key systems, forcing the site to fall back to Widevine where your `.wvd` device can intercept.

### One-Click Download
A companion Node.js server + per-entry download button in the popup:
- **Companion server** (`server/server.js`) on `localhost:51983` — receives commands from the extension and spawns [N_m3u8DL-RE](https://github.com/nilaoda/N_m3u8DL-RE) in a visible terminal
- **Organized downloads** — saves to `D:\downloads\{Service}\{Title}\` (auto-detected from page URL/title)
- **All tracks embedded** — best video, all audio tracks, all subtitles muxed into a single MKV via mkvmerge
- **Subtitle conversion** — all subtitles converted to SRT
- **Auto-cleanup** — intermediate files (.mp4, .m4a, .cmd, meta.json) are deleted after muxing
- **Auto-start** — `server/install.ps1` registers a Windows Scheduled Task that starts the server at logon with restart-on-failure

### Preroll Filter
Manifest URLs matching preroll/bumper/trailer/ad/promo patterns are automatically filtered to prevent capturing wrong keys from non-content streams.

### Improved Key List UI
- **Provider pill** — shows the streaming service name (MUBI, Netflix, etc.) instead of raw URLs
- **Clean title** — page title without service suffixes, truncated to 50 chars
- **Season/Episode detection** — `[S01E03]` pill for series (detected from title/URL patterns)
- **Per-entry download button** — each captured key entry has its own ⬇ button

### Debug Logging
Detailed `[WVP2-DEBUG]` console logs across the entire license flow (challenge interception, requestId matching, license parsing, key extraction) for troubleshooting.

## Features (from upstream)
+ User-friendly / GUI-based
+ Bypasses one-time tokens, hashes, and license wrapping
+ JavaScript native Widevine implementation
+ Supports Widevine Device files and remote CDMs
+ Key history and DRM status display
+ Manifest V3 compliant

## Prerequisites

### Extension
This addon requires a Widevine device to work, either locally or remotely:
+ Use an existing Remote CDM
+ Follow [this](https://forum.videohelp.com/threads/408031) guide if you want to dump your own device.
+ Ready-to-use Widevine Devices can be found on the [VideoHelp forum](https://forum.videohelp.com/forums/48).

### Download Server (optional)
Required only for the one-click download feature:
+ [Node.js](https://nodejs.org/) (for the companion server)
+ [N_m3u8DL-RE](https://github.com/nilaoda/N_m3u8DL-RE) (downloader)
+ [mp4decrypt](https://www.bento4.com/) (decryption — from Bento4)
+ [mkvmerge](https://mkvtoolnix.download/) (muxing — from MKVToolNix)
+ [ffmpeg](https://ffmpeg.org/) (subtitle processing)

On Windows with [scoop](https://scoop.sh/):
```powershell
scoop install n-m3u8dl-re-beta bento4 mkvtoolnix ffmpeg
```

## Installation

### Extension
+ Chrome
    1. Download the ZIP file from the [releases section](https://github.com/DevLARLEY/WidevineProxy2/releases/latest) or clone this repo
    2. Navigate to `chrome://extensions/`
    3. Enable `Developer mode`
    4. Click `Load unpacked` and select the `src` directory (or drag-and-drop the ZIP)
+ Firefox
    + Persistent installation
        1. Download the XPI file from the [releases section](https://github.com/DevLARLEY/WidevineProxy2/releases/latest)
        2. Navigate to `about:addons`
        3. Click the settings icon and choose `Install Add-on From File...`
        4. Select the downloaded file
    + Temporary installation
        1. Download the ZIP file from the [releases section](https://github.com/DevLARLEY/WidevineProxy2/releases/latest)
        2. Navigate to `about:debugging#/runtime/this-firefox`
        3. Click `Load Temporary Add-on...` and select the downloaded file

### Download Server
```powershell
# Start the server
node server/server.js

# Install as auto-start service (requires admin, one-time)
powershell -ExecutionPolicy Bypass -File server/install.ps1

# Uninstall
server/install.ps1 -Uninstall
```

### Setup
Select your device type in the popup window and follow the steps for either type below.

#### Local Widevine device
If you only have a `device_client_id_blob` and `device_private_key`, run this command to create a .wvd file:
```
pywidevine create-device -k device_private_key -c device_client_id_blob -t "ANDROID" -l 3
```
Open the dropdown and click `+ Choose File`, in the window that opens, click `Choose File` again and select the created `.wvd` file.

#### Remote Widevine CDM
Open the dropdown and click `+ Choose File`, in the window that opens, click `Choose File` again and select the supplied `remote.json` file.

## Usage
Once you've installed at least one Widevine device, play a video on a page that uses Widevine DRM and the keys should appear in the `Keys` section. \
This section only shows the most recent keys (past 5 min.), to see all keys, click `History` on the right to open the history page.

### Windows + PlayReady sites
If a site uses PlayReady instead of Widevine (common on Windows Chrome/Edge):
1. Enable **Block PlayReady** in the popup settings
2. Reload the page — the site will fall back to Widevine
3. Keys should now appear

### Downloading
1. Make sure the companion server is running (`node server/server.js`)
2. After keys are captured, expand the entry and click the **⬇** button next to the Command row
3. A terminal window opens with the download progress
4. The final MKV (with all audio tracks and subtitles embedded) is saved to `D:\downloads\{Service}\{Title}\`

### DRM status display
| Name        | Activated by                                                             |
|-------------|--------------------------------------------------------------------------|
| `MediaKeys` | `MediaKeySystemAccess.createMediaKeys()` called                          |
| `Session`   | `MediaKeys.createSession()` called                                       |
| `Generated` | `MediaKeySession.generateRequest()` called                               |
| `Challenge` | `MediaKeyMessageEvent` occurred with `.message.byteLength > 2`           |
| `License`   | `MediaKeySession.update()` called with `SignedMessage` of type `LICENSE` |

### Issue debug table
The table below does not cover 100% of cases but is accurate enough.

| Keys appear | Video plays | DRM status                                                                                                                  | Possible cause                        | Possible fix                                                  |
|-------------|-------------|-----------------------------------------------------------------------------------------------------------------------------|---------------------------------------|---------------------------------------------------------------|
| No          | Yes         | ![](https://placehold.co/15x15/FFFFFF/FFFFFF.png) `Challenge` / ![](https://placehold.co/15x15/FFFFFF/FFFFFF.png) `License` | The page does not use DRM             |                                                               |
| No          | Yes         | ![](https://placehold.co/15x15/3D8B3D/3D8B3D.png) `Challenge` / ![](https://placehold.co/15x15/FFFFFF/FFFFFF.png) `License` | Unable to intercept messages          | Try using proxy mode `property`, <br> otherwise open an issue |
| No          | No          | ![](https://placehold.co/15x15/FFFFFF/FFFFFF.png) `Challenge` / ![](https://placehold.co/15x15/FFFFFF/FFFFFF.png) `License` | Unknown, likely unrelated to addon    |                                                               |
| No          | No          | ![](https://placehold.co/15x15/3D8B3D/3D8B3D.png) `Challenge` / ![](https://placehold.co/15x15/FFFFFF/FFFFFF.png) `License` | Site uses PlayReady, not Widevine     | Enable **Block PlayReady** toggle                             |
| No          | No          | ![](https://placehold.co/15x15/3D8B3D/3D8B3D.png) `Challenge` / ![](https://placehold.co/15x15/3D8B3D/3D8B3D.png) `License` | Keys extracted but not displayed      | Check browser console for `[WVP2-DEBUG]` errors               |

### Troubleshooting downloads
| Symptom | Cause | Fix |
|---------|-------|-----|
| ⬇ shows ❌ | Companion server not running | Run `node server/server.js` |
| 429 Too Many Requests | CDN rate limit | Wait 5 min, retry (server uses 4 threads by default) |
| Video plays but is garbled/encrypted | Wrong key (e.g., from preroll) | Reload page, check that only the movie manifest appears |
| File is `.mp4` not `.mkv` | Muxing failed | Ensure mkvmerge is in PATH (`scoop install mkvtoolnix`) |
| Packager: `SHAKA_PACKAGER` error | Shaka packager issue | Switch to mp4decrypt in Command Options → Packager |

## Building

### Bundle
If you just want to run this addon locally with changes applied, run `npm run bundle`. \
Now select the `src` directory (or a file there within) to install the addon temporarily.

Individual builds:
```powershell
node src/library/main/build.js       # main world (EME hooks, crypto)
node src/library/isolated/build.js   # isolated world (settings relay)
node src/library/background/build.js # background service worker
node src/ui/build.js                 # popup + history UI
```

### Package
Create the following `.env` file with [Mozilla addon dev credentials](https://addons.mozilla.org/en-US/developers/addon/api/key/) in the root directory:
```
API_KEY=...
API_SECRET=...
```

To package the previously created bundles into a single .zip/.xpi file, run `npm run package`. To target only a specific browser, specify the type like this: `npm run package -- <chrome/firefox/both>`. Supplying no arguments targets both. \
This requires the bundles to be present, so it must not be run on its own.

### Publish
Running `npm run publish` will execute both `bundle` and `package`.

## Disclaimer
+ This program is intended solely for educational and security research purposes.
+ Do not use this program to decrypt or access any content for which you do not have the legal rights or explicit permission.
+ Unauthorized decryption or distribution of copyrighted materials is a violation of applicable laws and intellectual property rights.
+ This tool must not be used for any illegal activities, including but not limited to piracy, circumventing digital rights management (DRM), or unauthorized access to protected content.
+ The developers, contributors, and maintainers of this program are not responsible for any misuse or illegal activities performed using this software.
+ By using this program, you agree to comply with all applicable laws and regulations governing digital rights and copyright protections.

## Credits
+ [WidevineProxy2](https://github.com/DevLARLEY/WidevineProxy2) by DevLARLEY (upstream)
+ [node-widevine](https://github.com/Frooastside/node-widevine)
+ [forge](https://github.com/digitalbazaar/forge)
+ [protobuf.js](https://github.com/protobufjs/protobuf.js)
+ [N_m3u8DL-RE](https://github.com/nilaoda/N_m3u8DL-RE) (downloader)
+ [Bento4](https://github.com/nicorflorin/nicorflorin.github.io) (mp4decrypt)
+ [MKVToolNix](https://mkvtoolnix.download/) (mkvmerge)
