# Netflix MSL Protocol Research

Research notes from reverse-engineering Netflix's DRM and MSL protocol.
Session date: 2026-12-25/26. All testing against the researcher's own Netflix subscription.

## Architecture Overview

Netflix does NOT use standard Widevine license requests like other services.
Everything is wrapped in **MSL (Message Security Layer)**, an open-source
protocol Netflix published at `github.com/Netflix/msl`.

```
Other services:  Browser EME → Widevine Challenge → License Server → Keys
Netflix:         Browser → MSL Envelope(ESN + encrypted payload) → MSL Server → Keys
```

This is why WidevineProxy2 (which intercepts at the EME level) cannot work
with Netflix — the challenge is already inside an MSL envelope signed with
the browser's CDM keys.

## MSL Protocol Structure

### Message Format

A single MSL message = 1 header envelope + N payload chunks.
Both are JSON (web) or CBOR (mobile/TV) objects.

```
Header envelope: { mastertoken, headerdata (encrypted), signature (HMAC) }
Payload chunk:   { payload (encrypted), signature (HMAC) }
```

**Encrypt-then-MAC**: signature covers the ciphertext, not the plaintext.
AES-128-CBC for encryption, HMAC-SHA256 for signing.

### Key Exchange Schemes

| Scheme | Used by | Session keys |
|--------|---------|-------------|
| `ASYMMETRIC_WRAPPED` | Chrome/Edge web browser | RSA keypair generated client-side, Netflix returns AES session keys wrapped with RSA public key. Keys visible to client. |
| `WIDEVINE` | Android app, smart TVs | CDM generates key exchange challenge, session keys installed inside CDM. Client only gets key IDs, not key bytes. All crypto via CryptoSession. |
| `PLAYREADY` | Edge (PlayReady mode) | Similar to ASYMMETRIC_WRAPPED but with PlayReady-specific kpe/kph keys. |

### ESN (Equipment Serial Number)

Netflix generates a unique device identifier. Format varies by platform:

```
Chrome:     NFCDIE-03-{RANDOM_30_CHARS}
Android:    NFANDROID1-PRV-{CATEGORY}-{L3-}{MANUFACTURER}{MODEL}-{SYSTEM_ID}-{DEVICE_ID_64}
Android TV: NFANDROID2-PRV-{MODEL_GROUP}-{MANUFACTURER}{MODEL}-{SYSTEM_ID}-{DEVICE_ID_64}
```

**Critical**: The ESN must match the CDM type. A Chrome ESN with an Android
CDM challenge = rejection. This is the core reason WidevineProxy2 fails —
it injects an Android CDM challenge into a Chrome MSL session.

## Endpoints (as of Dec 2026)

### Current (confirmed via edge-bridge network capture)

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/msl/playapi/cadmium/licensedmanifest/1` | POST | **Combined manifest + license request** (new!) |
| `/nq/msl_v1/cadmium/pbo_licenses/^1.0.0/router` | POST | Separate license request (still works) |
| `/nq/msl_v1/nrdjs/pbo_tokens/^1.0.0/router` | POST | ALE token provisioning |

Query params on `licensedmanifest`:
```
?reqAttempt=1
&reqName=licensedManifest
&reqId={uuid}
&mainContentViewableId={title_id}
&clienttype=akira
&uiversion={shakti_version}
&browsername=edgeoss
&browserversion=159.0.0
&osname=windows
&osversion=10.0
```

### Deprecated (404 as of Dec 2026)

| Endpoint | Was used for |
|----------|-------------|
| `/nq/msl_v1/cadmium/pbo_manifests/^1.0.0/router` | Old manifest endpoint |
| `/nq/website/memberapi/{BUILD_ID}/metadata` | Metadata REST API |
| `/nq/website/memberapi/{BUILD_ID}/pathEvaluator` | Falcor JSON Graph API |
| `/api/shakti/{BUILD_ID}/metadata` | Alternative metadata path |

### reactContext

Netflix embeds configuration in the HTML of `/browse` as:
```js
netflix.reactContext = { ... };
```

**Regex to extract** (the old `</script><script>window.` suffix no longer applies):
```python
re.search(r"netflix\.reactContext\s*=\s*(\{.+?\});\s*</script>", html)
```

**Escape fix** (unchanged):
```python
json.loads(re.sub(r"\\x", r"\\u00", raw))
```

Key fields in `reactContext.models`:
```
serverDefs.data.BUILD_IDENTIFIER  → "vf16ba85d" (rotates frequently)
serverDefs.data.uiVersion         → "shakti-vf16ba85d"
serverDefs.data.API_ROOT          → "https://www.netflix.com/api"
esnAccessor.data.esn              → "NFCDIE-03-NAC12C824GH6M3412XTUQDV87437YM"
```

**Note**: `BUILD_IDENTIFIER` was missing in some builds (returned `None`).
The fallback is to extract it from `uiVersion` by stripping the `shakti-` prefix.
Netflix also removed `volatileBillboardsEnabled` from `truths.data`.

### Metadata

Netflix's web UI is now fully server-side rendered. Title metadata comes
embedded in the HTML, not from a separate REST API. The old `pathEvaluator`
and `metadata` endpoints return 404. The web UI uses React Router for
client-side navigation after initial load.

For programmatic metadata access, the `licensedmanifest` MSL call returns
video tracks, audio tracks, subtitles, and CDN URLs all in one response.

## Cookie / Session Binding

**Critical finding**: Netflix cookies are bound to the TLS session that
created them. Cookies exported from the browser and used in Python
`requests` (or `curl_cffi` with Chrome impersonation) are rejected with
a redirect to `/login`.

However, the same cookies work when requests are made **through the
browser** (via edge-bridge `fetch_as_user`). This suggests Netflix
validates either:
- TLS session resumption tickets
- JA3/JA4 TLS fingerprint consistency
- Some other browser-binding mechanism

**Implications**:
- Tools must either use the browser's own network stack, or
- Establish their own full session from scratch (like NF-MSL does with
  email/password login via MSL, bypassing web cookies entirely)

## Working Tools

### NF-MSL (github.com/Ap0dexMe0/NF-MSL)

Standalone MSL handshake toolkit. Successfully tested:
```
Platform: android
WVD: samsung_sm-a025g_16.0.0_929e205b_22589_l3.wvd
ESN: NFANDROID1-PRV-P-SAMSUSM-F711N-22589-{random}
Scheme: WIDEVINE
Result: PASS — tokens, cookies, and useridtoken saved
```

Output files in `output/android/`:
- `msl_keys_cache_android_22589.json` — MSL session keys
- `netflix_auth_tokens_22589.json` — auth tokens
- `netflix_auth_useridtoken_22589.json` — user ID token (MSL)
- `netflix_auth_cookies_22589.json` — session cookies

**Security audit**: SAFE. All requests go to `*.netflix.com` only. No
exfiltration. See audit notes in conversation.

### VT-PR (github.com/n0stal6ic/VT-PR)

VineTrimmer fork with Netflix service. Requires Python 3.12 (not 3.13).
**Status**: MSL handshake works, but `netflix.py` service code is outdated:
- `reactContext` regex fixed (see above)
- `volatileBillboardsEnabled` made optional
- `get_react_context` moved before MSL handshake (MSL rotates cookies)
- Metadata API calls fail (endpoints deprecated)
- Manifest endpoint updated to `/msl/playapi/cadmium/licensedmanifest/1`

**Blocking issue**: After MSL handshake, web cookies are invalidated.
The `get_react_context` call fails because `/browse` redirects to login.
Moving `get_react_context` before MSL handshake helps, but requires fresh
cookies that haven't been touched by any MSL operation.

## Quality Limitations

| CDM Type | Max Quality | Notes |
|----------|------------|-------|
| Chrome CDM L3 (system_id 2891/36586) | 1080p HPL | Requires Chrome CDM API (paid/rented) |
| Android L3 (Samsung, system_id 22589) | 480p SD | What we have |
| Android L1 | Not usable | Netflix adds extra verification for L1 |
| PlayReady SL3000 | 4K UHD | Requires kpe/kph device keys |

## Edge-Bridge Investigation Results

Attempted to use edge-bridge (browser extension MCP) to capture MSL
requests/responses through the browser. Results:

| Approach | Result |
|----------|--------|
| `fetch_as_user` for reactContext | ✅ Works — reactContext extracted |
| `fetch_as_user` for metadata API | ❌ 404 — API deprecated |
| `eval` to access `netflix.player` | ✅ Partial — got title, ESN, resolution, CDN URL |
| `eval` to access manifest/keys | ❌ Not in page scope — handled by Worker |
| `deep_enable` fetch hooks | ❌ MSL calls made by Worker, not intercepted |
| `net_list` passive capture | ✅ Request URLs/headers captured, but no response bodies |
| `har_export` | ✅ Full HAR saved, but response bodies empty (Worker isolation) |
| `drm_enable` EME observer | ❌ Netflix Edge uses MediaFoundation CDM, not EME |
| XHR/fetch hook via eval | ❌ Lost on navigation; Worker requests bypass page context |

**Conclusion**: Netflix's MSL communication happens inside a service worker
or web worker. The page's main world (where eval and fetch hooks run) cannot
see the MSL request/response bodies. The browser's passive network capture
(webRequest API) sees the URLs and headers but not the response content.

The MediaFoundation CDM (hardware DRM) in Edge bypasses the standard EME
API entirely, so EME observers don't fire.

**Data successfully extracted via edge-bridge**:
- Title: "Stranger Things", type: "Show"
- Synopsis, artwork URLs
- ESN: `NFCDIE-03-NAC12C824GH6M3412XTUQDV87437YM`
- BUILD_IDENTIFIER: `vf16ba85d`
- uiVersion: `shakti-vf16ba85d`
- Video resolution: 1280x720
- CDN stream URL: `occ-0-516-420.1.nflxso.net/so/soa5/470/...`
- Player version: `6.0067.142.911`

## Achieved Results

### Netflix MSL Pipeline (nf_download.py)

A standalone Python script at `D:\git\NF-MSL\nf_download.py` that performs
the full Netflix content key extraction pipeline:

```
MSL Handshake → Manifest Request → License Request → Content Key → Download → Decrypt → Mux
```

**Tested successfully** on Stranger Things S01E01 (viewableId 80077368):
- Manifest: 4 video streams (432p-540p), 10 audio tracks (PT-BR, EN, FR, DE, IT), 17 subtitles
- Content key extracted: `000000000598f4540000000000000000:0e45dee1a62e421aa8526cbe19ca19c8`
- Downloaded 153MB video + 23MB audio, decrypted with mp4decrypt, muxed to MKV
- Output: `D:\downloads\Netflix\netflix_80077368\netflix_80077368.mkv` (960x540, H.264 + AAC PT-BR)

**Key findings during implementation:**
1. Netflix profiles ALWAYS use "playready-" prefix even with Widevine DRM (internal codec label)
2. BPL profiles are required alongside MPL/HPL or the manifest returns error 462
3. The manifest endpoint returns complete MP4 download URLs (not segmented DASH as expected)
4. License endpoint must use the same manifest endpoint URL, not the separate pbo_license endpoint (returns 403)
5. The `MSLBase.decrypt_payload_chunks()` swallows errors silently (returns None) — monkeypatching was needed to see actual error messages

### WidevineProxy2 Extension Enhancements

All changes pushed to [github.com/marco-jardim/WidevineProxy2](https://github.com/marco-jardim/WidevineProxy2):

| Feature | Purpose |
|---------|---------|
| Block PlayReady toggle | Forces sites to fall back from PlayReady to Widevine on Windows Chrome/Edge |
| Companion download server | One-click download via N_m3u8DL-RE with organized output directories |
| Preroll filter | Prevents capturing wrong keys from ad/preroll manifests |
| Provider pill + clean title | Shows service name and title instead of raw URLs in key list |
| Season/Episode detection | `[S01E03]` pill for series content |
| Per-entry download button | Each captured key entry has its own download button |
| Debug logging | `[WVP2-DEBUG]` logs across the entire license flow |

### Services Tested

| Service | Method | Result |
|---------|--------|--------|
| **MUBI** | WVP2 extension + Block PlayReady | ✅ 2160p, all audio+subs, decrypted MKV |
| **Netflix** | NF-MSL standalone (MSL protocol) | ✅ 540p (L3 limit), PT-BR audio, content key extracted |
| **Widevine UAT** | pywidevine test | ✅ All 10 Samsung CDMs valid and unrevoked |

### DRM Architecture Understanding

**L1 vs L3 — why old devices play 4K:**
- Smart TVs, Roku, Chromecast etc. have **hardware L1** (TrustZone ARM chip)
- Private key never leaves the secure enclave
- Not "old and weak" — hardware DRM is stronger than software
- Our extracted CDMs are L3 (software fallback), which is why Netflix limits to SD
- L1 extraction requires TEE exploits and results are revoked within days
- 4K piracy actually happens via HDMI capture, not DRM circumvention

**Netflix MSL architecture:**
- MSL wraps all communication (not just license requests)
- Two key exchange schemes: ASYMMETRIC_WRAPPED (Chrome/web) and WIDEVINE (Android)
- ESN must match CDM type (Chrome ESN + Android CDM = rejection)
- Cookies are TLS-session-bound (can't export from browser to Python requests)
- Netflix migrated manifest API from `/nq/msl_v1/` to `/msl/playapi/` in 2026
- Web metadata API (`pathEvaluator`, `metadata`) is deprecated; data comes via SSR HTML or MSL
- The web player uses a Service Worker for MSL calls (invisible to page-level hooks)

## Future Work

### Netflix — High Priority

1. **Subtitle download**: `nf_download.py` currently downloads video + one
   audio track. Extend to download all subtitle tracks from the
   `timedtexttracks` array (URLs are in `ttDownloadables.*.downloadUrls`)
   and mux them into the MKV.

2. **All audio tracks**: Download all audio languages (not just PT-BR) and
   embed as selectable tracks in MKV, matching the MUBI workflow.

3. **Title metadata via MSL**: The script currently uses the raw viewableId.
   Add a metadata request via MSL to get title name, season/episode info,
   year, and original language for proper file naming.

4. **Series batch download**: Accept a series URL and iterate over all
   episodes, downloading each with proper `S01E01` naming.

5. **Chrome CDM L3 extraction**: Use OpenWV to extract the Chrome CDM from
   the local browser. This would upgrade Netflix from 540p to 720p-1080p:
   - Install Rust + Clang, clone `github.com/tchebb/openwv`
   - Build with a Samsung `.wvd` as `embedded.wvd`
   - Install in Firefox (`gmp-widevinecdm/openwv/`)
   - Keys appear in console with `--enable-logging`
   - Alternative: use the actual Chrome CDM (`system_id 2891`/`36586`) if
     obtainable — Netflix gives 1080p HPL with Chrome CDM L3

6. **MSL session refresh**: The cached MSL keys expire. Add automatic
   re-handshake when the session is stale (detect from MSL error response).

7. **Integrate into WVP2 server**: Add a `/netflix` endpoint to the
   companion server that accepts a viewableId, runs `nf_download.py`, and
   returns the result. This would let the WVP2 extension popup trigger
   Netflix downloads.

### Netflix — Research / Protocol

8. **CBOR MSL variant**: Mobile apps use CBOR instead of JSON for MSL
   messages. The Chinese research blog documents the byte-level structure.
   Implementing CBOR would enable studying the mobile-native MSL path.

9. **Android Widevine scheme**: Our pipeline uses ASYMMETRIC_WRAPPED (Chrome
   scheme) with the Android CDM. Test the native WIDEVINE key exchange
   scheme where session keys live inside the CDM — this is what the real
   Android app does and might unlock different quality tiers.

10. **PlayReady SL3000**: Edge on Windows with compatible GPU negotiates
    PlayReady SL3000 → Netflix 4K. Research extracting kpe/kph keys from
    the TPM or intercepting the PlayReady license flow.

### WidevineProxy2 Extension

11. **Netflix detection**: Add a popup warning when the user opens Netflix,
    explaining that the proxy approach doesn't work and pointing to
    `nf_download.py` instead.

12. **Auto-refresh cookies**: The companion server currently needs manual
    cookie export for services that rotate cookies. Add edge-bridge
    integration to auto-refresh cookies.

13. **Multiple CDM support**: Let the extension select different CDMs per
    service (Samsung L3 for MUBI, Chrome L3 for services that need it).

14. **unshackle integration**: The `n0stal6ic/unshackle-services` remote API
    covers HBO Max, Amazon, Hulu, Spotify, Peacock, and more. Wire the
    companion server to call unshackle for these services.

### Infrastructure

15. **Automated CDM health check**: Periodic `pywidevine test` on all CDMs
    to detect revocation early.

16. **Cookie manager**: A local service that keeps Netflix, MUBI, and other
    service cookies fresh by periodically re-authenticating.

## Files Modified

### VT-PR (D:\git\VT-PR)
- `vinetrimmer/services/netflix.py`:
  - Fixed `reactContext` regex (line ~525)
  - Made `volatileBillboardsEnabled` optional with `.get()` fallback
  - Added `BUILD_IDENTIFIER` derivation from `uiVersion`
  - Moved `get_react_context` before MSL handshake in `configure()`
- `vinetrimmer/Services/netflix.yml`:
  - Updated manifest endpoint to `/msl/playapi/cadmium/licensedmanifest/1`
  - Changed `drm_system` to `widevine`
  - Added ESN map for Samsung CDM (system_id 22589)

### NF-MSL (D:\git\NF-MSL)
- `config.ini`: Netflix credentials (gitignored)

## References

- Netflix MSL spec: `github.com/Netflix/msl`
- MSL protocol deep-dive (Chinese): `overkazaf.github.io/blogs/posts/netflix-msl-protocol-reverse-engineering/`
- Netflix Kodi plugin ESN generation: `github.com/CastagnaIT/plugin.video.netflix`
- pywidevine: `github.com/devine-dl/pywidevine`
- VideoHelp forum threads: 413719, 417425, 418312
