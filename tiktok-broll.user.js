// ==UserScript==
// @name         TikTok B-roll
// @namespace    https://nimpetperso-stack.github.io/tiktok-broll/
// @description  Sélectionne des vidéos TikTok et découpe-les directement sur l'iPad (sans serveur).
// @version      2.0.2
// @match        https://www.tiktok.com/*
// @match        https://m.tiktok.com/*
// @grant        GM.xmlHttpRequest
// @grant        GM_xmlhttpRequest
// @connect      tiktok.com
// @connect      tiktokcdn.com
// @connect      tiktokcdn-us.com
// @connect      tiktokcdn-eu.com
// @connect      tiktokv.com
// @connect      tiktokv.us
// @connect      tiktokv.eu
// @connect      byteoversea.com
// @connect      ibytedtos.com
// @connect      *
// @run-at       document-idle
// @inject-into  content
// @updateURL    https://nimpetperso-stack.github.io/tiktok-broll/tiktok-broll.user.js
// @downloadURL  https://nimpetperso-stack.github.io/tiktok-broll/tiktok-broll.user.js
// ==/UserScript==

/* global GM, GM_xmlhttpRequest, module */
(function () {
  "use strict";

  const EDITOR_URL = "https://nimpetperso-stack.github.io/tiktok-broll/editor.html";
  const EDITOR_ORIGIN = new URL(EDITOR_URL).origin;

  // ================= Extraction (fonctions pures, testées) =================

  // Renvoie l'objet `video` de TikTok pour l'ID donné, à partir du HTML d'une page.
  function parseVideoFromHtml(html, id) {
    const scripts = [
      /<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/,
      /<script[^>]+id="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/
    ];
    for (const re of scripts) {
      const m = html.match(re);
      if (!m) continue;
      let data;
      try { data = JSON.parse(m[1]); } catch { continue; }
      const found = findVideo(data, id);
      if (found) return found;
    }
    return null;
  }

  // Cherche l'item dans les structures connues, puis en profondeur.
  function findVideo(data, id) {
    const scope = data && data.__DEFAULT_SCOPE__;
    const item = scope && scope["webapp.video-detail"] && scope["webapp.video-detail"].itemInfo &&
      scope["webapp.video-detail"].itemInfo.itemStruct;
    if (item && item.video && (!id || String(item.id) === String(id))) return withAuthor(item);
    const mod = data && data.ItemModule;
    if (mod && id && mod[id] && mod[id].video) return withAuthor(mod[id]);
    // Recherche générique (feed, listes…)
    const seen = new Set();
    const stack = [data];
    while (stack.length) {
      const o = stack.pop();
      if (!o || typeof o !== "object" || seen.has(o)) continue;
      seen.add(o);
      if (o.video && typeof o.video === "object" && String(o.id) === String(id) && (o.video.playAddr || o.video.bitrateInfo)) {
        return withAuthor(o);
      }
      for (const k in o) if (o[k] && typeof o[k] === "object") stack.push(o[k]);
    }
    return null;
  }

  function withAuthor(item) {
    const a = item.author;
    return { id: String(item.id || ""), author: typeof a === "string" ? a : (a && (a.uniqueId || a.nickname)) || "", video: item.video };
  }

  // Liste ordonnée d'URL MP4 candidates (sans filigrane d'abord, meilleure qualité d'abord).
  function pickCandidates(video) {
    if (!video) return [];
    const out = [];
    const push = (u) => { if (typeof u === "string" && /^https?:\/\//.test(u)) out.push(u); };
    const br = Array.isArray(video.bitrateInfo) ? video.bitrateInfo.slice() : [];
    // H.264 d'abord (meilleure compatibilité Safari / -c copy), puis par débit décroissant.
    br.sort((a, b) => {
      const ha = /h264|avc/i.test(a.CodecType || "") ? 1 : 0;
      const hb = /h264|avc/i.test(b.CodecType || "") ? 1 : 0;
      return hb - ha || (b.Bitrate || 0) - (a.Bitrate || 0);
    });
    for (const b of br) (b.PlayAddr && b.PlayAddr.UrlList || []).forEach(push);
    push(video.playAddr);
    if (Array.isArray(video.playAddr)) video.playAddr.forEach(push);
    push(video.downloadAddr); // avec filigrane : dernier recours
    return [...new Set(out)];
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { parseVideoFromHtml, findVideo, pickCandidates };
    return;
  }

  // ================= Réseau =================
  const gmXhr = (typeof GM !== "undefined" && GM.xmlHttpRequest) ? GM.xmlHttpRequest.bind(GM)
    : (typeof GM_xmlhttpRequest !== "undefined" ? GM_xmlhttpRequest : null);

  const PERMISSION_HINT = "Réglages > Apps > Safari > Extensions > Userscripts : mets « Autres sites web » sur Autoriser.";

  // Promesse autour de GM.xmlHttpRequest. Dans Userscripts (quoid), GM.xmlHttpRequest renvoie une
  // promesse résolue à `onloadend` (même en cas d'erreur) : on se fie donc uniquement aux handlers.
  function gmRequest(opts) {
    return new Promise((resolve, reject) => {
      if (!gmXhr) return reject(new Error("GM.xmlHttpRequest indisponible (ajoute @grant GM.xmlHttpRequest)"));
      let host = "?";
      try { host = new URL(opts.url).hostname; } catch {}
      const p = gmXhr({
        ...opts,
        onload: (r) => (r.status >= 200 && r.status < 300 ? resolve(r) : reject(new Error(`HTTP ${r.status} (${host})`))),
        onerror: () => reject(new Error(`requête vers ${host} bloquée. ${PERMISSION_HINT}`)),
        ontimeout: () => reject(new Error(`délai dépassé (${host})`))
      });
      if (p && typeof p.catch === "function") p.catch(reject);
    });
  }

  async function toArrayBuffer(resp) {
    if (resp instanceof ArrayBuffer) return resp;
    if (ArrayBuffer.isView(resp)) return resp.buffer.slice(resp.byteOffset, resp.byteOffset + resp.byteLength);
    if (resp && typeof resp.arrayBuffer === "function") return resp.arrayBuffer();
    if (Array.isArray(resp)) return new Uint8Array(resp).buffer;
    if (typeof resp === "string") { // binaire en chaîne (vieux gestionnaires)
      const u = new Uint8Array(resp.length);
      for (let i = 0; i < resp.length; i++) u[i] = resp.charCodeAt(i) & 0xff;
      return u.buffer;
    }
    return null;
  }

  const MIN_VIDEO_BYTES = 50000;
  // Userscripts fait transiter les réponses binaires entre son background et la page sous forme
  // de tableau de nombres : on télécharge donc par morceaux (Range) pour rester léger sur iPad.
  const CHUNK = 2 * 1024 * 1024;

  async function gmDownloadChunked(url, onProgress) {
    const parts = [];
    let offset = 0;
    let total = Infinity;
    while (offset < total) {
      const end = Math.min(offset + CHUNK, total) - 1;
      const r = await gmRequest({
        method: "GET", url, responseType: "arraybuffer", timeout: 120000,
        headers: { Range: `bytes=${offset}-${end}` }
      });
      const buf = await toArrayBuffer(r.response);
      if (!buf || !buf.byteLength) break;
      if (r.status === 200) return buf; // le serveur ignore Range : fichier complet reçu
      const m = /content-range:\s*bytes\s+\d+-\d+\/(\d+)/i.exec(r.responseHeaders || "");
      if (m) total = Number(m[1]);
      parts.push(new Uint8Array(buf));
      offset += buf.byteLength;
      if (!m && buf.byteLength < CHUNK) break; // dernier morceau sans taille connue
      if (onProgress && isFinite(total)) onProgress(offset / total);
    }
    const out = new Uint8Array(offset);
    let p = 0;
    for (const part of parts) { out.set(part, p); p += part.byteLength; }
    return out.buffer;
  }

  async function downloadVideo(urls, onProgress) {
    let lastErr;
    for (const url of urls) {
      // 1) fetch direct depuis la page (rapide, cookies TikTok inclus) si le CDN l'autorise (CORS)
      try {
        const r = await fetch(url, { credentials: "include" });
        if (r.ok) {
          const buf = await r.arrayBuffer();
          if (buf.byteLength > MIN_VIDEO_BYTES) return buf;
        }
      } catch (e) { /* CORS refusé : on passe par l'extension */ }
      // 2) GM.xmlHttpRequest par morceaux (contourne CORS)
      try {
        const buf = await gmDownloadChunked(url, onProgress);
        if (buf && buf.byteLength > MIN_VIDEO_BYTES) return buf;
        lastErr = new Error("Fichier vide");
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error("Téléchargement impossible");
  }

  // Page HTML d'une vidéo : même origine que tiktok.com, donc fetch suffit ; GM en secours.
  async function getText(url) {
    try {
      const r = await fetch(url, { credentials: "include" });
      if (r.ok) return await r.text();
    } catch {}
    const r = await gmRequest({ method: "GET", url, timeout: 30000 });
    return r.responseText || (typeof r.response === "string" ? r.response : "");
  }

  async function resolveVideo(id, user) {
    // 1) Données déjà présentes dans la page
    const own = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__") || document.getElementById("SIGI_STATE");
    if (own) {
      try {
        const found = findVideo(JSON.parse(own.textContent), id);
        if (found && pickCandidates(found.video).length) return found;
      } catch {}
    }
    // 2) Page de la vidéo
    try {
      const found = parseVideoFromHtml(await getText(buildUrl(id, user)), id);
      if (found && pickCandidates(found.video).length) return found;
    } catch (e) { console.warn("[B-roll] page", id, e); }
    // 3) Élément <video> affiché
    const box = document.querySelector(`.tkb-btn[data-vid="${id}"]`);
    const v = box && box.parentElement && box.parentElement.querySelector("video");
    const src = v && (v.currentSrc || v.src);
    if (src && /^https?:/.test(src)) return { id, author: user || "", video: { playAddr: src } };
    throw new Error("Lien vidéo introuvable");
  }

  // ================= Sélection =================
  const STORE_KEY = "tkbroll_selection";
  let selection = {};
  try { selection = JSON.parse(localStorage.getItem(STORE_KEY) || "{}"); } catch {}
  const save = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(selection)); } catch {} };
  const count = () => Object.keys(selection).length;
  const buildUrl = (id, user) => `https://www.tiktok.com/@${user || "_"}/video/${id}`;

  const style = document.createElement("style");
  style.textContent = `
    .tkb-btn{position:absolute;top:10px;left:10px;z-index:9999;padding:8px 12px;border:0;border-radius:999px;
      font:600 14px -apple-system,system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.72);
      box-shadow:0 2px 8px rgba(0,0,0,.4);cursor:pointer;-webkit-tap-highlight-color:transparent}
    .tkb-btn.tkb-on{background:#fe2c55}
    #tkb-bar{position:fixed;right:16px;bottom:24px;z-index:2147483647;display:none;gap:8px;align-items:center}
    #tkb-bar button{border:0;border-radius:999px;padding:14px 18px;font:700 15px -apple-system,system-ui,sans-serif;
      color:#fff;box-shadow:0 4px 14px rgba(0,0,0,.45);cursor:pointer}
    #tkb-go{background:#fe2c55} #tkb-clear{background:#333;padding:14px}
    #tkb-go[disabled]{opacity:.7}
    #tkb-pill{position:fixed;left:16px;bottom:24px;z-index:2147483647;padding:8px 12px;border-radius:999px;
      font:600 13px -apple-system,system-ui,sans-serif;color:#fff;background:#1a7f37;box-shadow:0 2px 8px rgba(0,0,0,.4);
      transition:opacity .6s;pointer-events:none}
  `;
  document.documentElement.appendChild(style);

  const bar = document.createElement("div");
  bar.id = "tkb-bar";
  const goBtn = document.createElement("button");
  goBtn.id = "tkb-go";
  const clearBtn = document.createElement("button");
  clearBtn.id = "tkb-clear";
  clearBtn.textContent = "✕";
  bar.append(goBtn, clearBtn);
  document.documentElement.appendChild(bar);

  let busy = false;
  function refreshBar(label) {
    bar.style.display = count() || busy || label ? "flex" : "none";
    goBtn.textContent = label || `✂️ Découper (${count()})`;
    goBtn.disabled = busy;
    clearBtn.style.display = busy ? "none" : "";
  }
  function refreshButtons() {
    document.querySelectorAll(".tkb-btn").forEach((b) => {
      const on = !!selection[b.dataset.vid];
      b.classList.toggle("tkb-on", on);
      b.textContent = on ? "✓ Sélectionnée" : "Sélectionner";
    });
  }
  clearBtn.addEventListener("click", () => { selection = {}; save(); refreshButtons(); refreshBar(); });

  // ---------- Détection des vidéos ----------
  const VIDEO_RE = /\/@([^/?#]+)\/video\/(\d+)/;

  function addButton(container, id, user) {
    if (!container) return;
    const existing = container.querySelector(":scope > .tkb-btn");
    if (existing) {
      if (existing.dataset.vid !== id) { // TikTok recycle ses éléments
        existing.dataset.vid = id;
        existing.dataset.user = user || "";
        refreshButtons();
      }
      return;
    }
    if (getComputedStyle(container).position === "static") container.style.position = "relative";
    const b = document.createElement("button");
    b.className = "tkb-btn";
    b.type = "button";
    b.dataset.vid = id;
    b.dataset.user = user || "";
    b.addEventListener("click", (e) => {
      e.preventDefault(); e.stopPropagation();
      const vid = b.dataset.vid;
      if (selection[vid]) delete selection[vid]; else selection[vid] = b.dataset.user || "";
      save(); refreshButtons(); refreshBar();
    }, true);
    container.appendChild(b);
    refreshButtons();
  }

  function scan() {
    // 1) Grilles (recherche, profil, explore)
    document.querySelectorAll('a[href*="/video/"]').forEach((a) => {
      const m = a.href.match(VIDEO_RE);
      if (!m) return;
      const card = a.closest('[data-e2e*="item"], [class*="DivItemContainer"], [class*="ItemContainer"]') || a.parentElement;
      addButton(card, m[2], m[1]);
    });
    // 2) Feed « Pour toi »
    document.querySelectorAll('[id^="xgwrapper-"]').forEach((w) => {
      const id = (w.id.match(/(\d{15,})$/) || [])[1];
      if (!id) return;
      const article = w.closest('article, [data-e2e="recommend-list-item-container"]');
      const userLink = article && article.querySelector('a[href^="/@"]');
      const user = userLink ? (userLink.getAttribute("href").match(/^\/@([^/?#]+)/) || [])[1] : null;
      addButton(w.parentElement || w, id, user);
    });
    // 3) Page d'une vidéo ouverte
    const m = location.href.match(VIDEO_RE);
    if (m) {
      const v = document.querySelector("video");
      const box = v && (v.closest('[class*="DivVideoContainer"], [class*="VideoContainer"]') || v.parentElement);
      if (box && !box.closest('[id^="xgwrapper-"]')) addButton(box, m[2], m[1]);
    }
  }

  let scanTimer = null;
  new MutationObserver(() => {
    if (scanTimer) return;
    scanTimer = setTimeout(() => { scanTimer = null; scan(); }, 400);
  }).observe(document.documentElement, { childList: true, subtree: true });
  scan();
  refreshBar();

  // Pastille « script actif » (preuve visuelle que Userscripts a bien injecté le script)
  const pill = document.createElement("div");
  pill.id = "tkb-pill";
  pill.textContent = "✓ B-roll actif";
  document.documentElement.appendChild(pill);
  setTimeout(() => { pill.style.opacity = "0"; }, 4000);
  setTimeout(() => pill.remove(), 5000);

  // ================= Envoi vers l'éditeur =================
  function waitEditorReady(win, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const onMsg = (e) => {
        if (e.origin === EDITOR_ORIGIN && e.data && e.data.type === "tkb-ready") { cleanup(); resolve(); }
      };
      const timer = setInterval(() => {
        if (win.closed) { cleanup(); reject(new Error("Éditeur fermé")); return; }
        if (Date.now() - t0 > timeoutMs) { cleanup(); reject(new Error("L'éditeur ne répond pas")); return; }
        try { win.postMessage({ type: "tkb-ping" }, EDITOR_ORIGIN); } catch {}
      }, 500);
      const cleanup = () => { clearInterval(timer); window.removeEventListener("message", onMsg); };
      window.addEventListener("message", onMsg);
    });
  }

  const send = (win, msg, transfer) => win.postMessage(msg, EDITOR_ORIGIN, transfer || []);

  goBtn.addEventListener("click", async () => {
    if (busy || !count()) return;
    // window.open doit être appelé directement dans le geste (sinon Safari bloque la fenêtre).
    // Toujours un NOUVEL onglet : sur iPad, réutiliser un onglet nommé le recharge en arrière-plan
    // sans l'afficher. L'éditeur ferme lui-même l'ancien onglet (BroadcastChannel) et garde tout (IndexedDB).
    const win = window.open(EDITOR_URL, "_blank");
    if (!win) { refreshBar("⚠️ Autorise les fenêtres pop-up pour tiktok.com"); return; }
    busy = true;
    const failed = [];
    let lastError = "";
    const entries = Object.entries(selection); // [id, user]
    try {
      refreshBar("Ouverture de l'éditeur…");
      await waitEditorReady(win);
      for (let i = 0; i < entries.length; i++) {
        const [id, user] = entries[i];
        const label = `Vidéo ${i + 1}/${entries.length}`;
        refreshBar(label + "…");
        send(win, { type: "tkb-status", text: "Réception " + label + "…" });
        try {
          const info = await resolveVideo(id, user);
          const buffer = await downloadVideo(pickCandidates(info.video), (f) => {
            const pct = Math.round(f * 100);
            refreshBar(`${label} — ${pct} %`);
            send(win, { type: "tkb-status", text: `Réception ${label} — ${pct} %` });
          });
          send(win, { type: "tkb-video", id, author: info.author || user || "", buffer }, [buffer]);
          delete selection[id];
          save();
        } catch (e) {
          failed.push(id);
          lastError = e && e.message ? e.message : String(e);
          console.warn("[B-roll] échec", id, e);
        }
        refreshButtons();
      }
      send(win, { type: "tkb-status", text: failed.length ? `⚠️ ${failed.length} vidéo(s) en échec : ${lastError}` : "Vidéos reçues ✓" });
    } catch (e) {
      console.warn("[B-roll]", e);
      busy = false;
      refreshBar("⚠️ " + e.message);
      return;
    }
    busy = false;
    if (failed.length) { refreshBar(`⚠️ ${failed.length} échec(s) — réessayer (${count()})`); return; }
    const sent = entries.length;
    refreshBar(`✓ ${sent} vidéo${sent > 1 ? "s" : ""} envoyée${sent > 1 ? "s" : ""} — onglet « Découpe B-roll »`);
    setTimeout(() => { if (!busy) refreshBar(); }, 8000);
  });
})();
