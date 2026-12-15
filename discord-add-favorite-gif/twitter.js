// Content script for x.com / twitter.com.
// Twitter covers its GIFs with overlays, so a right-click usually doesn't "see" the video.
// This remembers which tweet GIF you right-clicked, so the menu item can find it.
// It only reads the page; nothing is sent anywhere.

document.addEventListener("contextmenu", e => {
  try {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;
    const article = t.closest("article");
    const box = t.closest('[data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="videoComponent"]') || article;
    const video = (t.tagName === "VIDEO" && t) || (box && box.querySelector("video"));
    let statusUrl = "";
    if (article) {
      const a = article.querySelector('a[href*="/status/"] time') ? article.querySelector('a[href*="/status/"] time').closest("a") : article.querySelector('a[href*="/status/"]');
      if (a) statusUrl = a.href.replace(/(\/status\/\d+).*$/, "$1");
    }
    if (!statusUrl && /\/status\/\d+/.test(location.pathname)) statusUrl = location.origin + location.pathname.replace(/(\/status\/\d+).*$/, "$1");
    window.__discordFavLastClick = {
      at: Date.now(),
      src: video ? (video.currentSrc || video.src || (video.querySelector("source") || {}).src || "") : "",
      poster: video ? video.poster || "" : "",
      width: video ? video.videoWidth : 0,
      height: video ? video.videoHeight : 0,
      statusUrl
    };
  } catch (_) {}
}, true);
