// Minimal protobuf reader/writer for Discord's "frecency" user settings (settings-proto type 2).
// FrecencyUserSettings: versions = 1 (Versions: client_version=1, server_version=2, data_version=3),
//                       favorite_gifs = 2 (FavoriteGIFs: gifs = 1, map<string url, FavoriteGIF>)
// FavoriteGIF: format = 1 (0 none, 1 image, 2 video), src = 2, width = 3, height = 4, order = 5
//
// Everything we don't touch is copied byte for byte, so other settings (emoji/sticker history,
// favorite emojis, etc.) are left exactly as Discord sent them.

const PB = (() => {
  const utf8dec = new TextDecoder();
  const utf8enc = new TextEncoder();

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToBase64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  // Returns [{ field, wire, value, start, end }] where start/end cover the whole field (tag included).
  function parse(bytes) {
    const fields = [];
    let pos = 0;
    function varint() {
      let result = 0, mul = 1, b;
      do {
        if (pos >= bytes.length) throw new Error("Truncated varint");
        b = bytes[pos++];
        result += (b & 0x7f) * mul;
        mul *= 128;
      } while (b & 0x80);
      return result;
    }
    while (pos < bytes.length) {
      const start = pos;
      const tag = varint();
      const field = Math.floor(tag / 8), wire = tag % 8;
      let value;
      if (wire === 0) value = varint();
      else if (wire === 1) { value = bytes.subarray(pos, pos + 8); pos += 8; }
      else if (wire === 2) { const len = varint(); value = bytes.subarray(pos, pos + len); pos += len; }
      else if (wire === 5) { value = bytes.subarray(pos, pos + 4); pos += 4; }
      else throw new Error("Unsupported wire type " + wire);
      if (pos > bytes.length) throw new Error("Truncated message");
      fields.push({ field, wire, value, start, end: pos });
    }
    return fields;
  }

  function varintBytes(n) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error("Bad varint " + n);
    const out = [];
    while (n >= 128) { out.push((n % 128) | 0x80); n = Math.floor(n / 128); }
    out.push(n);
    return out;
  }

  function concat(parts) {
    let len = 0;
    for (const p of parts) len += p.length;
    const out = new Uint8Array(len);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  const fVarint = (field, n) => Uint8Array.from([...varintBytes(field * 8), ...varintBytes(n)]);
  function fBytes(field, data) {
    if (typeof data === "string") data = utf8enc.encode(data);
    return concat([Uint8Array.from([...varintBytes(field * 8 + 2), ...varintBytes(data.length)]), data]);
  }

  function encodeFavoriteGif(g) {
    const parts = [];
    if (g.format) parts.push(fVarint(1, g.format));
    if (g.src) parts.push(fBytes(2, g.src));
    if (g.width) parts.push(fVarint(3, g.width));
    if (g.height) parts.push(fVarint(4, g.height));
    if (g.order) parts.push(fVarint(5, g.order));
    return concat(parts);
  }

  function decodeFavoriteGif(bytes) {
    const g = { format: 0, src: "", width: 0, height: 0, order: 0 };
    for (const f of parse(bytes)) {
      if (f.field === 1 && f.wire === 0) g.format = f.value;
      else if (f.field === 2 && f.wire === 2) g.src = utf8dec.decode(f.value);
      else if (f.field === 3 && f.wire === 0) g.width = f.value;
      else if (f.field === 4 && f.wire === 0) g.height = f.value;
      else if (f.field === 5 && f.wire === 0) g.order = f.value;
    }
    return g;
  }

  // Reads the favorites and the data version out of the settings blob.
  function readSettings(bytes) {
    const top = parse(bytes);
    let dataVersion = null;
    const favorites = new Map(); // url -> FavoriteGIF (later entries win, like protobuf maps)
    for (const f of top) {
      if (f.field === 1 && f.wire === 2) {
        for (const v of parse(f.value)) if (v.field === 3 && v.wire === 0) dataVersion = v.value;
      } else if (f.field === 2 && f.wire === 2) {
        for (const e of parse(f.value)) {
          if (e.field !== 1 || e.wire !== 2) continue;
          const kv = parse(e.value);
          const k = kv.find(x => x.field === 1 && x.wire === 2);
          const v = kv.find(x => x.field === 2 && x.wire === 2);
          favorites.set(k ? utf8dec.decode(k.value) : "", v ? decodeFavoriteGif(v.value) : decodeFavoriteGif(new Uint8Array()));
        }
      }
    }
    return { top, dataVersion, favorites };
  }

  // Returns new settings bytes with `gif` ({ url, src, format, width, height }) added as the newest favorite.
  function addFavorite(bytes, gif) {
    const { top, favorites } = readSettings(bytes);
    let maxOrder = 0;
    for (const g of favorites.values()) maxOrder = Math.max(maxOrder, g.order || 0);
    const entry = concat([
      fBytes(1, gif.url),
      fBytes(2, encodeFavoriteGif({ ...gif, order: maxOrder + 1 }))
    ]);

    // Merge every favorite_gifs occurrence (normally just one) into one message, then append the new entry.
    const favParts = top.filter(f => f.field === 2 && f.wire === 2).map(f => f.value);
    favParts.push(fBytes(1, entry));
    const newFav = fBytes(2, concat(favParts));

    const out = [];
    let placed = false;
    for (const f of top) {
      if (f.field === 2 && f.wire === 2) {
        if (!placed) { out.push(newFav); placed = true; }
      } else {
        out.push(bytes.subarray(f.start, f.end));
      }
    }
    if (!placed) out.push(newFav);
    return concat(out);
  }

  // Same bytes minus the versions field (used only as a fallback if Discord rejects the first try).
  function withoutVersions(bytes) {
    return concat(parse(bytes).filter(f => !(f.field === 1 && f.wire === 2)).map(f => bytes.subarray(f.start, f.end)));
  }

  return { base64ToBytes, bytesToBase64, parse, readSettings, addFavorite, withoutVersions, encodeFavoriteGif, fBytes, fVarint, concat };
})();

if (typeof module !== "undefined") module.exports = PB;
