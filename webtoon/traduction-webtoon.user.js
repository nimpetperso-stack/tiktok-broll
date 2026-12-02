// ==UserScript==
// @name         Traduction Webtoon FR
// @namespace    https://nimpetperso-stack.github.io/tiktok-broll/webtoon/
// @description  Traduit automatiquement les bulles des webtoons/mangas anglais en français, directement sur l'iPad (sans PC).
// @version      2.0
// @match        *://*/*
// @grant        GM.xmlHttpRequest
// @grant        GM_xmlhttpRequest
// @connect      *
// @run-at       document-idle
// @inject-into  content
// @noframes
// @updateURL    https://nimpetperso-stack.github.io/tiktok-broll/webtoon/traduction-webtoon.user.js
// @downloadURL  https://nimpetperso-stack.github.io/tiktok-broll/webtoon/traduction-webtoon.user.js
// ==/UserScript==

/* global GM, GM_xmlhttpRequest */
(function () {
  "use strict";
  // Le moteur (lecture du texte + traduction) tourne dans une page cachée hébergée sur GitHub Pages.
  // Le script lui envoie chaque grande image de la page et pose le français sur les bulles.
  const MOTEUR = "https://nimpetperso-stack.github.io/tiktok-broll/webtoon/moteur.html";
  const MOTEUR_ORIGINE = new URL(MOTEUR).origin;
  const LARGEUR_MIN = 400;        // px réels de l'image
  const AVANCE = "3000px";        // préchargement avant d'arriver sur l'image

  if (location.origin === MOTEUR_ORIGINE) return;

  // ---------- réseau (extension : contourne CORS) ----------
  const gmXhr = (typeof GM !== "undefined" && GM.xmlHttpRequest) ? GM.xmlHttpRequest.bind(GM)
    : (typeof GM_xmlhttpRequest !== "undefined" ? GM_xmlhttpRequest : null);
  function gmRequete(opts) {
    return new Promise((ok, ko) => {
      if (!gmXhr) return ko(new Error("GM.xmlHttpRequest absent"));
      const p = gmXhr(Object.assign({}, opts, {
        onload: (r) => (r.status >= 200 && r.status < 300 ? ok(r) : ko(new Error("image " + r.status))),
        onerror: () => ko(new Error("image bloquée (Réglages > Safari > Extensions > Userscripts : Autres sites web = Autoriser)")),
        ontimeout: () => ko(new Error("délai dépassé")), timeout: 60000,
      }));
      if (p && typeof p.catch === "function") p.catch(ko);
    });
  }
  async function enBuffer(rep) {
    if (rep instanceof ArrayBuffer) return rep;
    if (ArrayBuffer.isView(rep)) return rep.buffer.slice(rep.byteOffset, rep.byteOffset + rep.byteLength);
    if (rep && typeof rep.arrayBuffer === "function") return rep.arrayBuffer();
    if (Array.isArray(rep)) return new Uint8Array(rep).buffer;
    if (typeof rep === "string") { const u = new Uint8Array(rep.length); for (let i = 0; i < rep.length; i++) u[i] = rep.charCodeAt(i) & 0xff; return u.buffer; }
    return null;
  }

  // Octets de l'image, par le moyen le plus rapide qui marche
  async function octetsImage(img) {
    const src = img.currentSrc || img.src;
    try { // 1) image déjà affichée et lisible (même site, blob:, data:)
      const c = document.createElement("canvas");
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext("2d").drawImage(img, 0, 0);
      const blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.92));
      if (blob) return blob.arrayBuffer();
    } catch (_) { /* image d'un autre site : canvas protégé */ }
    try { // 2) fetch direct si le site l'autorise
      const r = await fetch(src, { credentials: "include" });
      if (r.ok) return await r.arrayBuffer();
    } catch (_) {}
    // 3) par l'extension
    const r = await gmRequete({ method: "GET", url: src, responseType: "arraybuffer", headers: { Referer: location.href } });
    const buf = await enBuffer(r.response);
    if (!buf || !buf.byteLength) throw new Error("image vide");
    return buf;
  }

  // ---------- moteur dans une iframe cachée ----------
  let cadre = null, etatMoteur = "arret", erreurMoteur = "", idSuivant = 1;
  const attentes = new Map();
  function demarrerMoteur() {
    if (cadre) return;
    etatMoteur = "chargement";
    cadre = document.createElement("iframe");
    cadre.src = MOTEUR;
    cadre.setAttribute("aria-hidden", "true");
    cadre.style.cssText = "position:fixed;left:-10px;top:-10px;width:1px;height:1px;opacity:0;border:0;pointer-events:none";
    document.documentElement.appendChild(cadre);
    setTimeout(() => { // le site bloque peut-être les iframes externes
      if (etatMoteur === "chargement" && !moteurRepond) { etatMoteur = "erreur"; erreurMoteur = "le moteur ne se charge pas sur ce site"; majBouton(); }
    }, 30000);
  }
  let moteurRepond = false;
  window.addEventListener("message", (ev) => {
    if (ev.origin !== MOTEUR_ORIGINE || !ev.data || !ev.data.twt) return;
    const m = ev.data;
    if (m.twt === "charge") { moteurRepond = true; }
    else if (m.twt === "pret") { moteurRepond = true; etatMoteur = "pret"; pomper(); }
    else if (m.twt === "erreur") { moteurRepond = true; etatMoteur = "erreur"; erreurMoteur = m.erreur; }
    else if (m.twt === "resultat") {
      const a = attentes.get(m.id); if (!a) return;
      attentes.delete(m.id);
      m.erreur ? a.ko(new Error(m.erreur)) : a.ok(m.res);
    }
    majBouton();
  });
  function demanderMoteur(cle, octets) {
    return new Promise((ok, ko) => {
      const id = idSuivant++;
      attentes.set(id, { ok, ko });
      try { cadre.contentWindow.postMessage({ twt: "traduire", id, cle, octets }, MOTEUR_ORIGINE, [octets]); }
      catch (_) { cadre.contentWindow.postMessage({ twt: "traduire", id, cle, octets }, MOTEUR_ORIGINE); }
      setTimeout(() => { if (attentes.has(id)) { attentes.delete(id); ko(new Error("moteur trop lent")); } }, 180000);
    });
  }

  // ---------- état ----------
  let actif = localStorage.getItem("trad-wt-off") !== "1";
  let enCours = 0, file = [], faites = 0, erreurs = 0, derniereErreur = "";
  const vues = new WeakSet();
  const calques = new Map(); // img -> {div, data}

  // ---------- style ----------
  const st = document.createElement("style");
  st.textContent = `
  .twt-calque{position:absolute;pointer-events:none;z-index:2147483000}
  .twt-bulle{position:absolute;pointer-events:auto;background:var(--fond,#fff);color:var(--texte,#111);
    box-shadow:0 0 4px 3px var(--fond,#fff);
    display:flex;align-items:center;justify-content:center;text-align:center;box-sizing:border-box;
    padding:0;font-family:"Comic Neue","Chalkboard SE","Comic Sans MS","Marker Felt",sans-serif;font-weight:700;
    line-height:1.08;text-transform:uppercase;letter-spacing:0;overflow:visible;
    word-break:normal;overflow-wrap:normal;hyphens:none;-webkit-hyphens:none;white-space:normal}
  .twt-bulle.twt-serre{box-shadow:0 0 2px 1px var(--fond,#fff)}
  .twt-bulle span{display:block;max-width:100%}
  .twt-bulle.twt-cache{opacity:0}
  .twt-masque .twt-calque{display:none}
  #twt-bouton{position:fixed;right:10px;bottom:90px;z-index:2147483647;background:#222c;color:#fff;
    border-radius:18px;padding:8px 12px;font:600 14px -apple-system,sans-serif;-webkit-user-select:none;user-select:none}`;
  document.documentElement.appendChild(st);

  // ---------- bouton flottant ----------
  const bouton = document.createElement("div");
  bouton.id = "twt-bouton";
  bouton.onclick = () => {
    if (erreurs && derniereErreur) { alert("Traduction : " + derniereErreur); erreurs = 0; derniereErreur = ""; majBouton(); return; }
    actif = !actif;
    localStorage.setItem("trad-wt-off", actif ? "0" : "1");
    document.documentElement.classList.toggle("twt-masque", !actif);
    if (actif) scanner();
    majBouton();
  };
  function majBouton() {
    let t;
    if (!actif) t = "FR off";
    else if (etatMoteur === "erreur") t = "FR ⚠ " + erreurMoteur;
    else if (etatMoteur === "chargement") t = "FR ⏳ préparation…";
    else t = enCours + file.length ? `FR … ${enCours + file.length}` : `FR ✓ ${faites}`;
    bouton.textContent = t + (erreurs ? ` ⚠${erreurs}` : "");
  }
  document.documentElement.classList.toggle("twt-masque", !actif);

  // ---------- détection des images de BD ----------
  const io = new IntersectionObserver((entrees) => {
    for (const e of entrees) if (e.isIntersecting) { io.unobserve(e.target); ajouter(e.target); }
  }, { rootMargin: `${AVANCE} 0px ${AVANCE} 0px` });

  function estPlanche(img) {
    if (!img.complete || img.naturalWidth < LARGEUR_MIN || img.naturalHeight < 300) return false;
    const r = img.getBoundingClientRect();
    return r.width >= Math.min(window.innerWidth * 0.5, 350);
  }
  function scanner() {
    if (!actif) return;
    let n = 0;
    for (const img of document.images) {
      if (vues.has(img)) continue;
      if (!img.complete) { img.addEventListener("load", scanner, { once: true }); continue; }
      if (!estPlanche(img)) continue;
      vues.add(img); io.observe(img); n++;
    }
    if (n) {
      demarrerMoteur();
      if (!bouton.isConnected) document.body.appendChild(bouton);
      majBouton();
    }
  }

  function ajouter(img) { file.push(img); majBouton(); pomper(); }
  function pomper() {
    if (etatMoteur !== "pret") return;
    while (enCours < 2 && file.length) { // le moteur traite une image à la fois, la suivante se télécharge pendant ce temps
      const img = file.shift(); enCours++;
      traiter(img).catch((e) => { erreurs++; derniereErreur = String(e.message || e); console.warn("[trad-wt]", e); })
        .finally(() => { enCours--; majBouton(); pomper(); });
    }
  }

  async function traiter(img) {
    const src = img.currentSrc || img.src;
    const cle = /^https?:/.test(src) ? src : null;
    const res = await demanderMoteur(cle, await octetsImage(img));
    faites++;
    if (res.bulles.length) dessiner(img, res);
  }

  // ---------- affichage ----------
  function dessiner(img, data) {
    const div = document.createElement("div");
    div.className = "twt-calque";
    for (const b of data.bulles) {
      if (!b.fr) continue;
      const e = document.createElement("div");
      e.className = "twt-bulle";
      const s = document.createElement("span");
      s.textContent = b.fr.replace(/\s+([?!:;»])/g, "\u00a0$1").replace(/«\s+/g, "«\u00a0"); // pas de « ? » seul sur une ligne
      e.appendChild(s);
      e.title = b.en;
      e.style.setProperty("--fond", b.fond || "#fff");
      e.style.setProperty("--texte", b.texte || "#111");
      e.onclick = (ev) => { ev.stopPropagation(); e.classList.toggle("twt-cache"); };
      e._b = b;
      div.appendChild(e);
    }
    document.body.appendChild(div);
    calques.set(img, { div, data });
    placer(img);
  }

  // plus grande taille de police qui tient dans la zone sûre de l'ovale
  function ajusterTexte(e, b, ech) {
    const s = e.firstChild, W = e.clientWidth * 0.86, H = e.clientHeight * 0.92;
    const hOrig = (b.hl || b.h / Math.max(1, b.n || 1)) * ech; // hauteur d'une ligne d'origine à l'écran
    let bas = 7, haut = Math.max(9, Math.min(26, hOrig * 0.95));
    s.style.maxWidth = W + "px";
    const tient = (t) => { s.style.fontSize = t + "px"; return s.scrollWidth <= W + 0.5 && s.offsetHeight <= H + 0.5; };
    if (tient(haut)) return;
    while (haut - bas > 0.5) { const m = (bas + haut) / 2; if (tient(m)) bas = m; else haut = m; }
    s.style.fontSize = bas + "px";
  }

  function placer(img) {
    const c = calques.get(img); if (!c) return;
    const r = img.getBoundingClientRect();
    if (!img.isConnected || r.width === 0) { c.div.style.display = "none"; return; }
    const ech = r.width / c.data.largeur;
    const cle = [r.left + scrollX, r.top + scrollY, r.width].map(Math.round).join();
    if (c.cle === cle) return;
    c.cle = cle;
    Object.assign(c.div.style, { display: "", left: r.left + scrollX + "px", top: r.top + scrollY + "px",
      width: r.width + "px", height: r.height + "px" });
    // rectangles à l'écran, un peu plus larges que le texte d'origine
    const boites = [...c.div.children].map((e) => {
      const b = e._b, mx = b.l * ech * 0.04 + 4, my = 4;
      return { e, b, x0: b.x * ech - mx, y0: b.y * ech - my, x1: (b.x + b.l) * ech + mx, y1: (b.y + b.h) * ech + my, serre: false };
    });
    // deux pavés qui se chevauchent : chacun s'arrête au milieu de l'espace qui les sépare
    for (let i = 0; i < boites.length; i++) for (let j = i + 1; j < boites.length; j++) {
      const a = boites[i], o = boites[j];
      const cx = Math.min(a.x1, o.x1) - Math.max(a.x0, o.x0), cy = Math.min(a.y1, o.y1) - Math.max(a.y0, o.y0);
      if (cx <= 0 || cy <= 0) continue;
      if (cy < cx) { const [h, l] = a.y0 < o.y0 ? [a, o] : [o, a]; const m = (h.b.y + h.b.h + l.b.y) / 2 * ech; h.y1 = Math.min(h.y1, m); l.y0 = Math.max(l.y0, m); }
      else { const [g, d] = a.x0 < o.x0 ? [a, o] : [o, a]; const m = (g.b.x + g.b.l + d.b.x) / 2 * ech; g.x1 = Math.min(g.x1, m); d.x0 = Math.max(d.x0, m); }
      a.serre = o.serre = true;
    }
    for (const k of boites) {
      const w = Math.max(10, k.x1 - k.x0), h = Math.max(10, k.y1 - k.y0);
      // coins arrondis proportionnels au petit côté : un pavé large ne laisse pas dépasser l'anglais aux coins
      Object.assign(k.e.style, { left: k.x0 + "px", top: k.y0 + "px", width: w + "px", height: h + "px", borderRadius: Math.min(w, h) * 0.32 + "px" });
      k.e.classList.toggle("twt-serre", k.serre);
      ajusterTexte(k.e, k.b, ech);
    }
  }

  // ---------- boucle ----------
  setInterval(() => { scanner(); for (const img of calques.keys()) placer(img); }, 1000);
  window.addEventListener("resize", () => { for (const img of calques.keys()) { calques.get(img).cle = null; placer(img); } });
  new MutationObserver(() => scanner()).observe(document.documentElement, { childList: true, subtree: true });
  scanner();
})();
