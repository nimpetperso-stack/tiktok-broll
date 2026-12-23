// ==UserScript==
// @name         TikTok Recherche (Studio)
// @namespace    https://nimpetperso-stack.github.io/tiktok-broll/recherche
// @description  Cherche des vidéos sur TikTok pour le Studio et les lui renvoie. Ne fait rien quand tu utilises TikTok normalement.
// @version      0.1.0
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
// @run-at       document-start
// @inject-into  content
// @noframes
// @updateURL    https://nimpetperso-stack.github.io/tiktok-broll/recherche.user.js
// @downloadURL  https://nimpetperso-stack.github.io/tiktok-broll/recherche.user.js
// ==/UserScript==

/* global GM, GM_xmlhttpRequest */
// Déroulé : l'adresse porte la demande (#vo=…) -> une page de recherche par demande (la file est gardée dans l'onglet)
// -> on lit les premiers résultats affichés -> on télécharge -> on renvoie à la page qui a demandé.
// Lecture et téléchargement repris de tiktok-broll.user.js (éprouvés sur l'iPad).
(function () {
  "use strict";
  if (window.top !== window) return;

  const RETOURS = ["https://nimpetperso-stack.github.io", "https://voix-off-red.vercel.app"];   // seules pages servies
  const CLE = "vo_recherche", VIE = 20 * 60 * 1000;
  const attendre = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const lire = () => { try { return JSON.parse(sessionStorage.getItem(CLE)); } catch { return null; } };
  const garder = (j) => { try { sessionStorage.setItem(CLE, JSON.stringify(j)); } catch {} };
  const oublier = () => { try { sessionStorage.removeItem(CLE); } catch {} };

  // ---------------------------------------------------------------- la demande
  // { id, retour: adresse de la page qui recevra, q: ["pike lost fish", …], n: vidéos à télécharger par recherche }
  function demande() {
    const m = /[#&]vo=([\w-]+)/.exec(location.hash);
    if (!m) return null;
    try {
      const b = atob(m[1].replace(/-/g, "+").replace(/_/g, "/"));
      const j = JSON.parse(new TextDecoder().decode(Uint8Array.from(b, (c) => c.charCodeAt(0))));
      if (!RETOURS.includes(new URL(j.retour).origin)) return null;
      const q = (Array.isArray(j.q) ? j.q : []).map((x) => String(x).trim().slice(0, 80)).filter(Boolean).slice(0, 40);
      if (!q.length) return null;
      return { id: String(j.id || ""), retour: j.retour, q, n: Math.min(4, Math.max(1, j.n | 0 || 2)), i: 0, t0: Date.now(), res: [] };
    } catch { return null; }
  }
  const neuve = demande();
  if (neuve) { garder(neuve); try { history.replaceState(history.state, "", location.pathname + location.search); } catch {} }
  const job = neuve || lire();
  if (!job || Date.now() - job.t0 > VIE) { if (job) oublier(); return; }        // usage normal de TikTok : rien
  const ORIGINE = new URL(job.retour).origin;

  // temps passé onglet caché : iOS ralentit ou arrête une page qu'on ne regarde pas
  let cacheDepuis = document.hidden ? Date.now() : 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) cacheDepuis = Date.now();
    else if (cacheDepuis) { job.cache = (job.cache || 0) + Date.now() - cacheDepuis; cacheDepuis = 0; garder(job); }
  });

  // ---------------------------------------------------------------- bandeau
  let barre, texte, bouton, arrete = false;
  function dessiner() {
    barre = document.createElement("div");
    barre.id = "vo-barre";
    barre.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;gap:12px;align-items:center;max-width:94vw;" +
      "padding:12px 14px 12px 18px;border-radius:18px;background:#141821;color:#f1f3f8;font:600 16px/1.35 -apple-system,system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.55)";
    texte = document.createElement("span"); texte.id = "vo-texte";
    bouton = document.createElement("button"); bouton.id = "vo-bouton";
    bouton.style.cssText = "border:0;border-radius:12px;padding:10px 14px;font:700 15px -apple-system,system-ui,sans-serif;background:#2b3242;color:#fff;white-space:nowrap";
    mode("Arrêter", () => { arrete = true; oublier(); barre.remove(); });
    barre.append(texte, bouton);
    document.documentElement.appendChild(barre);
  }
  function mode(label, fn, fort) {
    bouton.textContent = label; bouton.onclick = fn; bouton.hidden = !label;
    bouton.style.background = fort ? "#5ab0ff" : "#2b3242"; bouton.style.color = fort ? "#0b0d12" : "#fff";
  }
  const dire = (t) => { if (texte) texte.textContent = t; };

  // ---------------------------------------------------------------- lire les résultats affichés
  const LIEN = /\/@([^/?#]+)\/video\/(\d+)/;
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 40 && r.height > 40 && getComputedStyle(el).visibility !== "hidden"; };
  const existe = (sel) => [...document.querySelectorAll(sel)].some((e) => !e.closest("#vo-barre") && visible(e));
  const verification = () => existe('[id*="captcha" i],[class*="captcha" i],iframe[src*="captcha" i]');
  const connexion = () => existe('[data-e2e="login-modal"],#loginContainer');

  function resultats() {
    const vus = new Map();
    // d'abord les cartes de la recherche ; sinon tous les liens vidéo de la page
    let liens = [...document.querySelectorAll('[data-e2e="search_video-item"] a[href*="/video/"],[data-e2e="search_top-item"] a[href*="/video/"]')];
    if (!liens.length) liens = [...document.querySelectorAll('a[href*="/video/"]')];
    for (const a of liens) {
      const m = LIEN.exec(a.href);
      if (!m) continue;
      const img = a.querySelector("img[alt]");
      const v = vus.get(m[2]) || { id: m[2], auteur: m[1], legende: "" };
      if (!v.legende && img && img.alt) v.legende = img.alt.slice(0, 300);
      vus.set(m[2], v);
    }
    return [...vus.values()];
  }

  async function chercher(q, k) {
    const t0 = Date.now(), r = { q, liens: [], ms: 0, pb: "" };
    let depuis = Date.now(), nb = 0, pause = 0;
    while (!arrete) {
      if (verification()) {
        r.verif = true; dire("TikTok demande une vérification : fais-la, je continue après.");
        const p = Date.now(); while (!arrete && verification()) await attendre(500);
        pause += Date.now() - p; depuis = Date.now();
      }
      dire(`Recherche ${k + 1}/${job.q.length} : « ${q} »`);
      const l = resultats();
      if (l.length > nb) { nb = l.length; depuis = Date.now(); r.liens = l; }
      if (nb >= 12) break;
      if (nb && Date.now() - depuis > 1800) break;                 // la liste ne grandit plus
      if (Date.now() - t0 - pause > 15000) break;
      if (nb) window.scrollBy(0, 300);
      await attendre(300);
    }
    r.liens = r.liens.slice(0, 15);
    r.ms = Date.now() - t0 - pause;
    if (!r.liens.length) {
      r.pb = connexion() ? "TikTok demande de se connecter" : "aucun résultat lu";
      r.page = { titre: document.title.slice(0, 80), adresse: location.pathname, liens: document.querySelectorAll("a").length,
        texte: ((document.querySelector("main") || document.body || {}).innerText || "").replace(/\s+/g, " ").slice(0, 200) };
    }
    return r;
  }

  // ---------------------------------------------------------------- télécharger (repris du script de découpe)
  const gmXhr = (typeof GM !== "undefined" && GM.xmlHttpRequest) ? GM.xmlHttpRequest.bind(GM)
    : (typeof GM_xmlhttpRequest !== "undefined" ? GM_xmlhttpRequest : null);
  function gmRequest(opts) {
    return new Promise((ok, ko) => {
      if (!gmXhr) return ko(new Error("extension sans accès réseau"));
      let hote = "?"; try { hote = new URL(opts.url).hostname; } catch {}
      const p = gmXhr({ ...opts,
        onload: (r) => (r.status >= 200 && r.status < 300 ? ok(r) : ko(new Error(`HTTP ${r.status} (${hote})`))),
        onerror: () => ko(new Error(`requête vers ${hote} bloquée (réglage « Autres sites web » d'Userscripts ?)`)),
        ontimeout: () => ko(new Error(`délai dépassé (${hote})`)) });
      if (p && typeof p.catch === "function") p.catch(ko);
    });
  }
  async function octets(x) {
    if (x instanceof ArrayBuffer) return x;
    if (ArrayBuffer.isView(x)) return x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength);
    if (x && typeof x.arrayBuffer === "function") return x.arrayBuffer();
    if (Array.isArray(x)) return new Uint8Array(x).buffer;
    if (typeof x === "string") { const u = new Uint8Array(x.length); for (let i = 0; i < x.length; i++) u[i] = x.charCodeAt(i) & 255; return u.buffer; }
    return null;
  }
  const BLOC = 2 * 1024 * 1024, MINI = 50000;
  async function parBlocs(url) {
    const parts = []; let pos = 0, total = Infinity;
    while (pos < total && !arrete) {
      const r = await gmRequest({ method: "GET", url, responseType: "arraybuffer", timeout: 120000, headers: { Range: `bytes=${pos}-${Math.min(pos + BLOC, total) - 1}` } });
      const b = await octets(r.response);
      if (!b || !b.byteLength) break;
      if (r.status === 200) return b;                              // fichier complet d'un coup
      const m = /content-range:\s*bytes\s+\d+-\d+\/(\d+)/i.exec(r.responseHeaders || "");
      if (m) total = Number(m[1]);
      parts.push(new Uint8Array(b)); pos += b.byteLength;
      if (!m && b.byteLength < BLOC) break;
    }
    if (isFinite(total) && pos < total) throw new Error("téléchargement incomplet");
    const out = new Uint8Array(pos); let p = 0;
    for (const x of parts) { out.set(x, p); p += x.byteLength; }
    return out.buffer;
  }
  async function telecharger(urls) {
    let err;
    for (const url of urls) {
      try { const r = await fetch(url, { credentials: "include" }); if (r.ok) { const b = await r.arrayBuffer(); if (b.byteLength > MINI) return { b, voie: "directe" }; } } catch { /* refusé : par l'extension */ }
      try { const b = await parBlocs(url); if (b.byteLength > MINI) return { b, voie: "extension" }; err = new Error("fichier vide"); } catch (e) { err = e; }
    }
    throw err || new Error("aucun lien vidéo");
  }
  function trouver(data, id) {
    const vus = new Set(), pile = [data];
    while (pile.length) {
      const o = pile.pop();
      if (!o || typeof o !== "object" || vus.has(o)) continue;
      vus.add(o);
      if (o.video && typeof o.video === "object" && String(o.id) === id && (o.video.playAddr || o.video.bitrateInfo)) return o;
      for (const k in o) if (o[k] && typeof o[k] === "object") pile.push(o[k]);
    }
    return null;
  }
  function adresses(v) {
    const out = [], push = (u) => { if (typeof u === "string" && /^https?:\/\//.test(u)) out.push(u); };
    const h264 = (x) => (/h264|avc/i.test(x.CodecType || "") ? 1 : 0);
    [...(Array.isArray(v.bitrateInfo) ? v.bitrateInfo : [])].sort((a, b) => h264(b) - h264(a) || (b.Bitrate || 0) - (a.Bitrate || 0))
      .forEach((b) => ((b.PlayAddr && b.PlayAddr.UrlList) || []).forEach(push));
    [].concat(v.playAddr || []).forEach(push);
    push(v.downloadAddr);                                          // avec filigrane : dernier recours
    return [...new Set(out)];
  }
  async function fiche(l) {
    const r = await fetch(`https://www.tiktok.com/@${l.auteur}/video/${l.id}`, { credentials: "include" });
    const html = await r.text();
    const m = /<script[^>]+id="(?:__UNIVERSAL_DATA_FOR_REHYDRATION__|SIGI_STATE)"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    let o = null; try { o = m && trouver(JSON.parse(m[1]), l.id); } catch {}
    if (!o) throw new Error(m ? "vidéo absente de sa page" : `page sans données (HTTP ${r.status})`);
    const st = o.stats || o.statsV2 || {};
    return { urls: adresses(o.video), duree: Number(o.video.duration) || 0, w: o.video.width || 0, h: o.video.height || 0,
      legende: String(o.desc || l.legende || "").slice(0, 300), vues: Number(st.playCount) || 0 };
  }

  // ---------------------------------------------------------------- renvoyer
  // 1) la page qui a ouvert TikTok ; 2) sinon (lien coupé par Safari) une nouvelle page, ouverte par un toucher
  function repond(win, ms) {
    return new Promise((ok) => {
      const fin = (x) => { clearInterval(h); clearTimeout(t); window.removeEventListener("message", ecoute); ok(x); };
      const ecoute = (e) => { if (e.origin === ORIGINE && e.data && e.data.type === "vo-pret-recherche" && e.data.id === job.id) fin(true); };
      const appel = () => { try { win.postMessage({ type: "vo-bonjour", id: job.id }, ORIGINE); } catch {} };
      window.addEventListener("message", ecoute);
      const h = setInterval(appel, 400), t = setTimeout(() => fin(false), ms);
      appel();
    });
  }

  async function finir() {
    const fichiers = [];
    let win = null; try { win = window.opener; } catch {}
    dire("Je cherche ta page du Studio…");
    const direct = !!win && await repond(win, 4000);
    const envoyer = (w, m, t) => w.postMessage({ ...m, id: job.id }, ORIGINE, t || []);
    let fait = 0; const total = job.res.reduce((s, r) => s + Math.min(job.n, r.liens.length), 0), pris = new Set();
    for (const r of job.res) {
      r.videos = [];
      for (const l of r.liens) {
        if (arrete) return;
        if (r.videos.filter((v) => !v.pb).length >= job.n || r.videos.length >= job.n + 2) break;      // 2 ratés au plus, puis on passe
        if (pris.has(l.id)) continue;
        pris.add(l.id); fait++;
        dire(`Vidéo ${Math.min(fait, total)}/${total}…`);
        const t0 = Date.now(), v = { id: l.id, auteur: l.auteur, legende: l.legende };
        try {
          const f = await fiche(l);
          Object.assign(v, { legende: f.legende, duree: f.duree, w: f.w, h: f.h, vues: f.vues });
          const { b, voie } = await telecharger(f.urls);
          Object.assign(v, { voie, poids: b.byteLength, ms: Date.now() - t0 });
          if (direct) envoyer(win, { type: "vo-video", q: r.q, video: v, buffer: b }, [b]);
          else fichiers.push([r.q, v, b]);
        } catch (e) { v.pb = String((e && e.message) || e); v.ms = Date.now() - t0; }
        r.videos.push(v);
        await attendre(400);
      }
    }
    const bilan = { chemin: direct ? "direct" : win ? "nouvel onglet (pas de réponse)" : "nouvel onglet (lien coupé)",
      total: Date.now() - job.t0, cache: (job.cache || 0) + (cacheDepuis ? Date.now() - cacheDepuis : 0), extension: !!gmXhr, res: job.res };
    if (direct) { envoyer(win, { type: "vo-fin", bilan }); oublier(); dire("✓ Envoyé. Reviens sur l'onglet du Studio."); mode("OK", () => barre.remove(), true); return; }
    dire("✓ Vidéos prêtes. Touche pour les envoyer.");
    mode("Envoyer au Studio", async () => {
      const w = window.open(job.retour, "_blank");                 // directement dans le toucher, sinon Safari bloque
      if (!w) { dire("Safari a bloqué la fenêtre : autorise les pop-ups pour tiktok.com, puis retouche."); return; }
      bouton.disabled = true; dire("Envoi…");
      if (!await repond(w, 30000)) { bouton.disabled = false; dire("La page du Studio ne répond pas. Retouche pour réessayer."); return; }
      for (const [q, video, b] of fichiers) envoyer(w, { type: "vo-video", q, video, buffer: b });
      envoyer(w, { type: "vo-fin", bilan });
      bouton.disabled = false; oublier(); dire("✓ Envoyé."); mode("OK", () => barre.remove(), true);
    }, true);
  }

  // ---------------------------------------------------------------- la file
  const adresse = (q) => "https://www.tiktok.com/search/video?q=" + encodeURIComponent(q);
  async function suite() {
    dessiner();
    const q = job.q[job.i];
    if (q !== undefined) {
      // pas (ou plus) sur la bonne recherche : on y va. 3 essais, puis on lit ce qui est affiché
      const ici = /^\/search/.test(location.pathname) && new URLSearchParams(location.search).get("q") === q;
      if (!ici && (job.essais = (job.essais || 0) + 1) <= 3) { garder(job); dire(`Recherche ${job.i + 1}/${job.q.length} : « ${q} »`); location.assign(adresse(q)); return; }
      const r = await chercher(q, job.i);
      if (arrete) return;
      job.res.push(r); job.i++; job.essais = 0; garder(job);
      if (job.i < job.q.length) { await attendre(900 + Math.random() * 900); if (!arrete) location.assign(adresse(job.q[job.i])); return; }
    }
    await finir();
  }
  const lancer = () => suite().catch((e) => { console.warn("[Recherche]", e); dire("⚠️ " + ((e && e.message) || e)); });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", lancer, { once: true }); else lancer();
})();
