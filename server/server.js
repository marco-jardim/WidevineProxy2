const http = require("http");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const PORT = 51983;
const BASE_DIR = "D:\\downloads";
const MAX_BODY = 64 * 1024;
const MAX_COMMAND = 8000;

// --- Service detection from page URL ---
const SERVICE_MAP = {
    "mubi.com": "MUBI",
    "netflix.com": "Netflix",
    "primevideo.com": "Amazon Prime",
    "amazon.com": "Amazon Prime",
    "disneyplus.com": "Disney+",
    "max.com": "Max",
    "hbomax.com": "Max",
    "play.max.com": "Max",
    "crunchyroll.com": "Crunchyroll",
    "paramountplus.com": "Paramount+",
    "peacocktv.com": "Peacock",
    "hulu.com": "Hulu",
    "globoplay.globo.com": "Globoplay",
    "play.globo.com": "Globoplay",
    "appletv.apple.com": "Apple TV+",
    "tv.apple.com": "Apple TV+",
    "youtube.com": "YouTube",
    "spotify.com": "Spotify",
    "tidal.com": "Tidal",
    "deezer.com": "Deezer",
};

function detectService(pageUrl) {
    if (!pageUrl) return "Unknown";
    try {
        const host = new URL(pageUrl).hostname.replace(/^www\./, "");
        for (const [domain, name] of Object.entries(SERVICE_MAP)) {
            if (host === domain || host.endsWith("." + domain)) return name;
        }
        // Fallback: capitalize the second-level domain
        const parts = host.split(".");
        const base = parts.length >= 2 ? parts[parts.length - 2] : host;
        return base.charAt(0).toUpperCase() + base.slice(1);
    } catch {
        return "Unknown";
    }
}

function cleanTitle(title, service) {
    let s = String(title || "");
    // Strip service name suffixes: "Movie (2001) | MUBI", "Movie - Netflix", "Movie MUBI"
    const esc = service.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    s = s.replace(new RegExp(`\\s*[|\\-–—·]\\s*${esc}\\s*$`, "i"), "");
    s = s.replace(new RegExp(`\\s+${esc}\\s*$`, "i"), "");
    // Also strip generic suffixes like "| Watch Online", "| Stream", "- player"
    s = s.replace(/\s*[|\\-–—]\s*(Watch|Stream|Play|Player|Online|Assistir).*$/i, "");
    return sanitizeName(s);
}

function sanitizeName(s) {
    return String(s || "")
        .normalize("NFC")
        .replace(/[\u0000-\u001f\u007f]+/g, "")
        .replace(/[<>:"/\\|?*]+/g, "")
        .replace(/\s+/g, " ")
        .replace(/_{2,}/g, "_")
        .replace(/^[\s._]+|[\s._]+$/g, "")
        .slice(0, 120)
        .replace(/[\s._]+$/g, "")
        || "Untitled";
}

// --- Command validation (same security rules as before) ---
function validate(command) {
    if (typeof command !== "string" || !command) return "missing command";
    if (command.length > MAX_COMMAND) return "command too long";
    if (/[\x00-\x1f]/.test(command)) return "control characters in command";
    if (!/^("[^"&|<>^%]*[\\/])?([^\s"&|<>^%]*[\\/])?N_m3u8DL-RE(\.exe)?"?(\s|$)/i.test(command))
        return "command must start with N_m3u8DL-RE";

    let quoted = false;
    for (const c of command) {
        if (c === '"') quoted = !quoted;
        else if (!quoted && "&|<>^".includes(c)) return "unquoted shell operator in command";
    }
    // An open quote would flip the quoting of the appended --save-dir, whose
    // title part comes from the web page.
    if (quoted) return "unbalanced quotes in command";
    return null;
}

// --- Launch in visible terminal via temp batch file ---
// After N_m3u8DL-RE + mkvmerge finish, clean intermediates:
// .mp4, .m4a, .m4s, .mp4.dec, .init.mp4 (raw/decrypted segments)
// .cmd (this batch file itself)
// meta.json, raw.mpd (N_m3u8DL-RE metadata)
// Folders left empty by N_m3u8DL-RE
function launch(command, cwd) {
    const name = `.wvp2-${Date.now()}.cmd`;
    const cmdFile = path.join(cwd, name);
    const script = [
        "@echo off",
        "chcp 65001 >nul",
        command.replace(/%/g, "%%"),
        'echo.',
        'echo [WVP2] Download finished. Cleaning intermediates...',
        // Delete intermediate files (keep .mkv, .srt)
        `for %%f in ("${cwd}\\*.mp4") do del /q "%%f" >nul 2>&1`,
        `for %%f in ("${cwd}\\*.m4a") do del /q "%%f" >nul 2>&1`,
        `for %%f in ("${cwd}\\*.m4s") do del /q "%%f" >nul 2>&1`,
        `for %%f in ("${cwd}\\*.dec") do del /q "%%f" >nul 2>&1`,
        `for %%f in ("${cwd}\\*.init.mp4") do del /q "%%f" >nul 2>&1`,
        `del /q "${cwd}\\meta.json" >nul 2>&1`,
        `del /q "${cwd}\\raw.mpd" >nul 2>&1`,
        `del /q "${cwd}\\raw.m3u8" >nul 2>&1`,
        // Remove empty subdirectories left by N_m3u8DL-RE
        `for /d %%d in ("${cwd}\\*") do rmdir "%%d" >nul 2>&1`,
        // Self-delete
        `del /q "${cmdFile}" >nul 2>&1`,
        ""
    ].join("\r\n");
    fs.writeFileSync(cmdFile, script);

    const proc = spawn("cmd.exe", ["/d", "/c", `start "WVP2-Download" cmd.exe /d /c ${name}`], {
        cwd,
        detached: true,
        stdio: "ignore",
        windowsHide: false,
        windowsVerbatimArguments: true
    });
    proc.on("error", e => console.error(`[WVP2-Server] Spawn failed: ${e.message}`));
    proc.unref();
    return proc.pid;
}

function reply(res, code, data) {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
}

// --- HTTP Server ---
const server = http.createServer((req, res) => {
    const origin = req.headers.origin || "";
    const fromExtension = /^(chrome|moz)-extension:\/\//.test(origin);
    if (fromExtension) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    }

    if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
    }

    if (req.method === "GET" && req.url === "/status") {
        reply(res, 200, { status: "ok", port: PORT, baseDir: BASE_DIR });
        return;
    }

    if (req.method === "POST" && req.url === "/download") {
        if (!fromExtension) {
            reply(res, 403, { error: "forbidden origin" });
            return;
        }

        let body = "";
        req.setEncoding("utf8");
        req.on("data", chunk => {
            body += chunk;
            if (body.length > MAX_BODY) req.destroy();
        });
        req.on("end", () => {
            try {
                const { command, url, title } = JSON.parse(body);
                const error = validate(command);
                if (error) {
                    reply(res, 400, { error });
                    return;
                }

                // Warn if the manifest looks like a preroll/ad
                if (/\b(preroll|pre-roll|bumper|trailer|promo|ads?[-_]?break|interstitial|ssai)\b/i.test(command)) {
                    console.warn("[WVP2-Server] WARNING: manifest URL looks like a preroll/ad, downloading anyway");
                }

                // Build organized download path
                const service = detectService(url);
                const movieName = cleanTitle(title, service);
                const downloadDir = path.join(BASE_DIR, service, movieName);

                // Create directory tree
                fs.mkdirSync(downloadDir, { recursive: true });

                let fullCommand = command;

                // Conservative threading to avoid CDN rate limits
                if (!fullCommand.includes("--thread-count")) {
                    fullCommand += " --thread-count 4";
                }

                // Best video + all audio tracks + all subtitles
                if (!fullCommand.includes("--auto-select") && !fullCommand.includes("-sv")) {
                    fullCommand += " --auto-select";
                }
                if (!fullCommand.includes("-sa")) {
                    fullCommand += " -sa for=all";
                }
                if (!fullCommand.includes("-ss")) {
                    fullCommand += " -ss for=all";
                }

                // Subtitles in SRT
                if (!fullCommand.toLowerCase().includes("--sub-format")) {
                    fullCommand += " --sub-format SRT";
                }

                // Force mkvmerge muxer (embeds all audio + subs in one MKV)
                fullCommand = fullCommand.replace(
                    /-M\s+format=mkv\b(?!:muxer)/,
                    "-M format=mkv:muxer=mkvmerge"
                );
                // If no -M at all, add it
                if (!fullCommand.includes("-M ")) {
                    fullCommand += " -M format=mkv:muxer=mkvmerge";
                }

                // Save with movie name
                if (!fullCommand.includes("--save-name")) {
                    fullCommand += ` --save-name "${movieName}"`;
                }

                // Set save directory to organized path
                if (!fullCommand.includes("--save-dir")) {
                    fullCommand += ` --save-dir "${downloadDir}"`;
                }

                console.log(`[WVP2-Server] Service: ${service}`);
                console.log(`[WVP2-Server] Title: ${movieName}`);
                console.log(`[WVP2-Server] Directory: ${downloadDir}`);
                console.log(`[WVP2-Server] Starting download...`);

                reply(res, 200, {
                    status: "started",
                    pid: launch(fullCommand, downloadDir),
                    directory: downloadDir
                });
            } catch (e) {
                reply(res, 500, { error: e.message });
            }
        });
        return;
    }

    res.writeHead(404);
    res.end("Not found");
});

// --- Ensure base directory exists ---
if (!fs.existsSync(BASE_DIR)) {
    fs.mkdirSync(BASE_DIR, { recursive: true });
}

// --- Resilience: catch unhandled errors and keep running ---
process.on("uncaughtException", (err) => {
    console.error(`[WVP2-Server] Uncaught exception: ${err.message}`);
    console.error(err.stack);
});

process.on("unhandledRejection", (reason) => {
    console.error(`[WVP2-Server] Unhandled rejection:`, reason);
});

// --- Start ---
server.listen(PORT, "127.0.0.1", () => {
    console.log(`[WVP2-Server] Listening on http://127.0.0.1:${PORT}`);
    console.log(`[WVP2-Server] Base directory: ${BASE_DIR}`);
    console.log(`[WVP2-Server] Downloads saved to: ${BASE_DIR}\\{Service}\\{Title}\\`);
});

// --- Graceful shutdown ---
function shutdown() {
    console.log("\n[WVP2-Server] Shutting down...");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
