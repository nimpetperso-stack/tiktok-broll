// Moteur de traduction de webtoons, 100 % dans le navigateur (aucun PC, aucune clé).
// Lecture du texte : PaddleOCR (mêmes modèles que RapidOCR sur le PC) via onnxruntime-web.
// Traduction : Google Traduction (point d'accès public gratuit, texte seulement, jamais l'image).
// Chargé dans une iframe invisible par traduction-webtoon.user.js, qui lui envoie les images.

const params = new URLSearchParams(location.search);
const LOCAL = params.has("local") || new URL(import.meta.url).searchParams.has("local"); // tests hors ligne
const ORT_URL = LOCAL ? "./vendor/ort/ort.wasm.bundle.min.mjs"
  : "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.wasm.bundle.min.mjs";
const ORT_WASM = LOCAL ? new URL("./vendor/ort/", location.href).href
  : "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";
const MODELES = LOCAL ? "./vendor/modeles/"
  : "https://cdn.jsdelivr.net/npm/@gutenye/ocr-models@1.4.2/assets/";
const VERSION_CACHE = "v1";

const TRANCHE = 1400, CHEVAUCHE = 200, LARGEUR_DET = 1024;

let ort, det, rec, alphabet, pret = null;
const mots = new Set();   // mots courants : morceaux autorisés pour découper un mot collé
const connus = new Set(); // tous les mots connus : on ne découpe jamais un vrai mot

// ---------- chargement (une seule fois, fichiers gardés dans le cache du navigateur) ----------
async function telecharger(url) {
  let cache = null;
  try { cache = await caches.open("twt-modeles-" + VERSION_CACHE); } catch (_) {}
  if (cache) { const r = await cache.match(url); if (r) return r.arrayBuffer(); }
  const r = await fetch(url);
  if (!r.ok) throw new Error("téléchargement " + r.status + " " + url);
  if (cache) { try { await cache.put(url, r.clone()); } catch (_) {} }
  return r.arrayBuffer();
}

function charger() {
  if (!pret) pret = (async () => {
    ort = await import(ORT_URL);
    ort.env.wasm.wasmPaths = ORT_WASM;
    ort.env.wasm.numThreads = 1; // pas d'isolation cross-origin sur GitHub Pages
    const opts = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
    const [d, r, k, m] = await Promise.all([
      telecharger(MODELES + "ch_PP-OCRv4_det_infer.onnx"),
      telecharger(MODELES + "ch_PP-OCRv4_rec_infer.onnx"),
      telecharger(MODELES + "ppocr_keys_v1.txt"),
      telecharger(new URL("./mots-anglais.txt", import.meta.url).href).catch(() => new ArrayBuffer(0)),
    ]);
    for (const l of new TextDecoder().decode(m).split("\n")) {
      const w = l.trim(); if (!w) continue;
      if (w[0] === "+") connus.add(w.slice(1)); else { mots.add(w); connus.add(w); }
    }
    det = await ort.InferenceSession.create(new Uint8Array(d), opts);
    rec = await ort.InferenceSession.create(new Uint8Array(r), opts);
    const cles = new TextDecoder().decode(k).split("\n").map((s) => s.replace("\r", ""));
    if (cles[cles.length - 1] === "") cles.pop();
    alphabet = ["", ...cles, " "]; // 0 = blanc CTC, espace en dernier
  })().catch((e) => { pret = null; throw e; });
  return pret;
}

// ---------- outils image ----------
function toile(w, h) {
  const c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
  return [c, c.getContext("2d", { willReadFrequently: true })];
}

// image RGBA -> tenseur BGR normalisé [1,3,h,w]
function tenseur(data, w, h, moy, ect) {
  const n = w * h, f = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    const r = data[4 * i] / 255, g = data[4 * i + 1] / 255, b = data[4 * i + 2] / 255;
    f[i] = (b - moy[0]) / ect[0];
    f[n + i] = (g - moy[1]) / ect[1];
    f[2 * n + i] = (r - moy[2]) / ect[2];
  }
  return new ort.Tensor("float32", f, [1, 3, h, w]);
}

// ---------- détection des lignes de texte (DBNet) ----------
async function detecter(source, sx, sy, sw, sh) {
  const ech = Math.min(1, LARGEUR_DET / sw);
  const w = Math.max(32, Math.round(sw * ech / 32) * 32), h = Math.max(32, Math.round(sh * ech / 32) * 32);
  const [, ctx] = toile(w, h);
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const sortie = await det.run({ [det.inputNames[0]]: tenseur(px, w, h, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]) });
  const carte = sortie[det.outputNames[0]].data; // probabilités h*w
  const kx = sw / w, ky = sh / h;
  // composantes connexes sur la carte seuillée
  const vu = new Uint8Array(w * h), boites = [], pile = [];
  for (let i = 0; i < w * h; i++) {
    if (vu[i] || carte[i] < 0.3) continue;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, somme = 0, nb = 0;
    pile.push(i); vu[i] = 1;
    while (pile.length) {
      const p = pile.pop(), x = p % w, y = (p / w) | 0;
      somme += carte[p]; nb++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const q of [p - 1, p + 1, p - w, p + w]) {
        if (q < 0 || q >= w * h || vu[q] || carte[q] < 0.3) continue;
        if ((q === p - 1 && x === 0) || (q === p + 1 && x === w - 1)) continue;
        vu[q] = 1; pile.push(q);
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (Math.min(bw, bh) < 3 || somme / nb < 0.5) continue;
    // « unclip » de DBNet : élargit la boîte rétrécie par le modèle
    const d = (bw * bh * 1.6) / (2 * (bw + bh));
    boites.push({
      x0: sx + Math.max(0, x0 - d) * kx, y0: sy + Math.max(0, y0 - d) * ky,
      x1: sx + Math.min(w, x1 + 1 + d) * kx, y1: sy + Math.min(h, y1 + 1 + d) * ky,
    });
  }
  return boites;
}

// ---------- reconnaissance d'une ligne (CRNN + CTC) ----------
async function lire(source, b) {
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  const H = 48, W = Math.min(1600, Math.max(16, Math.round(H * bw / bh)));
  const Wp = Math.max(W, 320); // largeur minimale, complétée par du noir comme PaddleOCR
  const [, ctx] = toile(Wp, H);
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, Wp, H);
  ctx.drawImage(source, b.x0, b.y0, bw, bh, 0, 0, W, H);
  const px = ctx.getImageData(0, 0, Wp, H).data;
  const t = tenseur(px, Wp, H, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
  // le remplissage doit valoir 0 après normalisation (comme PaddleOCR)
  const n = Wp * H;
  for (let y = 0; y < H; y++) for (let x = W; x < Wp; x++) { const i = y * Wp + x; t.data[i] = t.data[n + i] = t.data[2 * n + i] = 0; }
  const s = (await rec.run({ [rec.inputNames[0]]: t }))[rec.outputNames[0]];
  const [, T, C] = s.dims, p = s.data;
  let texte = "", prec = -1, conf = 0, nb = 0;
  for (let i = 0; i < T; i++) {
    let m = 0, v = -1;
    for (let c = 0; c < C; c++) if (p[i * C + c] > v) { v = p[i * C + c]; m = c; }
    if (m !== 0 && m !== prec) { texte += alphabet[m] || ""; conf += v; nb++; }
    prec = m;
  }
  return { texte: texte.trim(), score: nb ? conf / nb : 0 };
}

// ---------- OCR de toute l'image, par tranches pour les longues bandes ----------
async function ocrImage(source, W, H) {
  const lignes = [];
  for (let y = 0; ; y = Math.min(H, y + TRANCHE) - CHEVAUCHE) {
    const bas = Math.min(H, y + TRANCHE);
    for (const b of await detecter(source, 0, y, W, bas - y)) {
      const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
      if (bh > bw * 1.5 && bw < 60) continue; // texte vertical / décor : ignoré
      if (lignes.some((l) => Math.abs(l[1] - b.y0) < 8 && Math.abs(l[0] - b.x0) < 8)) continue; // doublon du chevauchement
      const { texte, score } = await lire(source, b);
      if (score < 0.6 || !/[A-Za-z]{2}/.test(texte)) continue;
      lignes.push([b.x0, b.y0, b.x1, b.y1, texte]);
    }
    if (bas >= H) break;
  }
  return lignes;
}

// lignes proches -> bulles (même logique que serveur.py sur le PC)
function regrouper(lignes) {
  lignes.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const bulles = [];
  for (const l of lignes) {
    const hl = l[3] - l[1], cl = (l[0] + l[2]) / 2;
    let cible = null;
    for (const b of bulles) {
      const ecart = l[1] - b.y1, cb = (b.x0 + b.x1) / 2;
      const chevX = Math.min(l[2], b.x1) - Math.max(l[0], b.x0) > 0;
      if (-hl * 0.5 < ecart && ecart < hl * 1.2 && (chevX || Math.abs(cl - cb) < hl * 2)) cible = b;
    }
    if (cible) {
      cible.x0 = Math.min(cible.x0, l[0]); cible.x1 = Math.max(cible.x1, l[2]);
      cible.y1 = Math.max(cible.y1, l[3]); cible.textes.push(l[4]); cible.hl.push(hl);
    } else bulles.push({ x0: l[0], y0: l[1], x1: l[2], y1: l[3], textes: [l[4]], hl: [hl] });
  }
  return bulles;
}

// Découpe un mot collé par l'OCR (« whenbothofyou » -> « when both of you »),
// seulement s'il se décompose entièrement en mots connus. Sinon, on n'y touche pas.
function decouper(run) {
  const n = run.length, meilleur = new Array(n + 1).fill(null);
  meilleur[0] = [];
  for (let i = 0; i < n; i++) {
    if (!meilleur[i]) continue;
    for (let j = i + 1; j <= Math.min(n, i + 20); j++) {
      const w = run.slice(i, j);
      if (!mots.has(w)) continue;
      const c = meilleur[i].concat(w);
      if (!meilleur[j] || c.length < meilleur[j].length) meilleur[j] = c;
    }
  }
  return meilleur[n] ? meilleur[n].join(" ") : run;
}
function separerMots(t) {
  if (!mots.size) return t;
  // après une apostrophe : « haven'tseenyou » -> « haven't seen you »
  t = t.replace(/'(t|s|re|ll|ve|d|m)([a-z]{4,})/g, (x, suf, reste) => {
    if (connus.has(reste)) return "'" + suf + " " + reste;
    const d = decouper(reste); return d !== reste ? "'" + suf + " " + d : x;
  });
  return t.replace(/[a-z]{4,}/g, (run) => connus.has(run) || connus.has(run.replace(/(s|es|ed|ing|ly)$/, "")) ? run : decouper(run));
}

function normaliser(t) {
  t = t.replace(/-\s+(?=[a-z])/gi, "").replace(/\s+/g, " ").trim();
  const maj = (t.match(/[A-Z]/g) || []).length, min = (t.match(/[a-z]/g) || []).length;
  if (maj > min) t = t.toLowerCase();
  t = separerMots(t).replace(/([.!?,])(?=[a-z])/gi, "$1 "); // « yeah.the » -> « yeah. the »
  if (maj > min) t = t.replace(/(^|[.!?…]\s+)([a-z])/g, (_, a, b) => a + b.toUpperCase()).replace(/\bi\b/g, "I");
  return t;
}

// couleur du fond de la bulle et du texte, prises autour de la zone
function couleurs(ctx, b) {
  const x0 = Math.max(0, b.x0 - 6) | 0, y0 = Math.max(0, b.y0 - 6) | 0;
  const w = Math.max(1, (Math.min(ctx.canvas.width, b.x1 + 6) - x0) | 0), h = Math.max(1, (Math.min(ctx.canvas.height, b.y1 + 6) - y0) | 0);
  const d = ctx.getImageData(x0, y0, w, h).data, bord = [], tout = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = 4 * (y * w + x), px = [d[i], d[i + 1], d[i + 2]];
    if (x < 3 || y < 3 || x >= w - 3 || y >= h - 3) bord.push(px); else if ((x + y) % 3 === 0) tout.push(px);
  }
  const lum = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
  const mediane = (l) => { l.sort((a, b) => lum(a) - lum(b)); return l[l.length >> 1] || [255, 255, 255]; };
  const fond = mediane(bord);
  const lf = lum(fond);
  tout.sort((a, b) => Math.abs(lum(b) - lf) - Math.abs(lum(a) - lf));
  const texte = tout.length ? mediane(tout.slice(0, Math.max(1, tout.length >> 4))) : (lf > 128 ? [17, 17, 17] : [255, 255, 255]);
  const hex = (p) => "#" + p.map((v) => v.toString(16).padStart(2, "0")).join("");
  return { fond: hex(fond), texte: Math.abs(lum(texte) - lf) < 60 ? (lf > 128 ? "#111111" : "#ffffff") : hex(texte) };
}

// ---------- traduction Google ----------
async function traduire(textes) {
  const sortie = new Array(textes.length).fill("");
  let lot = [];
  const vider = async () => {
    if (!lot.length) return;
    const q = lot.map((i) => textes[i].replace(/\n/g, " ")).join("\n");
    const r = await fetch("https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=fr&dt=t&q=" + encodeURIComponent(q));
    if (!r.ok) throw new Error("traduction " + r.status);
    const j = await r.json();
    const fr = (j[0] || []).map((s) => s[0] || "").join("").split("\n");
    lot.forEach((i, k) => { sortie[i] = (fr[k] || "").trim(); });
    lot = [];
  };
  for (let i = 0; i < textes.length; i++) {
    if (lot.length && lot.reduce((n, j) => n + textes[j].length, 0) + textes[i].length > 1500) await vider();
    lot.push(i);
  }
  await vider();
  return sortie;
}

// ---------- cache des résultats (IndexedDB) ----------
const base = new Promise((ok) => {
  try {
    const r = indexedDB.open("twt", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("res");
    r.onsuccess = () => ok(r.result); r.onerror = () => ok(null);
  } catch (_) { ok(null); }
});
async function lireCache(cle) {
  const db = await base; if (!db) return null;
  return new Promise((ok) => { const r = db.transaction("res").objectStore("res").get(cle); r.onsuccess = () => ok(r.result || null); r.onerror = () => ok(null); });
}
async function ecrireCache(cle, v) {
  const db = await base; if (!db) return;
  try { db.transaction("res", "readwrite").objectStore("res").put(v, cle); } catch (_) {}
}

// ---------- traitement d'une image ----------
let fileAttente = Promise.resolve(); // une image à la fois : l'iPad reste fluide
export function traiterImage(cle, octets) {
  const tache = fileAttente.then(async () => {
    if (cle) { const c = await lireCache(cle); if (c) return c; }
    await charger();
    const t0 = performance.now();
    const bmp = await createImageBitmap(new Blob([octets]));
    const W = bmp.width, H = bmp.height;
    const [c, ctx] = toile(W, H);
    ctx.drawImage(bmp, 0, 0);
    bmp.close?.();
    const bulles = regrouper(await ocrImage(c, W, H));
    const en = bulles.map((b) => normaliser(b.textes.join(" ")));
    const fr = await traduire(en);
    const res = {
      largeur: W, hauteur: H, ms: Math.round(performance.now() - t0),
      bulles: bulles.map((b, i) => Object.assign({ x: b.x0, y: b.y0, l: b.x1 - b.x0, h: b.y1 - b.y0,
        hl: b.hl.reduce((s, v) => s + v, 0) / b.hl.length, n: b.textes.length, en: en[i], fr: fr[i] }, couleurs(ctx, b))),
    };
    if (cle) ecrireCache(cle, res);
    return res;
  });
  fileAttente = tache.catch(() => {});
  return tache;
}
export { charger };

// ---------- messages venant du userscript ----------
window.addEventListener("message", async (ev) => {
  const m = ev.data;
  if (!m || m.twt !== "traduire") return;
  try {
    const res = await traiterImage(m.cle, m.octets);
    ev.source.postMessage({ twt: "resultat", id: m.id, res }, "*");
  } catch (e) {
    ev.source.postMessage({ twt: "resultat", id: m.id, erreur: String(e && e.message || e) }, "*");
  }
});
charger().then(() => parent.postMessage({ twt: "pret" }, "*"), (e) => parent.postMessage({ twt: "erreur", erreur: String(e.message || e) }, "*"));
parent.postMessage({ twt: "charge" }, "*");
