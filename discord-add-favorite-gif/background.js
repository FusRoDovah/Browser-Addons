// Add to Discord Favorites - background service worker.
// Your Discord login token is only read inside a discord.com tab to call Discord's own API.
// It is never returned to the extension, stored, or sent anywhere else.

if (typeof importScripts === "function") importScripts("protobuf.js");

const MIN_GAP_MS = 4000;   // at least this long between two saves to Discord
const MAX_QUEUE = 3;       // refuse more than this many waiting adds (no bulk adding)
const FORMAT_IMAGE = 1, FORMAT_VIDEO = 2;

// ---------- Context menu ----------

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "add-discord-fav",
      title: "Add to Discord favorite GIFs",
      contexts: ["image", "video", "link", "page"]
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "add-discord-fav") return;
  const tw = tab && isTwitterHost(hostOf(tab.url || info.pageUrl)) ? await lastTwitterClick(tab.id) : null;
  let url = pickUrl(info);
  // On x.com the GIF sits under overlays, so use what the content script saw instead.
  if (tw && (tw.src || tw.poster || tw.statusUrl) && !tenorViewUrl(info.linkUrl || "") && !giphyId(info.linkUrl || "")) {
    url = twitterGifMp4(tw.src, tw.poster) || tw.statusUrl || url;
  }
  if (!url) return notify("Nothing to add", "Right-click a GIF, a GIF link, or a Tenor/Giphy/Twitter page.", false);
  enqueue({ url, srcUrl: info.srcUrl, tabId: tab && tab.id, frameId: info.frameId, twitter: tw });
});

async function lastTwitterClick(tabId) {
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: () => window.__discordFavLastClick || null });
    const v = r && r.result;
    return v && Date.now() - v.at < 15000 ? v : null;
  } catch (e) { console.warn("twitter click lookup failed", e); return null; }
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg && msg.type === "add" && typeof msg.url === "string") {
    enqueue({ url: msg.url.trim() }).then(reply);
    return true;
  }
});

// Picks the best link from a right-click. Tenor/Giphy pages win over the media they show,
// because that's how Discord stores favorites from those sites.
function pickUrl(info) {
  const isGifPage = u => !!u && (tenorViewUrl(u) || giphyId(u) || tweetId(u));
  if (isGifPage(info.linkUrl)) return info.linkUrl;
  if (info.srcUrl && isGifPage(info.pageUrl) && sameService(info.srcUrl, info.pageUrl)) return info.pageUrl;
  return info.srcUrl || info.linkUrl || info.pageUrl || "";
}

function sameService(a, b) {
  const svc = u => /(^|\.)tenor\.(com|co)$/.test(hostOf(u)) ? "tenor" : /(^|\.)giphy\.com$/.test(hostOf(u)) ? "giphy" : hostOf(u);
  return svc(a) === svc(b);
}

// ---------- Pacing ----------

let chain = Promise.resolve();
let waiting = 0;
let lastSave = 0;

function enqueue(job) {
  if (waiting >= MAX_QUEUE) {
    const r = { ok: false, message: "Slow down: a few GIFs are already waiting. Try again in a moment." };
    notify("Not added", r.message, false);
    return Promise.resolve(r);
  }
  waiting++;
  setBadge("…", "#5865f2");
  const run = chain.then(async () => {
    const wait = lastSave + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      const r = await addGif(job);
      notify(r.already ? "Already a favorite" : "Added to Discord favorites", r.message, true);
      return { ok: true, ...r };
    } catch (e) {
      console.error(e);
      notify("Couldn't add GIF", e.message || String(e), false);
      return { ok: false, message: e.message || String(e) };
    } finally {
      lastSave = Date.now();
      waiting--;
    }
  });
  chain = run.catch(() => {});
  run.then(r => {
    chrome.storage.local.set({ last: { ...r, url: job.url, at: Date.now() } });
    if (!waiting) setBadge(r.ok ? "✓" : "!", r.ok ? "#23a55a" : "#f23f43", 4000);
  });
  return run;
}

// ---------- Main flow ----------

async function addGif(job) {
  const gif = await resolveGif(job);

  const discord = await getDiscordTab();
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const got = await runInDiscord(discord.tabId, "GET");
      const bytes = PB.base64ToBytes(got.body.settings || "");
      const { favorites, dataVersion } = PB.readSettings(bytes);
      if (favorites.has(gif.url)) return { already: true, message: "That GIF is already in your favorites." };

      let next = PB.addFavorite(bytes, gif);
      const body = { settings: PB.bytesToBase64(next) };
      if (dataVersion != null) body.required_data_version = dataVersion;

      let res = await runInDiscord(discord.tabId, "PATCH", body);
      if (res.status === 400) {
        // Fallback: some servers may not want the versions block echoed back.
        console.warn("Discord said 400, retrying without versions", res.body);
        next = PB.withoutVersions(next);
        res = await runInDiscord(discord.tabId, "PATCH", { ...body, settings: PB.bytesToBase64(next) });
      }
      checkHttp(res);
      if (res.body && res.body.out_of_date) { await sleep(1500); continue; } // changed meanwhile: re-read and merge again

      const saved = PB.readSettings(PB.base64ToBytes((res.body && res.body.settings) || ""));
      if (res.body && res.body.settings && !saved.favorites.has(gif.url)) {
        throw new Error("Discord accepted the request but the GIF isn't in the saved list.");
      }
      return { message: `Saved (${gif.width}×${gif.height}). You now have ${saved.favorites.size || favorites.size + 1} favorites.` };
    }
    throw new Error("Your settings kept changing while saving. Try again in a few seconds.");
  } finally {
    if (discord.opened) chrome.tabs.remove(discord.tabId).catch(() => {});
  }
}

function checkHttp(res) {
  if (res.error === "no-token") throw new Error("Couldn't find your Discord login. Log in at discord.com/app, reload that tab, and try again.");
  if (res.status === 401) throw new Error("Discord says you're not logged in (401). Reload your Discord tab and try again.");
  if (res.status === 429) throw new Error(`Discord is rate limiting (429). Wait ${Math.ceil((res.body && res.body.retry_after) || 30)}s and try again.`);
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Discord returned HTTP ${res.status}: ${JSON.stringify(res.body).slice(0, 200)}`);
  }
}

// ---------- Discord tab ----------

async function getDiscordTab() {
  const tabs = await chrome.tabs.query({ url: ["https://discord.com/*", "https://ptb.discord.com/*", "https://canary.discord.com/*"] });
  const tab = tabs.find(t => /\/(channels|app)/.test(t.url || "")) || tabs[0];
  if (tab) return { tabId: tab.id, opened: false };

  // No Discord tab: open one quietly in the background and close it again afterwards.
  const t = await chrome.tabs.create({ url: "https://discord.com/app", active: false });
  await new Promise(resolve => {
    const done = (id, ch) => { if (id === t.id && ch.status === "complete") { chrome.tabs.onUpdated.removeListener(done); resolve(); } };
    chrome.tabs.onUpdated.addListener(done);
    setTimeout(() => { chrome.tabs.onUpdated.removeListener(done); resolve(); }, 20000);
  });
  for (let i = 0; i < 10; i++) {
    const r = await runInDiscord(t.id, "PING").catch(() => null);
    if (r && !r.error) break;
    await sleep(1000);
  }
  return { tabId: t.id, opened: true };
}

async function runInDiscord(tabId, method, body) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: pageSettingsRequest, args: [method, body || null] });
  const r = res && res.result;
  if (!r) throw new Error("Couldn't talk to the Discord tab. Reload it and try again.");
  if (r.error === "no-token") checkHttp(r);
  if (r.error) throw new Error("Discord request failed: " + r.error);
  return r;
}

// Runs inside discord.com. Self-contained: no references to outer variables.
async function pageSettingsRequest(method, body) {
  function getToken() {
    try {
      const chunk = window.webpackChunkdiscord_app;
      if (chunk) {
        let req;
        chunk.push([[Symbol("add-fav-gif")], {}, r => { req = r; }]);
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
  try {
    const token = getToken();
    if (!token) return { error: "no-token" };
    if (method === "PING") return { status: 200 };
    const res = await fetch("/api/v9/users/@me/settings-proto/2", {
      method,
      headers: Object.assign({ Authorization: token }, body ? { "Content-Type": "application/json" } : {}),
      body: body ? JSON.stringify(body) : undefined
    });
    let data = null;
    try { data = await res.json(); } catch (_) {}
    return { status: res.status, body: data };
  } catch (e) {
    return { error: String(e && e.message || e) };
  }
}

// ---------- Working out what to save ----------

async function resolveGif(job) {
  let url = unwrapProxy(job.url);
  try { url = new URL(url).href; } catch { throw new Error("That isn't a valid link."); }
  if (!/^https?:/.test(url)) throw new Error("Only http(s) links can be added.");

  // tenor.com short links (tenor.com/xyz.gif) and other non-view pages: follow to the view page.
  if (/^(www\.)?tenor\.com$/.test(hostOf(url)) && !tenorViewUrl(url)) {
    try { const r = await fetch(url, { credentials: "omit" }); if (tenorViewUrl(r.url)) url = r.url; } catch {}
  }

  const view = tenorViewUrl(url);
  if (view) return resolveTenorPage(view);

  // Twitter / X: GIFs are MP4s on video.twimg.com. Save the MP4 itself (sending a tweet link
  // from favorites would post the whole tweet embed instead of just the GIF).
  const twMp4 = twitterGifMp4(url, "");
  if (twMp4) {
    const tw = job.twitter;
    const dims = tw && tw.width && tw.height && twitterGifMp4(tw.src, tw.poster) === twMp4 ? { width: tw.width, height: tw.height } : await measureByFetch(twMp4);
    return { url: twMp4, src: twMp4, format: FORMAT_VIDEO, width: dims.width, height: dims.height };
  }
  const tid = tweetId(url);
  if (tid) return resolveTweet(tid);

  const gid = giphyId(url);
  if (gid) {
    const src = `https://media.giphy.com/media/${gid}/giphy.gif`;
    const dims = await measure(src, job);
    return { url: /^(www\.)?giphy\.com$/.test(hostOf(url)) ? url.split("?")[0] : src, src, format: FORMAT_IMAGE, ...dims };
  }

  // Direct media link (GIF, WebP, PNG, MP4, WebM...)
  const video = /\.(mp4|webm|mov)(\?|$)/i.test(url);
  const dims = await measure(url, job);
  // Never save a web page link as a "GIF": only links that look like media or that we could read as media.
  const looksLikeMedia = /\.(gif|gifv|webp|png|apng|jpe?g|avif|mp4|webm|mov)(\?|$)/i.test(url) ||
    /^(cdn\.discordapp\.com|media\.discordapp\.net)$/.test(hostOf(url));
  if (dims.fallback && !looksLikeMedia) {
    throw new Error("That link is a web page, not a GIF file. Right-click the GIF itself, or use a Tenor/Giphy/Twitter link.");
  }
  return { url, src: url, format: dims.video || video ? FORMAT_VIDEO : FORMAT_IMAGE, width: dims.width, height: dims.height };
}

// Discord stores Tenor favorites as url = tenor.com/view page, src = the MP4, format = video.
async function resolveTenorPage(view) {
  const res = await fetch(view, { credentials: "omit" });
  if (!res.ok) throw new Error(`Tenor page didn't load (HTTP ${res.status}).`);
  const html = await res.text();
  const meta = name => {
    const re = new RegExp(`<meta[^>]+(?:property|name)=["']${name.replace(/:/g, "\\:")}["'][^>]*>`, "i");
    const tag = html.match(re);
    const c = tag && tag[0].match(/content=["']([^"']+)["']/i);
    return c ? c[1].replace(/&amp;/g, "&") : "";
  };
  const clean = html.replace(/\\u002F/gi, "/").replace(/\\\//g, "/");
  let src = meta("og:video:secure_url") || meta("og:video") || meta("twitter:player:stream") ||
    (clean.match(/https:\/\/(?:media\d*|c)\.tenor\.com\/[^"'\s<>\\]+?\.mp4/) || [])[0] || "";
  let width = parseInt(meta("og:video:width"), 10) || 0;
  let height = parseInt(meta("og:video:height"), 10) || 0;
  if (!src) {
    // No MP4 found: fall back to the GIF image.
    src = meta("og:image") || (clean.match(/https:\/\/(?:media\d*|c)\.tenor\.com\/[^"'\s<>\\]+?\.gif/) || [])[0] || "";
    if (!src) throw new Error("Couldn't find the GIF on that Tenor page.");
    width = parseInt(meta("og:image:width"), 10) || 0;
    height = parseInt(meta("og:image:height"), 10) || 0;
    if (!width || !height) ({ width, height } = await measureByFetch(src));
    return { url: view, src, format: FORMAT_IMAGE, width, height };
  }
  if (!width || !height) ({ width, height } = await measureByFetch(src));
  return { url: view, src, format: FORMAT_VIDEO, width, height };
}

// Looks up a tweet's GIF through Twitter's public embed service (the one used by embedded tweets).
async function resolveTweet(id) {
  const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");
  const res = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${token}`, { credentials: "omit" });
  if (res.status === 404) throw new Error("Couldn't load that tweet. It may be deleted, private, or age-restricted. Try right-clicking the GIF itself on x.com.");
  if (!res.ok) throw new Error(`Couldn't load that tweet (HTTP ${res.status}).`);
  const data = await res.json();
  const media = [...(data.mediaDetails || []), ...((data.quoted_tweet && data.quoted_tweet.mediaDetails) || [])];
  const gif = media.find(m => m.type === "animated_gif");
  if (!gif) {
    throw new Error(media.some(m => m.type === "video") ? "That tweet has a video, not a GIF." : "That tweet has no GIF.");
  }
  const variants = ((gif.video_info && gif.video_info.variants) || []).filter(v => /mp4/.test(v.content_type || v.url || ""));
  variants.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  const src = variants.length ? variants[0].url.split("?")[0] : twitterGifMp4("", gif.media_url_https || "");
  if (!src) throw new Error("Couldn't find the GIF file in that tweet.");
  let { width, height } = gif.original_info || {};
  if (!width || !height) ({ width, height } = await measureByFetch(src));
  return { url: src, src, format: FORMAT_VIDEO, width, height };
}

// Size of the GIF: ask the page it was right-clicked on first, then download and read the header.
async function measure(url, job) {
  if (job.tabId != null) {
    try {
      const [r] = await chrome.scripting.executeScript({
        target: { tabId: job.tabId, frameIds: job.frameId ? [job.frameId] : [0] },
        func: pageMeasure, args: [job.srcUrl || url, url]
      });
      if (r && r.result && r.result.width && r.result.height) return r.result;
    } catch (e) { console.warn("page measure failed", e); }
  }
  return measureByFetch(url);
}

// Runs in the page that was right-clicked. Self-contained.
async function pageMeasure(srcUrl, url) {
  for (const el of document.querySelectorAll("img, video")) {
    const s = el.currentSrc || el.src;
    if (s !== srcUrl && s !== url) continue;
    if (el.tagName === "IMG" && el.naturalWidth) return { width: el.naturalWidth, height: el.naturalHeight };
    if (el.tagName === "VIDEO" && el.videoWidth) return { width: el.videoWidth, height: el.videoHeight, video: true };
  }
  const isVideo = /\.(mp4|webm|mov)(\?|$)/i.test(url);
  return await new Promise(resolve => {
    const el = document.createElement(isVideo ? "video" : "img");
    const t = setTimeout(() => resolve(null), 8000);
    if (isVideo) {
      el.muted = true; el.preload = "metadata";
      el.onloadedmetadata = () => { clearTimeout(t); resolve({ width: el.videoWidth, height: el.videoHeight, video: true }); };
    } else {
      el.onload = () => { clearTimeout(t); resolve({ width: el.naturalWidth, height: el.naturalHeight }); };
    }
    el.onerror = () => { clearTimeout(t); resolve(null); };
    el.src = url;
  });
}

async function measureByFetch(url) {
  try {
    const res = await fetch(url, { credentials: "omit" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const d = new Uint8Array(await res.arrayBuffer());
    const dims = readDims(d);
    if (dims) return dims;
  } catch (e) { console.warn("measure by fetch failed", url, e); }
  return { width: 498, height: 280, fallback: true }; // sensible default so Discord still shows it
}

function readDims(d) {
  const u16le = o => d[o] | (d[o + 1] << 8);
  const u24le = o => d[o] | (d[o + 1] << 8) | (d[o + 2] << 16);
  const u32be = o => ((d[o] << 24) >>> 0) + (d[o + 1] << 16) + (d[o + 2] << 8) + d[o + 3];
  const str = (o, n) => String.fromCharCode(...d.subarray(o, o + n));
  if (str(0, 4) === "GIF8") return { width: u16le(6), height: u16le(8) };
  if (d[0] === 0x89 && str(1, 3) === "PNG") return { width: u32be(16), height: u32be(20) };
  if (str(0, 4) === "RIFF" && str(8, 4) === "WEBP") {
    const kind = str(12, 4);
    if (kind === "VP8X") return { width: 1 + u24le(24), height: 1 + u24le(27) };
    if (kind === "VP8L") { const b = d[21] | (d[22] << 8) | (d[23] << 16) | (d[24] << 24); return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 }; }
    if (kind === "VP8 ") return { width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff };
  }
  // MP4/MOV: find a 'tkhd' box with a non-zero size (the video track).
  for (let i = 4; i + 4 < d.length; i++) {
    if (d[i] !== 0x74 || str(i, 4) !== "tkhd") continue;
    const v = d[i + 4];
    const base = i + 4 + 4 + (v === 1 ? 32 : 20) + 8 + 2 + 2 + 2 + 2 + 36;
    const w = u32be(base) >>> 16, h = u32be(base + 4) >>> 16;
    if (w && h) return { width: w, height: h, video: true };
  }
  return null;
}

// ---------- URL helpers ----------

function hostOf(u) { try { return new URL(u).hostname; } catch { return ""; } }

function tenorViewUrl(u) {
  try {
    const x = new URL(u);
    if (/(^|\.)tenor\.com$/.test(x.hostname) && /^\/(?:[a-z]{2}(?:-[A-Z]{2})?\/)?view\//.test(x.pathname)) {
      return "https://tenor.com" + x.pathname.replace(/^\/[a-z]{2}(?:-[A-Z]{2})?\/view\//, "/view/");
    }
  } catch {}
  return null;
}

// giphy.com/gifs/some-name-ID, giphy.com/embed/ID, media*.giphy.com/media/(v1.../)ID/xxx.gif, i.giphy.com/ID.gif
function giphyId(u) {
  try {
    const x = new URL(u);
    if (!/(^|\.)giphy\.com$/.test(x.hostname)) return null;
    let m = x.pathname.match(/^\/(?:gifs|stickers|clips)\/(?:[^/]*-)?([A-Za-z0-9]+)\/?$/) ||
      x.pathname.match(/^\/embed\/([A-Za-z0-9]+)/) ||
      x.pathname.match(/^\/media\/(?:v1\.[^/]+\/)?([A-Za-z0-9]+)\//);
    if (!m && x.hostname === "i.giphy.com") m = x.pathname.match(/^\/([A-Za-z0-9]+)\.(gif|webp|mp4)$/);
    return m ? m[1] : null;
  } catch { return null; }
}

function isTwitterHost(h) { return /(^|\.)(x|twitter)\.com$/.test(h); }

// x.com/user/status/123, twitter.com/i/web/status/123, fxtwitter/vxtwitter/fixupx links too
function tweetId(u) {
  try {
    const x = new URL(u);
    if (!/(^|\.)(x|twitter|fxtwitter|vxtwitter|fixupx|fixvx)\.com$/.test(x.hostname)) return null;
    const m = x.pathname.match(/\/status(?:es)?\/(\d{5,})/);
    return m ? m[1] : null;
  } catch { return null; }
}

// Turns a Twitter GIF video link or its thumbnail into the MP4 link:
// video.twimg.com/tweet_video/<id>.mp4  <-  pbs.twimg.com/tweet_video_thumb/<id>.jpg
function twitterGifMp4(src, poster) {
  for (const u of [src, poster]) {
    try {
      const x = new URL(u);
      if (x.hostname === "video.twimg.com" && /^\/tweet_video\/[^/]+\.mp4$/.test(x.pathname)) return x.origin + x.pathname;
      const m = x.hostname === "pbs.twimg.com" && x.pathname.match(/^\/tweet_video_thumb\/([^/.]+)/);
      if (m) return `https://video.twimg.com/tweet_video/${m[1]}.mp4`;
    } catch {}
  }
  return "";
}

// Discord's image proxy wraps outside links: images-ext-N.discordapp.net/external/<sig>/https/host/path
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

// ---------- UI bits ----------

function notify(title, message, ok) {
  chrome.notifications.create({ type: "basic", iconUrl: "icons/icon128.png", title, message: message || "", priority: ok ? 0 : 1 }, () => void chrome.runtime.lastError);
}

let badgeTimer;
function setBadge(text, color, clearAfter) {
  clearTimeout(badgeTimer);
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
  if (clearAfter) badgeTimer = setTimeout(() => chrome.action.setBadgeText({ text: "" }), clearAfter);
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

if (typeof module !== "undefined") module.exports = { tweetId, twitterGifMp4, pickUrl, tenorViewUrl, giphyId, unwrapProxy, readDims };
