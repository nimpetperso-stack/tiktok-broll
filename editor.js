// Éditeur B-roll — tourne entièrement dans le navigateur (iPad Safari).
// Reçoit les vidéos du userscript via postMessage, ou par import de fichier,
// puis découpe les segments avec ffmpeg.wasm (-c copy, pas de ré-encodage).
import { FFmpeg } from "./vendor/ffmpeg/esm/index.js";

const ALLOWED_ORIGINS = ["https://www.tiktok.com", "https://m.tiktok.com", "https://tiktok.com"];
const params = new URLSearchParams(location.search);
// Mode test (Playwright) : accepte une autre origine locale, seulement si l'éditeur est lui-même servi en local.
const TEST_MODE = params.has("test") && ["localhost", "127.0.0.1"].includes(location.hostname);
const isAllowedOrigin = (o) =>
  ALLOWED_ORIGINS.includes(o) || (TEST_MODE && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o));

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};
const fmt = (t) => {
  if (!isFinite(t)) t = 0;
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
};
const safe = (s) => String(s || "").replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "video";
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};

// ---------- État ----------
const videos = [];        // { id, author, title, blob, url, segments: [{start,end,name}] }
let current = null;
let pendingStart = null;
let previewEnd = null;
let ffmpeg = null;
let exporting = false;
const results = [];

const video = $("video");
const seek = $("seek");

function setStatus(text) { $("status").textContent = text; }

// ---------- Réception des vidéos ----------
function addVideo({ id, author, title, blob }) {
  id = String(id || "import_" + Date.now());
  const existing = videos.find((v) => v.id === id);
  if (existing) { select(existing); return existing; }
  const v = {
    id, author: author || "", title: title || "",
    blob, url: URL.createObjectURL(blob),
    segments: store.get("tkb_seg_" + id) || []
  };
  videos.push(v);
  renderVideos();
  if (!current) select(v);
  setStatus(`${videos.length} vidéo(s) chargée(s)`);
  return v;
}

window.addEventListener("message", (e) => {
  const d = e.data;
  if (!d || typeof d !== "object" || typeof d.type !== "string" || !d.type.startsWith("tkb-")) return;
  if (!isAllowedOrigin(e.origin)) return;
  const reply = (msg) => { try { e.source && e.source.postMessage(msg, e.origin); } catch {} };
  if (d.type === "tkb-ping") reply({ type: "tkb-ready" });
  else if (d.type === "tkb-status") setStatus(String(d.text || ""));
  else if (d.type === "tkb-video") {
    const data = d.buffer instanceof Blob ? d.buffer : new Blob([d.buffer], { type: "video/mp4" });
    if (!data.size) return;
    addVideo({ id: d.id, author: d.author, title: d.title, blob: data.type ? data : new Blob([data], { type: "video/mp4" }) });
    reply({ type: "tkb-ack", id: d.id });
  }
});
// Le userscript envoie « tkb-ping » jusqu'à recevoir « tkb-ready ».

$("file").addEventListener("change", (e) => {
  for (const f of e.target.files) {
    addVideo({ id: safe(f.name.replace(/\.[^.]+$/, "")) + "_" + f.size, title: f.name, blob: f });
  }
  e.target.value = "";
});

// ---------- Liste des vidéos ----------
function renderVideos() {
  $("vcount").textContent = videos.length;
  $("vempty").hidden = videos.length > 0;
  $("vlist").replaceChildren(...videos.map((v) => {
    const li = el("li", { className: v === current ? "active" : "" },
      el("div", { className: "vname", textContent: v.author ? "@" + v.author : v.title || v.id }),
      el("div", { className: "vmeta", textContent: `${(v.blob.size / 1e6).toFixed(1)} Mo · ${v.segments.length} segment(s)` }));
    li.addEventListener("click", () => select(v));
    return li;
  }));
}

function select(v) {
  current = v;
  pendingStart = null;
  previewEnd = null;
  $("stage").hidden = false;
  video.src = v.url;
  video.load();
  renderVideos();
  renderSegments();
  renderPending();
}

// ---------- Lecteur ----------
video.addEventListener("loadedmetadata", () => {
  seek.max = video.duration || 0;
  $("tdur").textContent = fmt(video.duration);
  renderSegments();
});
video.addEventListener("timeupdate", () => {
  if (!seek.matches(":active")) seek.value = video.currentTime;
  $("tcur").textContent = fmt(video.currentTime);
  if (previewEnd != null && video.currentTime >= previewEnd) { video.pause(); previewEnd = null; }
  renderPending();
});
video.addEventListener("play", () => ($("play").textContent = "❚❚"));
video.addEventListener("pause", () => ($("play").textContent = "▶"));
seek.addEventListener("input", () => { video.currentTime = Number(seek.value); });

const nudge = (d) => { video.pause(); video.currentTime = Math.max(0, Math.min(video.duration || 0, video.currentTime + d)); };
$("play").addEventListener("click", () => { previewEnd = null; video.paused ? video.play() : video.pause(); });
$("back").addEventListener("click", () => nudge(-0.1));
$("fwd").addEventListener("click", () => nudge(0.1));
$("back1").addEventListener("click", () => nudge(-1));
$("fwd1").addEventListener("click", () => nudge(1));

// ---------- Segments ----------
function saveSegments() {
  if (!current) return;
  store.set("tkb_seg_" + current.id, current.segments);
  renderSegments();
  renderVideos();
}

function markIn() {
  pendingStart = video.currentTime;
  renderPending();
}
function markOut() {
  if (!current) return;
  let s = pendingStart ?? 0;
  let e = video.currentTime;
  if (e < s) [s, e] = [e, s];
  if (e - s < 0.2) { setStatus("Segment trop court (min 0,2 s)"); return; }
  current.segments.push({ start: +s.toFixed(3), end: +e.toFixed(3), name: "" });
  current.segments.sort((a, b) => a.start - b.start);
  pendingStart = null;
  renderPending();
  saveSegments();
}
$("markIn").addEventListener("click", markIn);
$("markOut").addEventListener("click", markOut);

document.addEventListener("keydown", (e) => {
  if (e.target.matches("input[type=text]")) return;
  if (e.key === "i") markIn();
  else if (e.key === "o") markOut();
  else if (e.key === " ") { e.preventDefault(); $("play").click(); }
  else if (e.key === "ArrowLeft") nudge(e.shiftKey ? -1 : -0.1);
  else if (e.key === "ArrowRight") nudge(e.shiftKey ? 1 : 0.1);
});

function renderPending() {
  const p = $("tpending");
  const armed = pendingStart != null && video.duration;
  $("markIn").classList.toggle("armed", pendingStart != null);
  $("pending").hidden = pendingStart == null;
  if (pendingStart != null) $("pending").textContent = `Début marqué à ${fmt(pendingStart)} — place-toi à la fin puis « Fin ici ».`;
  p.hidden = !armed;
  if (armed) {
    const a = Math.min(pendingStart, video.currentTime), b = Math.max(pendingStart, video.currentTime);
    p.style.left = (a / video.duration) * 100 + "%";
    p.style.width = ((b - a) / video.duration) * 100 + "%";
  }
}

function renderSegments() {
  const segs = current ? current.segments : [];
  const dur = video.duration || 0;
  $("scount").textContent = segs.length;
  $("tsegs").replaceChildren(...(dur ? segs.map((s) => {
    const d = el("div");
    d.style.left = (s.start / dur) * 100 + "%";
    d.style.width = ((s.end - s.start) / dur) * 100 + "%";
    return d;
  }) : []));
  $("slist").replaceChildren(...segs.map((s, i) => {
    const name = el("input", { type: "text", value: s.name, placeholder: `Segment ${i + 1}` });
    name.addEventListener("change", () => { s.name = name.value.trim(); store.set("tkb_seg_" + current.id, current.segments); });
    const play = el("button", { className: "btn small", textContent: "▶" });
    play.setAttribute("aria-label", "Prévisualiser");
    play.addEventListener("click", () => { video.currentTime = s.start; previewEnd = s.end; video.play(); });
    const del = el("button", { className: "btn small", textContent: "✕" });
    del.setAttribute("aria-label", "Supprimer");
    del.addEventListener("click", () => { current.segments.splice(i, 1); saveSegments(); });
    return el("li", {}, el("span", { className: "sdot" }), name,
      el("span", { className: "stime", textContent: `${fmt(s.start)} → ${fmt(s.end)}` }), play, del);
  }));
  updateExportButton();
}

function updateExportButton() {
  const all = $("exportAll").checked;
  const n = all ? videos.reduce((a, v) => a + v.segments.length, 0) : current ? current.segments.length : 0;
  $("export").disabled = exporting || n === 0;
  $("export").textContent = exporting ? "Export en cours…" : `Exporter ${n} segment${n > 1 ? "s" : ""}`;
}
$("exportAll").addEventListener("change", updateExportButton);

// ---------- Export (ffmpeg.wasm) ----------
async function getFFmpeg() {
  if (ffmpeg) return ffmpeg;
  setStatus("Chargement du moteur de découpe (≈ 31 Mo, une seule fois)…");
  const f = new FFmpeg();
  const base = new URL("./vendor/ffmpeg/core/", location.href).href;
  await f.load({ coreURL: base + "ffmpeg-core.js", wasmURL: base + "ffmpeg-core.wasm" });
  ffmpeg = f;
  return f;
}

async function exportSegments() {
  if (exporting) return;
  const list = $("exportAll").checked ? videos.filter((v) => v.segments.length) : current ? [current] : [];
  const total = list.reduce((a, v) => a + v.segments.length, 0);
  if (!total) return;
  exporting = true;
  updateExportButton();
  video.pause();
  let done = 0;
  try {
    const ff = await getFFmpeg();
    for (const v of list) {
      const input = "in_" + safe(v.id) + ".mp4";
      await ff.writeFile(input, new Uint8Array(await v.blob.arrayBuffer()));
      for (let i = 0; i < v.segments.length; i++) {
        const s = v.segments[i];
        setStatus(`Découpe ${++done}/${total}…`);
        const label = s.name ? safe(s.name) : `seg${i + 1}`;
        const out = `${safe(v.author || "tiktok")}_${safe(v.id)}_${label}_${s.start.toFixed(1)}-${s.end.toFixed(1)}.mp4`;
        const code = await ff.exec([
          "-ss", s.start.toFixed(3), "-to", s.end.toFixed(3), "-i", input,
          "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy",
          "-avoid_negative_ts", "make_zero", "-movflags", "+faststart", out
        ]);
        if (code !== 0) throw new Error(`ffmpeg a échoué (code ${code}) sur ${out}`);
        const data = await ff.readFile(out);
        await ff.deleteFile(out);
        addResult(new File([data], out, { type: "video/mp4" }));
      }
      await ff.deleteFile(input);
    }
    setStatus(`✓ ${total} fichier(s) prêt(s)`);
  } catch (err) {
    console.error(err);
    setStatus("⚠️ " + (err && err.message ? err.message : err));
  } finally {
    exporting = false;
    updateExportButton();
  }
}
$("export").addEventListener("click", exportSegments);

const canShareFiles = (files) => {
  try { return !!(navigator.canShare && navigator.canShare({ files })); } catch { return false; }
};

function addResult(file) {
  results.push(file);
  const url = URL.createObjectURL(file);
  const dl = el("a", { className: "btn small primary", href: url, download: file.name, textContent: "Télécharger" });
  const li = el("li", {},
    el("span", { className: "rname", textContent: file.name }),
    el("span", { className: "rsize", textContent: (file.size / 1e6).toFixed(1) + " Mo" }), dl);
  if (canShareFiles([file])) {
    const sh = el("button", { className: "btn small", textContent: "Partager" });
    sh.addEventListener("click", () => navigator.share({ files: [file] }).catch(() => {}));
    li.append(sh);
  }
  $("rlist").append(li);
  $("results").hidden = false;
  $("shareAll").hidden = !canShareFiles(results);
}
$("shareAll").addEventListener("click", () => navigator.share({ files: results.slice() }).catch(() => {}));

// Exposé pour les tests automatisés.
window.__tkb = { videos, results, get ready() { return true; } };
