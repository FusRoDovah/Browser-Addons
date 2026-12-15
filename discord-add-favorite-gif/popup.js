const $ = id => document.getElementById(id);

function show(r) {
  if (!r) return;
  $("status").className = r.ok ? "ok" : "err";
  $("status").textContent = (r.ok ? "✓ " : "✗ ") + (r.message || "") + (r.url ? "\n" + r.url : "");
}

chrome.storage.local.get("last", ({ last }) => show(last));

$("add").addEventListener("click", async () => {
  const url = $("url").value.trim();
  if (!url) return;
  $("add").disabled = true;
  $("status").className = "";
  $("status").textContent = "Adding…";
  const r = await chrome.runtime.sendMessage({ type: "add", url });
  show({ ...r, url });
  $("add").disabled = false;
});
$("url").addEventListener("keydown", e => { if (e.key === "Enter") $("add").click(); });

$("ver").textContent = "Version " + chrome.runtime.getManifest().version;
