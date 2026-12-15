// Minimal protobuf reader for Discord's "frecency" user settings (settings-proto type 2).
// FrecencyUserSettings.favorite_gifs (field 2) -> FavoriteGIFs.gifs (field 1, map<string, FavoriteGIF>)
// FavoriteGIF: format=1 (0 none, 1 image, 2 video), src=2, width=3, height=4, order=5

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parseProto(bytes) {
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
    const tag = varint();
    const field = Math.floor(tag / 8), wire = tag % 8;
    let value;
    if (wire === 0) value = varint();
    else if (wire === 1) { value = bytes.subarray(pos, pos + 8); pos += 8; }
    else if (wire === 2) { const len = varint(); value = bytes.subarray(pos, pos + len); pos += len; }
    else if (wire === 5) { value = bytes.subarray(pos, pos + 4); pos += 4; }
    else throw new Error("Unsupported wire type " + wire);
    if (pos > bytes.length) throw new Error("Truncated message");
    fields.push({ field, wire, value });
  }
  return fields;
}

const utf8 = new TextDecoder();

function decodeFavoriteGifs(base64Settings) {
  const top = parseProto(base64ToBytes(base64Settings));
  const gifs = [];
  for (const fav of top.filter(f => f.field === 2 && f.wire === 2)) {
    for (const entry of parseProto(fav.value).filter(f => f.field === 1 && f.wire === 2)) {
      const kv = parseProto(entry.value);
      const key = kv.find(f => f.field === 1 && f.wire === 2);
      const val = kv.find(f => f.field === 2 && f.wire === 2);
      const gif = { url: key ? utf8.decode(key.value) : "", src: "", format: 0, width: 0, height: 0, order: 0 };
      if (val) {
        for (const f of parseProto(val.value)) {
          if (f.field === 1 && f.wire === 0) gif.format = f.value;
          else if (f.field === 2 && f.wire === 2) gif.src = utf8.decode(f.value);
          else if (f.field === 3 && f.wire === 0) gif.width = f.value;
          else if (f.field === 4 && f.wire === 0) gif.height = f.value;
          else if (f.field === 5 && f.wire === 0) gif.order = f.value;
        }
      }
      if (gif.url || gif.src) gifs.push(gif);
    }
  }
  return gifs;
}

if (typeof module !== "undefined") module.exports = { parseProto, decodeFavoriteGifs, base64ToBytes };
