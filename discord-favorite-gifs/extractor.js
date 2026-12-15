// Discord Favorite GIFs Downloader - extractor page.
// Your Discord login token is only used inside the discord.com tab to call Discord's own API.
// It is never returned to this page, stored, or sent anywhere else.

const $ = id => document.getElementById(id);
const grid = $("grid");
let items = [];          // { gif, el, selected }

function setStatus(text, cls = "") {
  $("status").textContent = text;
  $("status").className = cls;
}

// ---------- Functions injected into the discord.com tab (page context) ----------

// Runs inside discord.com. Self-contained: no references to outer variables.
async function pageFetchFavorites() {
  function getToken() {
    try {
      const chunk = window.webpackChunkdiscord_app;
      if (chunk) {
        let req;
        chunk.push([[Symbol("gif-extractor")], {}, r => { req = r; }]);
        chunk.pop();
        for (const m of Object.values((req && req.c) || {})) {
          try {
            const e = m && m.exports;
            if (!e || (typeof e !== "object" && typeof e !== "function")) continue;
            const cands = [e, e.default, ...Object.values(e)];
            for (const c of cands) {
              if (c && typeof c.getToken === "function") {
                const t = c.getToken();
                if (typeof t === "string" && t.length > 20) return t;
              }
            }
          } catch (_) {}
        }
      }
    } catch (_) {}
    try {
      const f = document.createElement("iframe");
      f.style.display = "none";
      document.body.appendChild(f);
      const raw = f.contentWindow.localStorage.getItem("token");
      f.remove();
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return null;
  }
  const token = getToken();
  if (!token) return { error: "no-token" };
  const res = await fetch("/api/v9/users/@me/settings-proto/2", { headers: { Authorization: token } });
  if (!res.ok) return { error: "http", status: res.status };
  const data = await res.json();
  return { settings: data.settings || "" };
}

// Runs inside discord.com. Asks Discord for fresh signed links for old attachment URLs.
async function pageRefreshUrls(urls) {
  function getToken() {
    try {
      const chunk = window.webpackChunkdiscord_app;
      let req;
      chunk.push([[Symbol("gif-extractor")], {}, r => { req = r; }]);
      chunk.pop();
      for (const m of Object.values((req && req.c) || {})) {
        try {
          const e = m && m.exports;
          if (!e || (typeof e !== "object" && typeof e !== "function")) continue;
          for (const c of [e, e.default, ...Object.values(e)]) {
            if (c && typeof c.getToken === "function") {
              const t = c.getToken();
              if (typeof t === "string" && t.length > 20) return t;
            }
          }
        } catch (_) {}
      }
    } catch (_) {}
    try {
      const f = document.createElement("iframe");
      f.style.display = "none";
      document.body.appendChild(f);
      const raw = f.contentWindow.localStorage.getItem("token");
      f.remove();
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return null;
  }
  const token = getToken();
  if (!token) return { error: "no-token" };
  const map = {};
  for (let i = 0; i < urls.length; i += 50) {
    const res = await fetch("/api/v9/attachments/refresh-urls", {
      method: "POST",
      headers: { Authorization: token, "Content-Type": "application/json" },
      body: JSON.stringify({ attachment_urls: urls.slice(i, i + 50) })
    });
    if (!res.ok) continue;
    const data = await res.json();
    for (const r of data.refreshed_urls || []) map[r.original] = r.refreshed;
    await new Promise(r => setTimeout(r, 300));
  }
  return { map };
}

// ---------- Helpers ----------

async function findDiscordTab() {
  const tabs = await chrome.tabs.query({ url: ["https://discord.com/*"] });
  return tabs.find(t => /\/(channels|app)/.test(t.url || "")) || tabs[0] || null;
}

async function runInDiscord(func, args = []) {
  const tab = await findDiscordTab();
  if (!tab) throw new Error("No discord.com tab found. Open https://discord.com/app, log in, and try again.");
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", func, args });
  return res && res.result;
}

function isDiscordAttachment(u) {
  try {
    const x = new URL(u);
    return /^(cdn\.discordapp\.com|media\.discordapp\.net)$/.test(x.hostname) && x.pathname.startsWith("/attachments/");
  } catch { return false; }
}

function toCdnUrl(u) {
  return u.replace("://media.discordapp.net/", "://cdn.discordapp.com/");
}

// ---------- Tenor ----------
// Discord stores Tenor favorites as an MP4 link (src) plus the tenor.com/view page (url).
// Tenor media links look like .../<base><4-char format code>/<slug>.<ext>; "AAAC" is the full GIF.
// Old-style links (media.tenor.co/videos/<hash>/mp4, /images/<hash>/tenor.gif) can't be converted,
// so we read the Tenor page and take the GIF link from it.

function isTenorHost(h) { return /(^|\.)tenor\.(com|co)$/.test(h); }

function tenorDirectGifs(u) {
  try {
    const x = new URL(u);
    if (!isTenorHost(x.hostname)) return [];
    if (/\.gif$/i.test(x.pathname) && /AAAC\//.test(x.pathname)) return [x.origin + x.pathname];
    const m = x.pathname.match(/^\/(?:m\/)?([A-Za-z0-9_-]{8,})([A-Za-z0-9_-]{4})\/([^/]+?)(?:\.[A-Za-z0-9]+)?$/);
    if (!m) return [];
    const [, base, , slug] = m;
    return [
      `https://media.tenor.com/${base}AAAC/${slug}.gif`,
      `https://media1.tenor.com/m/${base}AAAC/${slug}.gif`,
      `https://c.tenor.com/${base}AAAC/${slug}.gif`
    ];
  } catch { return []; }
}

function tenorViewUrl(gif) {
  for (const u of [gif.url, gif.src]) {
    try {
      const x = new URL(u);
      if (/(^|\.)tenor\.com$/.test(x.hostname) && x.pathname.startsWith("/view/")) return x.origin + x.pathname;
    } catch {}
  }
  return null;
}

const tenorPageCache = new Map();
function scrapeTenorPage(viewUrl) {
  if (!tenorPageCache.has(viewUrl)) {
    tenorPageCache.set(viewUrl, (async () => {
      const res = await fetch(viewUrl, { credentials: "omit" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const html = (await res.text()).replace(/\\u002F/gi, "/").replace(/\\\//g, "/").replace(/&amp;/g, "&");
      const found = [...new Set(html.match(/https:\/\/(?:media\d*|c)\.tenor\.com\/[^"'\s<>\\]+?\.gif/g) || [])];
      // Full-size GIF (AAAC) first, then any other GIF rendition.
      found.sort((x, y) => (/AAAC\//.test(y) ? 1 : 0) - (/AAAC\//.test(x) ? 1 : 0));
      if (!found.length) {
        const mp4 = html.match(/https:\/\/(?:media\d*|c)\.tenor\.com\/[^"'\s<>\\]+?\.mp4/g) || [];
        return [...new Set(mp4.flatMap(tenorDirectGifs))];
      }
      return found;
    })().catch(e => { console.warn("tenor page failed", viewUrl, e); return []; }));
  }
  return tenorPageCache.get(viewUrl);
}

// Ordered list of links to try for one favorite. Entries can be strings or { page } (read lazily).
// Discord's image proxy wraps outside links: images-ext-N.discordapp.net/external/<sig>/https/media.tenor.com/...
// Returns the original link, or the input if it isn't a proxy link.
function unwrapProxy(u) {
  try {
    const x = new URL(u);
    if (!/^images-ext-\d+\.discordapp\.net$/.test(x.hostname)) return u;
    const m = x.pathname.match(/^\/external\/[^/]+\/(https?)\/(.+)$/);
    if (!m) return u;
    let rest = m[2];
    const q = rest.search(/%3F/i);
    if (q >= 0) rest = rest.slice(0, q) + "?" + decodeURIComponent(rest.slice(q + 3));
    return `${m[1]}://${rest}`;
  } catch { return u; }
}

function candidateUrls(gif, url) {
  const list = [];
  const orig = unwrapProxy(url);
  const viewUrl = tenorViewUrl(gif);
  const tenor = viewUrl || isTenorHost(hostOf(orig));
  if (tenor && $("tenorGif").checked) {
    list.push(...tenorDirectGifs(orig));
    if (viewUrl) list.push({ page: viewUrl });
  }
  for (const u of [orig, url]) {
    if (!/^https:\/\/(www\.)?tenor\.com\/view\//.test(u)) list.push(u);
  }
  if (tenor && viewUrl && !$("tenorGif").checked) list.push({ page: viewUrl }); // MP4 link dead: still get the GIF
  if (gif.url && gif.url !== url && !/(^|\.)(tenor|giphy)\.com$/.test(hostOf(gif.url))) list.push(unwrapProxy(gif.url), gif.url);
  return [...new Set(list)];
}

// Fetches the first working candidate. Returns { data, ext, url }.
async function fetchGif(gif, url) {
  const tried = new Set();
  for (const c of candidateUrls(gif, url)) {
    const urls = typeof c === "string" ? [c] : await scrapeTenorPage(c.page);
    for (const u of urls) {
      if (tried.has(u)) continue;
      tried.add(u);
      try {
        const data = await fetchBytes(u);
        const ext = data.length >= 64 && sniffExt(data);
        // Error pages (XML/JSON/HTML) sometimes come back with status 200: never keep them.
        if (!ext) throw new Error("not an image or video");
        return { data, ext, url: u };
      } catch (e) { console.warn("fetch failed", u, e); }
    }
  }
  throw new Error("no working link");
}

function sanitize(s) {
  return s.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 80) || "gif";
}

const KNOWN_EXT = ["gif", "mp4", "webm", "webp", "png", "jpg", "jpeg", "mov"];

function extOf(u) {
  try {
    const p = new URL(u).pathname;
    const m = p.match(/\.([A-Za-z0-9]+)$/);
    if (m && KNOWN_EXT.includes(m[1].toLowerCase())) return m[1].toLowerCase();
  } catch {}
  return null;
}

function niceName(gif) {
  try {
    const k = new URL(gif.url);
    if (/(^|\.)tenor\.com$/.test(k.hostname) && k.pathname.startsWith("/view/")) {
      return k.pathname.slice(6).replace(/-gif-\d+$/, "").replace(/-\d+$/, "");
    }
    if (/(^|\.)giphy\.com$/.test(k.hostname)) {
      const seg = k.pathname.split("/").filter(Boolean).pop();
      if (seg) return seg;
    }
  } catch {}
  for (const u of [gif.src, gif.url]) {
    try {
      const seg = decodeURIComponent(new URL(u).pathname.split("/").filter(Boolean).pop() || "");
      const base = seg.replace(/\.[A-Za-z0-9]+$/, "");
      if (base && !KNOWN_EXT.includes(base.toLowerCase())) return base;
    } catch {}
  }
  return "gif";
}

// ---------- UI ----------

function updateButtons() {
  const has = items.length > 0;
  const n = items.filter(i => i.selected).length;
  $("download").disabled = n === 0;
  $("download").textContent = n === items.length && has ? `Download all (${n})` : `Download selected (${n})`;
  for (const id of ["export", "copy", "selAll", "selNone"]) $(id).disabled = !has;
}

const observer = new IntersectionObserver(entries => {
  for (const e of entries) {
    const media = e.target.querySelector("img, video");
    if (!media) continue;
    if (e.isIntersecting) {
      if (!media.src) media.src = media.dataset.src;
      if (media.tagName === "VIDEO") media.play().catch(() => {});
    } else if (media.tagName === "VIDEO") {
      media.pause();
    }
  }
}, { rootMargin: "200px" });

function render() {
  grid.innerHTML = "";
  items.forEach((item, i) => {
    const { gif } = item;
    const card = document.createElement("div");
    card.className = "card selected";
    const box = document.createElement("div");
    box.className = "media";
    const src = gif.src || gif.url;
    const isVideo = gif.format === 2 || /\.(mp4|webm|mov)(\?|$)/i.test(src);
    const media = document.createElement(isVideo ? "video" : "img");
    media.dataset.src = src;
    if (isVideo) { media.muted = true; media.loop = true; media.playsInline = true; media.preload = "none"; }
    else media.loading = "lazy";
    box.appendChild(media);
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = true;
    const state = document.createElement("span");
    state.className = "state";
    state.hidden = true;
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `${i + 1}. ${niceName(gif)}`;
    meta.title = gif.url;
    card.append(box, cb, state, meta);
    const toggle = v => { item.selected = v; cb.checked = v; card.classList.toggle("selected", v); updateButtons(); };
    card.addEventListener("click", e => { if (e.target !== cb) toggle(!item.selected); });
    cb.addEventListener("change", () => toggle(cb.checked));
    item.el = card; item.cb = cb; item.state = state; item.toggle = toggle;
    grid.appendChild(card);
    observer.observe(card);
  });
  updateButtons();
}

function markState(item, text, cls) {
  item.state.hidden = false;
  item.state.textContent = text;
  item.state.className = "state " + cls;
}

// ---------- Actions ----------

async function ensurePermission() {
  const origins = ["https://discord.com/*"];
  if (await chrome.permissions.contains({ origins })) return true;
  return chrome.permissions.request({ origins });
}

async function scan() {
  $("scan").disabled = true;
  setStatus("Reading favorites from your Discord tab...");
  try {
    if (!(await ensurePermission())) throw new Error("Permission to access discord.com was not granted.");
    const res = await runInDiscord(pageFetchFavorites);
    if (!res) throw new Error("The Discord tab did not answer. Reload it and try again.");
    if (res.error === "no-token") throw new Error("Couldn't find your Discord login in that tab. Make sure you're logged in at discord.com/app, reload the tab, and try again.");
    if (res.error === "http") throw new Error(`Discord answered with HTTP ${res.status}. Reload the Discord tab and try again.`);
    if (!res.settings) throw new Error("Discord returned no favorites data (you may have no favorite GIFs).");
    const gifs = decodeFavoriteGifs(res.settings).sort((a, b) => b.order - a.order);
    items = gifs.map(gif => ({ gif, selected: true }));
    render();
    setStatus(gifs.length ? `Found ${gifs.length} favorite GIFs.` : "No favorite GIFs found.", gifs.length ? "ok" : "");
  } catch (e) {
    setStatus(e.message || String(e), "error");
  } finally {
    $("scan").disabled = false;
  }
}

async function download() {
  const chosen = items.filter(i => i.selected);
  if (!chosen.length) return;
  const folder = sanitize($("folder").value.trim() || "Discord Favorite GIFs");
  const zipMode = $("mode").value === "zip";
  {
    // GIFs are read directly, which needs site access for every GIF host.
    // Brave/Chrome can block this ("Site access" setting), so check and ask once.
    const origins = [...new Set([
      ...chrome.runtime.getManifest().host_permissions,
      ...chosen.flatMap(i => [i.gif.src, i.gif.url]).filter(Boolean).map(unwrapProxy).map(originPattern).filter(Boolean)
        .filter(o => !COVERED_HOSTS.some(h => h.test(o)))
    ])];
    let ok = false;
    try { ok = await chrome.permissions.contains({ origins }); } catch (e) { console.warn(e); }
    if (!ok) {
      try { ok = await chrome.permissions.request({ origins }); } catch (e) { console.warn(e); }
    }
    if (!ok) {
      const required = chrome.runtime.getManifest().host_permissions;
      let base = false;
      try { base = await chrome.permissions.contains({ origins: required }); } catch {}
      if (!base) {
        setStatus('Brave is blocking access to Discord/Tenor/Giphy for this addon, so GIFs can\'t be read. Open brave://extensions, click "Details" on this addon, set "Site access" to "On all sites", then try again.', "error");
        return;
      }
    }
  }
  $("download").disabled = true;
  $("scan").disabled = true;

  // Refresh expiring Discord attachment links first.
  let refreshed = {};
  if ($("refresh").checked) {
    const old = [...new Set(chosen.map(i => i.gif.src || i.gif.url).filter(isDiscordAttachment).map(toCdnUrl))];
    if (old.length) {
      setStatus(`Refreshing ${old.length} Discord attachment links...`);
      try {
        const r = await runInDiscord(pageRefreshUrls, [old]);
        refreshed = (r && r.map) || {};
      } catch (e) { console.warn("refresh failed", e); }
    }
  }

  const pad = String(items.length).length;
  if (zipMode) {
    try {
      await fetchAll(chosen, refreshed, folder, pad, true);
    } catch (e) {
      setStatus(e.message || String(e), "error");
    }
    $("scan").disabled = false;
    updateButtons();
    return;
  }
  try {
    await fetchAll(chosen, refreshed, folder, pad, false);
  } catch (e) {
    setStatus(e.message || String(e), "error");
  }
  $("scan").disabled = false;
  updateButtons();
}

const COVERED_HOSTS = [/^https:\/\/([^/]+\.)?(discord\.com|discordapp\.com|discordapp\.net|tenor\.com|tenor\.co|giphy\.com)\/\*$/];

function originPattern(u) {
  try { const x = new URL(u); return `${x.protocol}//${x.hostname}/*`; } catch { return null; }
}

async function fetchBytes(url) {
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return new Uint8Array(await res.arrayBuffer());
}

// Brave picks the file extension from the type, so every saved file needs the right one.
const MIME = { gif: "image/gif", mp4: "video/mp4", webm: "video/webm", webp: "image/webp", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", mov: "video/quicktime" };

// Keeps the blob link alive until Brave has finished writing the file.
// (Revoking it on a timer cut off big ZIP parts part-way, leaving the download stuck.)
function waitForDownload(id) {
  return new Promise(resolve => {
    function check(delta) {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === "complete" || delta.state.current === "interrupted") {
        chrome.downloads.onChanged.removeListener(check);
        resolve(delta.state.current);
      }
    }
    chrome.downloads.onChanged.addListener(check);
    chrome.downloads.search({ id }).then(([d]) => {
      if (d && (d.state === "complete" || d.state === "interrupted")) {
        chrome.downloads.onChanged.removeListener(check);
        resolve(d.state);
      }
    });
  });
}

async function saveBlob(blob, filename, wait = false) {
  const url = URL.createObjectURL(blob);
  let id;
  try {
    id = await chrome.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false });
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
  const finished = waitForDownload(id).then(state => { URL.revokeObjectURL(url); return state; });
  if (wait) {
    const state = await finished;
    if (state !== "complete") throw new Error(`Saving ${filename} was cancelled or failed.`);
  }
}

// ZIP files can't go past 4 GB, and huge ZIPs use a lot of memory, so big sets are split into parts.
const PART_LIMIT = 2.5 * 1024 * 1024 * 1024;

async function fetchAll(chosen, refreshed, folder, pad, zip) {
  let files = [];
  let partBytes = 0, partNo = 0;
  const parts = [];
  const used = new Set();
  let done = 0, failed = 0, next = 0, bytes = 0;
  const failedNames = [];
  let saving = Promise.resolve();

  function flushPart(extra) {
    const batch = files;
    files = [];
    partBytes = 0;
    partNo++;
    const no = partNo;
    batch.sort((a, b) => a.order - b.order);
    if (extra) batch.push(extra);
    // Save parts one after another so Brave gets them in order.
    saving = saving.then(async () => {
      const name = `${folder} - part ${no}.zip`;
      await saveBlob(createZip(batch), name);
      parts.push(name);
    });
    return saving;
  }

  async function worker() {
    while (next < chosen.length) {
      const item = chosen[next++];
      const { gif } = item;
      let url = gif.src || gif.url;
      if (isDiscordAttachment(url) && refreshed[toCdnUrl(url)]) url = refreshed[toCdnUrl(url)];
      const index = String(items.indexOf(item) + 1).padStart(pad, "0");
      const name = sanitize(niceName(gif));
      markState(item, "...", "");
      try {
        const { data, ext } = await fetchGif(gif, url);
        let fname = `${index} - ${name}.${ext}`;
        for (let n = 2; used.has(fname); n++) fname = `${index} - ${name} (${n}).${ext}`;
        used.add(fname);
        bytes += data.length;
        if (zip) {
          if (partBytes + data.length > PART_LIMIT && files.length) flushPart(); // saves in the background
          files.push({ order: items.indexOf(item), name: fname, data });
          partBytes += data.length + 100 + fname.length;
        } else {
          await saveBlob(new Blob([data], { type: MIME[ext] || "application/octet-stream" }), `${folder}/${fname}`);
        }
        done++;
        markState(item, ext, "done");
      } catch (e) {
        failed++;
        failedNames.push(`${index} - ${name}: ${gif.url}${gif.src && gif.src !== gif.url ? "  (media: " + gif.src + ")" : ""}`);
        markState(item, "failed", "failed");
      }
      setStatus(`Fetching GIFs: ${done + failed} of ${chosen.length}${failed ? ` (${failed} failed)` : ""}` +
        `${zip && partNo ? ` - ${partNo} ZIP part${partNo > 1 ? "s" : ""} saved so far` : ""}...`);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  if (!done) {
    throw new Error("None of the selected GIFs could be fetched.");
  }

  const failedTxt = failedNames.length
    ? new TextEncoder().encode("These favorites could not be downloaded:\r\n" + failedNames.join("\r\n") + "\r\n")
    : null;
  const failedEntry = failedTxt ? { order: Infinity, name: "_failed.txt", data: failedTxt } : null;
  const gb = bytes / 1073741824;
  const size = gb >= 1 ? `${gb.toFixed(2)} GB` : `${(bytes / 1048576).toFixed(1)} MB`;
  if (zip) {
    setStatus("Building ZIP...");
    if (partNo === 0) {
      files.sort((a, b) => a.order - b.order);
      if (failedEntry) files.push(failedEntry);
      await saveBlob(createZip(files), `${folder}.zip`);
      files = [];
      setStatus(`Saved ${folder}.zip (${done} GIFs, ${size}) to your Downloads folder.` +
        (failed ? ` ${failed} couldn't be fetched; they're listed in _failed.txt inside the ZIP.` : ""), failed ? "" : "ok");
    } else {
      if (files.length || failedEntry) await flushPart(failedEntry);
      await saving;
      setStatus(`Saved ${done} GIFs (${size}) as ${parts.length} ZIP files ("${folder} - part 1.zip" to "part ${parts.length}") in your Downloads folder.` +
        (failed ? ` ${failed} couldn't be fetched; they're listed in _failed.txt inside the last part.` : ""), failed ? "" : "ok");
    }
  } else {
    if (failedTxt) await saveBlob(new Blob([failedTxt], { type: "text/plain" }), `${folder}/_failed.txt`);
    setStatus(`Saved ${done} GIFs (${size}) to Downloads/${folder}.` +
      (failed ? ` ${failed} couldn't be fetched; see _failed.txt in that folder.` : ""), failed ? "" : "ok");
  }
}

function hostOf(u) { try { return new URL(u).hostname; } catch { return ""; } }

function sniffExt(d) {
  if (d[0] === 0x47 && d[1] === 0x49 && d[2] === 0x46) return "gif";
  if (d[0] === 0x89 && d[1] === 0x50) return "png";
  if (d[0] === 0xff && d[1] === 0xd8) return "jpg";
  if (d[8] === 0x57 && d[9] === 0x45 && d[10] === 0x42 && d[11] === 0x50) return "webp";
  if (d[4] === 0x66 && d[5] === 0x74 && d[6] === 0x79 && d[7] === 0x70) return "mp4";
  if (d[0] === 0x1a && d[1] === 0x45 && d[2] === 0xdf && d[3] === 0xa3) return "webm";
  return null;
}

async function exportList() {
  const data = items.map((i, n) => ({ index: n + 1, name: niceName(i.gif), ...i.gif }));
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const folder = sanitize($("folder").value.trim() || "Discord Favorite GIFs");
  await chrome.downloads.download({ url, filename: `${folder}/favorite-gifs.json`, conflictAction: "uniquify", saveAs: false });
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function copyUrls() {
  const text = items.filter(i => i.selected).map(i => i.gif.src || i.gif.url).join("\n");
  await navigator.clipboard.writeText(text);
  setStatus(`Copied ${items.filter(i => i.selected).length} URLs to the clipboard.`, "ok");
}

$("scan").addEventListener("click", scan);
$("download").addEventListener("click", download);
$("export").addEventListener("click", exportList);
$("copy").addEventListener("click", copyUrls);
$("selAll").addEventListener("click", () => items.forEach(i => i.toggle(true)));
$("selNone").addEventListener("click", () => items.forEach(i => i.toggle(false)));

chrome.storage.local.get({ folder: "Discord Favorite GIFs", tenorGif: true, refresh: true, mode: "zip" }).then(s => {
  $("mode").value = s.mode; $("folder").value = s.folder; $("tenorGif").checked = s.tenorGif; $("refresh").checked = s.refresh;
});
for (const id of ["mode", "folder", "tenorGif", "refresh"]) {
  $(id).addEventListener("change", () => chrome.storage.local.set({
    mode: $("mode").value, folder: $("folder").value, tenorGif: $("tenorGif").checked, refresh: $("refresh").checked
  }));
}
