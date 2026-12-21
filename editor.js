// Découpe B-roll — version iPad, sans serveur.
// Interface et gestes repris de l'ancien BrollCutter (PC) ; le serveur est remplacé par :
//  - IndexedDB (vidéos reçues, clips, statuts), - vignettes générées dans le navigateur,
//  - une file de découpe ffmpeg.wasm (coupe précise, ré-encodage H.264, sans son par défaut).
import { FFmpeg } from "./vendor/ffmpeg/esm/index.js";
import { parseTags, prefixe, vocab, retenir, GROUPES, VOCAB_DEFAUT } from "./tags.js";

// ---------------------------------------------------------------- réglages
const ALLOWED_ORIGINS = ["https://www.tiktok.com", "https://m.tiktok.com", "https://tiktok.com"];
const params = new URLSearchParams(location.search);
const TEST_MODE = params.has("test") && ["localhost", "127.0.0.1"].includes(location.hostname);
const isAllowedOrigin = (o) =>
  ALLOWED_ORIGINS.includes(o) || (TEST_MODE && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o));

const $ = (s) => document.querySelector(s);
const v = $("#v"), piste = $("#piste"), tete = $("#tete");
const LS = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const LSset = (k, x) => { try { localStorage.setItem(k, x); } catch {} };
const DUREES = [2, 3, 4, 6];
let duree = parseFloat(LS("duree") || "2"); if (!DUREES.includes(duree)) duree = 2;
let son = LS("son") === "1";
const D = () => (isFinite(v.duration) ? v.duration : 0);
const r2 = (x) => Math.round(x * 100) / 100;
const fr = (x, n = 1) => x.toFixed(n).replace(".", ",");
const safe = (s) => String(s || "").replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "video";
const pl = (n, mot) => `${n} ${mot}${n > 1 ? "s" : ""}`;

// ---------------------------------------------------------------- stockage (IndexedDB)
// videos : {id, nom, author, blob, ajout, statut: ""|"fait"|"rejete", segments:[[a,b]], son, coupe: ""|"attente"|"encours"|"ok"|"erreur", bande, tags:[...]}
// clips  : {key, videoId, n, nom, blob, enregistre}
// Les fichiers (blob) vivent dans une base à part, écrits UNE seule fois : quand on réécrit une fiche qui contient
// un blob relu d'IndexedDB, Safari peut perdre le fichier (lecteur à 0 s, découpe impossible).
const db = (() => {
  const base = (nom, creer) => { let p = null; return () => p || (p = new Promise((ok, ko) => {
    const r = indexedDB.open(nom, 1);
    r.onupgradeneeded = () => creer(r.result);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { p = null; ko(r.error); };
  })); };
  const fiches = base("tkb-broll", (d) => { d.createObjectStore("videos", { keyPath: "id" }); d.createObjectStore("clips", { keyPath: "key" }); });
  const fichiers = base("tkb-fichiers", (d) => d.createObjectStore("f"));
  const tx = async (open, store, mode, fn) => {
    const d = await open();
    return new Promise((ok, ko) => {
      const t = d.transaction(store, mode), res = fn(t.objectStore(store));
      t.oncomplete = () => ok(res && "result" in res ? res.result : undefined);
      t.onerror = t.onabort = () => ko(t.error);
    });
  };
  const cle = (store, val) => store + "/" + (store === "videos" ? val.id : val.key);
  const ranges = new Map();                  // clé -> blob déjà rangé dans tkb-fichiers
  const ranger = async (k, blob) => {
    if (!blob || ranges.get(k) === blob) return;
    await tx(fichiers, "f", "readwrite", (s) => s.put(blob, k));
    ranges.set(k, blob);
  };
  // les écritures passent une par une, dans l'ordre demandé
  let suite = Promise.resolve();
  const enFile = (fn) => (suite = suite.then(fn).catch((e) => { console.warn("[B-roll] stockage indisponible", e); }));
  return {
    all: async (store) => {
      try {
        const l = (await tx(fiches, store, "readonly", (s) => s.getAll())) || [];
        const bons = [];
        for (const x of l) {
          const k = cle(store, x);
          try {
            if (x.blob) {                    // ancien format : le fichier sort de la fiche
              const { blob, ...fiche } = x;
              const copie = new Blob([await blob.arrayBuffer()], { type: blob.type || "video/mp4" });
              await tx(fichiers, "f", "readwrite", (s) => s.put(copie, k));
              await tx(fiches, store, "readwrite", (s) => s.put(fiche));
            }
            const f = await tx(fichiers, "f", "readonly", (s) => s.get(k));
            if (f) { x.blob = f; ranges.set(k, f); }
          } catch (e) { console.warn("[B-roll] fichier illisible", k, e); }
          if (!x.blob) x.blob = new Blob([]); // fichier perdu : la vidéo reste dans la liste, à renvoyer
          bons.push(x);
        }
        return bons;
      } catch (e) { console.warn("[B-roll] stockage indisponible", e); return []; }
    },
    put: (store, val) => {
      const { blob, _relances, ...fiche } = val, k = cle(store, val);
      return enFile(async () => {
        if (blob && blob.size) await ranger(k, blob);
        await tx(fiches, store, "readwrite", (s) => s.put(fiche));
      });
    },
    del: (store, key) => enFile(async () => {
      const k = store + "/" + key; ranges.delete(k);
      await tx(fiches, store, "readwrite", (s) => s.delete(key));
      await tx(fichiers, "f", "readwrite", (s) => s.delete(k));
    })
  };
})();
// le fichier de cette vidéo se lit-il encore ?
const lisible = async (x) => { try { return x.blob.size > 0 && (await x.blob.slice(0, 1024).arrayBuffer()).byteLength > 0; } catch { return false; } };

// ---------------------------------------------------------------- état
let videos = [];          // enregistrements vidéo (triés par ordre d'arrivée)
let clips = [];           // clips découpés
let cur = null;           // vidéo ouverte
let segs = [], sel = -1, filtre = "afaire", finSeg = null, vit = 1, urlCourante = null;
const urls = new Map();   // id -> objectURL

const urlDe = (x) => { if (!urls.has(x.id)) urls.set(x.id, URL.createObjectURL(x.blob)); return urls.get(x.id); };
const nomCourt = (x) => (x.author ? "@" + x.author : x.nom.replace(/\.[^.]+$/, ""));
const statut = (x) => x.statut === "rejete" ? "rejete" : x.statut === "fait" ? (x.coupe === "ok" ? "fait" : "encours") : "";
const nouveaux = () => clips.filter((c) => !c.enregistre);

function toast(t, ms = 2200) { const e = $("#toast"); e.textContent = t; e.classList.add("vis"); clearTimeout(e._t); e._t = setTimeout(() => e.classList.remove("vis"), ms); }

// ---------------------------------------------------------------- réglages durée / son
function majReglages() {
  const tout = segs.length === 1 && pleine(segs[0], D());
  document.querySelectorAll("#duree button").forEach((b) => b.classList.toggle("on", b.id === "entiere" ? tout : !tout && parseFloat(b.dataset.d) === duree));
  $("#sonInt").classList.toggle("on", son); $("#sonBtn").setAttribute("aria-checked", son);
}
majReglages();
document.querySelectorAll("#duree button[data-d]").forEach((b) => b.onclick = () => {
  if (segs.length === 1 && pleine(segs[0], D())) { segs = []; sel = -1; dessiner(); }   // on quitte « Tout »
  duree = parseFloat(b.dataset.d); LSset("duree", duree); majReglages();
  toast(`Nouveaux clips : ${duree} s`, 1200);
});
$("#sonBtn").onclick = () => { son = !son; LSset("son", son ? "1" : "0"); majReglages(); toast(son ? "Les clips garderont le son" : "Clips sans le son", 1400); };

// ---------------------------------------------------------------- liste
function majStats() {
  const faits = videos.filter((x) => x.statut).length, n = videos.length;
  $("#prog b").style.width = (n ? faits / n * 100 : 0) + "%";
  const att = videos.filter((x) => x.coupe === "attente" || x.coupe === "encours");
  const enFile = att.reduce((a, x) => a + x.segments.length, 0);
  const ko = videos.filter((x) => x.coupe === "erreur").length;
  $("#stats").textContent = `${faits} sur ${n} traitées · ${pl(clips.length, "clip")}`
    + (enFile ? ` · ✂ découpe en cours (${enFile})` : "") + (ko ? ` · ⚠️ ${pl(ko, "échec")} (« Déjà faites »)` : "");
  const nv = nouveaux().length;
  const txt = nv ? `Enregistrer ${pl(nv, "clip")}` : clips.length ? "Tout est déjà enregistré" : "Aucun clip pour l'instant";
  for (const b of [$("#envoi"), $("#finiEnvoi")]) { b.textContent = txt; b.disabled = !nv; }
  $("#liberer").disabled = !videos.some((x) => x.statut && x.coupe !== "attente" && x.coupe !== "encours");
  $("#voirClips").textContent = clips.length ? `Clips (${clips.length})` : "Clips";
}

function dessinerListe() {
  majStats();
  const l = $("#liste"); l.innerHTML = "";
  const vis = videos.filter((x) => (filtre === "afaire" ? !x.statut : x.statut));
  if (!vis.length) { l.innerHTML = `<div class="vide">${filtre === "afaire" ? (videos.length ? "Tout est traité 🎉" : "En attente de vidéos TikTok…") : "Rien ici pour l'instant"}</div>`; return; }
  vis.forEach((x) => {
    const d = document.createElement("div"); d.className = "it" + (cur === x ? " cur" : "");
    let nb = "";
    if (x.statut === "fait") nb = x.coupe === "ok" ? pl(x.segments.length, "clip") : x.coupe === "erreur" ? "⚠️ erreur" : "✂ en cours";
    else if (x.statut === "rejete") nb = "écarté";
    d.innerHTML = `<span class="pt ${statut(x)}"></span><span class="nm"></span><span class="nb${x.statut === "fait" && x.coupe !== "ok" ? " coupe" : ""}">${nb}</span>`;
    d.querySelector(".nm").textContent = nomCourt(x);
    if (x.coupe === "erreur") {
      const r = document.createElement("button"); r.className = "reessai"; r.textContent = "Réessayer";
      r.onclick = (ev) => { ev.stopPropagation(); x.coupe = "attente"; db.put("videos", x); toast(`${nomCourt(x)} : nouvelle découpe`, 1500); lancerFile(); };
      d.append(r);
    }
    d.onclick = () => { ouvrir(x); fermerListe(); };
    l.appendChild(d);
  });
}
function fermerListe() { $("#cote").classList.remove("ouvert"); }
$("#menuBtn").onclick = () => $("#cote").classList.add("ouvert");
$("#fond").onclick = fermerListe;
document.querySelectorAll("#filtre button").forEach((b) => b.onclick = () => {
  filtre = b.dataset.f; document.querySelectorAll("#filtre button").forEach((x) => x.classList.toggle("on", x === b)); dessinerListe();
});

function afficherFini() {
  cur = null; v.pause(); v.removeAttribute("src"); v.load(); segs = []; sel = -1;
  $("#finiTitre").textContent = videos.length ? "Tout est découpé" : "Prêt à découper";
  $("#fini").classList.add("vis"); dessinerListe();
}
$("#finiEnvoi").onclick = () => $("#envoi").click();
$("#finiListe").onclick = () => {
  filtre = "fait"; document.querySelectorAll("#filtre button").forEach((x) => x.classList.toggle("on", x.dataset.f === "fait"));
  dessinerListe(); $("#cote").classList.add("ouvert");
};

// ---------------------------------------------------------------- tags de la vidéo (dans le nom des clips)
// Sujet du jour : collé à chaque vidéo reçue (et à celles pas encore traitées), gardé jusqu'à ce qu'on le change.
let sujet = parseTags(LS("sujet") || "");
// Pastilles fixes, rangées par famille : elles ne bougent plus sous le doigt
const ORDRE = ["Poisson", "Leurre", "Moment", "Lieu", "Style"];
const FAMILLES = [...ORDRE.map((n) => GROUPES.find((g) => g[0] === n)).filter(Boolean), ...GROUPES.filter((g) => !ORDRE.includes(g[0]))];
const mesTags = () => vocab().filter((t) => !VOCAB_DEFAUT.includes(t)).sort();
let famille = LS("famille") || "Moment";
const tagsDe = (nom) => (nom === "Mes tags" ? mesTags() : (FAMILLES.find((g) => g[0] === nom) || FAMILLES[0])[1]);
// dernière vidéo validée avec des tags (pour « = précédente »)
const precedente = () => videos.filter((y) => y !== cur && y.statut === "fait" && y.tags && y.tags.length).sort((a, b) => (b.valide || 0) - (a.valide || 0))[0];
const memes = (a, b) => a.length === b.length && a.every((t) => b.includes(t));

// Les boutons ne sont refaits que si la liste change : un appui qui fait perdre le focus au champ
// (et relance l'affichage) touche toujours le bon bouton.
let sigFam = "", sigChips = "";
function afficherTags() {
  const t = (cur && cur.tags) || [];
  $("#tags").value = t.join(" ");
  const noms = [...FAMILLES.map((g) => g[0]), ...(mesTags().length ? ["Mes tags"] : [])];
  if (!noms.includes(famille)) famille = noms[0];
  const fam = $("#familles");
  if (sigFam !== noms.join()) {
    sigFam = noms.join(); fam.innerHTML = "";
    for (const nom of noms) {
      const b = document.createElement("button"); b.type = "button"; b.dataset.nom = nom;
      b.onclick = () => { famille = nom; LSset("famille", nom); afficherTags(); };
      fam.append(b);
    }
  }
  for (const b of fam.children) {
    const nom = b.dataset.nom, n = tagsDe(nom).filter((w) => t.includes(w)).length;
    b.classList.toggle("on", nom === famille); b.textContent = nom;
    if (n) { const i = document.createElement("i"); i.textContent = "·" + n; b.append(i); }
  }
  const box = $("#tagChips"), liste = tagsDe(famille);
  if (sigChips !== liste.join()) {
    sigChips = liste.join(); box.innerHTML = "";
    for (const w of liste) {
      const b = document.createElement("button"); b.type = "button"; b.textContent = w;
      b.onclick = () => {
        if (!cur) return;
        const cu = cur.tags || [];
        cur.tags = cu.includes(w) ? cu.filter((y) => y !== w) : [...cu, w];
        sauverTags();
      };
      box.append(b);
    }
  }
  for (const b of box.children) b.classList.toggle("on", t.includes(b.textContent));
  const p = precedente(), cp = $("#commePrec");
  cp.disabled = !cur || !p || memes(p.tags, t);
  cp.title = p ? "Mêmes tags que " + nomCourt(p) + " : " + p.tags.join(" ") : "";
}
$("#commePrec").onclick = () => {
  const p = precedente(); if (!cur || !p) return;
  cur.tags = [...new Set([...sujet, ...p.tags])]; sauverTags();
  toast("Tags : " + cur.tags.join(" "), 1600);
};
$("#sujet").value = sujet.join(" ");
$("#sujet").addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") e.target.blur(); });
$("#sujet").addEventListener("change", () => {
  const avant = sujet;
  sujet = parseTags($("#sujet").value); LSset("sujet", sujet.join(" ")); $("#sujet").value = sujet.join(" ");
  if (sujet.length) retenir(sujet);
  // vidéos pas encore traitées : l'ancien sujet est remplacé par le nouveau
  for (const x of videos) if (!x.statut) {
    x.tags = [...new Set([...(x.tags || []).filter((y) => !avant.includes(y)), ...sujet])];
    x.sujet = sujet.join(" ");
    db.put("videos", x);
  }
  afficherTags();
  toast(sujet.length ? `Sujet « ${sujet.join(" ")} » ajouté à chaque vidéo` : "Plus de sujet du jour", 1800);
});
function sauverTags() {
  if (!cur) return;
  retenir(cur.tags || []);
  db.put("videos", cur);
  afficherTags();
}
$("#tags").addEventListener("change", () => { if (cur) { cur.tags = parseTags($("#tags").value); sauverTags(); } });
$("#tags").addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") e.target.blur(); });

// ---------------------------------------------------------------- ouvrir une vidéo
function ouvrir(x) {
  $("#fini").classList.remove("vis");
  cur = x; segs = (x.segments || []).map((s) => s.slice()); sel = segs.length - 1; finSeg = null;
  $("#titre .n").textContent = nomCourt(x);
  afficherTags();
  $("#titre .s").textContent = x.statut === "fait" ? "Déjà découpé — tu peux modifier puis revalider" : x.statut === "rejete" ? "Écarté" : `${(x.blob.size / 1e6).toFixed(1)} Mo · ${x.id}`;
  urlCourante = urlDe(x);
  v.src = urlCourante; v.playbackRate = vit;
  v.muted = !ecoute; majMuet();
  v.play().catch(() => { v.muted = true; majMuet(); v.play().catch(() => {}); });
  afficherBande(x);
  dessiner(); dessinerListe();
}

// Vignettes de la timeline (remplace /bande du serveur)
async function afficherBande(x) {
  piste.style.backgroundImage = "";
  if (x.bande) { piste.style.backgroundImage = `url("${x.bande}")`; return; }
  piste.classList.add("charge");
  try {
    x.bande = await faireBande(urlDe(x));
    db.put("videos", x);
    if (cur === x) piste.style.backgroundImage = `url("${x.bande}")`;
  } catch (e) { console.warn("[B-roll] vignettes", e); }
  piste.classList.remove("charge");
}
async function faireBande(src, n = 14) {
  const tv = document.createElement("video");
  tv.muted = true; tv.playsInline = true; tv.preload = "auto"; tv.src = src;
  await new Promise((ok, ko) => { tv.onloadeddata = ok; tv.onerror = () => ko(new Error("vidéo illisible")); setTimeout(ok, 8000); });
  const d = tv.duration || 1, w = 72, h = 128;
  const c = document.createElement("canvas"); c.width = w * n; c.height = h;
  const g = c.getContext("2d");
  for (let i = 0; i < n; i++) {
    tv.currentTime = Math.min(d - 0.05, (i + 0.5) * d / n);
    await new Promise((ok) => { tv.onseeked = ok; setTimeout(ok, 1500); });
    const vw = tv.videoWidth || w, vh = tv.videoHeight || h, k = Math.max(w / vw, h / vh);
    g.drawImage(tv, i * w + (w - vw * k) / 2, (h - vh * k) / 2, vw * k, vh * k);
  }
  tv.removeAttribute("src"); tv.load();
  return c.toDataURL("image/jpeg", 0.6);
}

// ---------------------------------------------------------------- clips sur la timeline
function dessiner() {
  majReglages();
  piste.querySelectorAll(".sg").forEach((e) => e.remove());
  const d = D() || 1;
  segs.forEach((s, i) => {
    const e = document.createElement("div"); e.className = "sg" + (i === sel ? " sel" : "");
    e.style.left = (s[0] / d * 100) + "%"; e.style.width = ((s[1] - s[0]) / d * 100) + "%";
    e.innerHTML = `<span>${i + 1}</span>`;
    piste.insertBefore(e, tete);
  });
  const c = $("#segs"); c.innerHTML = "";
  if (!segs.length) c.innerHTML = `<div class="astuce">Place la barre blanche sur un bon moment, puis touche « Clip ici ». Glisse un clip jaune du doigt pour le déplacer.</div>`;
  segs.forEach((s, i) => {
    const e = document.createElement("div"); e.className = "chip" + (i === sel ? " sel" : "");
    e.innerHTML = `<span class="num">${i + 1}</span><span class="t">${pleine(s, D()) ? `Toute la vidéo · ${fr(s[1])} s` : `${fr(s[0])} → ${fr(s[1])} s`}</span>
      ${pleine(s, D()) ? "" : `<button data-a="g" aria-label="Plus tôt">−¼</button><button data-a="d" aria-label="Plus tard">+¼</button>`}
      <button data-a="p"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>Revoir</button>
      <button data-a="x" aria-label="Supprimer"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>`;
    e.onclick = (ev) => {
      const b = ev.target.closest("button"); sel = i; const a = b && b.dataset.a;
      if (a === "g") decaler(-0.25); else if (a === "d") decaler(0.25);
      else if (a === "p") revoir(i); else if (a === "x") { suppr(i); return; } else v.currentTime = s[0];
      dessiner();
    };
    c.appendChild(e);
  });
  const n = segs.length;
  $("#valider").textContent = n ? `Valider ${pl(n, "clip")} et suivante` : "Valider et suivante";
}
function placer(s, a) { const l = s[1] - s[0]; s[0] = r2(Math.min(Math.max(0, a), Math.max(0, D() - l))); s[1] = r2(s[0] + l); }
function decaler(dt) { if (sel < 0) return; const s = segs[sel]; placer(s, s[0] + dt); finSeg = null; v.pause(); v.currentTime = s[0]; }
function revoir(i) { const s = segs[i]; v.currentTime = s[0]; finSeg = s[1]; v.play(); }
function suppr(i) { segs.splice(i, 1); sel = Math.min(sel, segs.length - 1); dessiner(); }
function trier() { const s = segs[sel]; segs.sort((p, q) => p[0] - q[0]); sel = segs.indexOf(s); }
function ajouter(t) {
  if (!cur || !D()) return;
  const l = Math.min(duree, D()); const s = [0, l]; placer(s, t - l / 2);   // centré sur l'instant choisi
  segs.push(s); sel = segs.length - 1; trier(); dessiner();
  toast(`Clip ${sel + 1} ajouté : ${fr(s[0])} → ${fr(s[1])} s`, 1400);
}
// un clip qui couvre toute la vidéo (d : durée de la vidéo)
const pleine = (s, d) => d > 0 && s[0] <= 0.01 && s[1] >= d - 0.05;
function toutGarder() {
  if (!cur || !D()) return;
  segs = [[0, r2(D())]]; sel = 0; dessiner(); toast("Toute la vidéo est gardée", 1400);
}
function repartir(n) {
  const d = D(); if (!d) return;
  const l = Math.min(duree, d), m = d - l > 2 ? 0.5 : 0, span = d - l - 2 * m; segs = [];
  for (let i = 0; i < n; i++) { const a = m + (n === 1 ? span / 2 : span * i / (n - 1)); segs.push([r2(a), r2(a + l)]); }
  sel = 0; dessiner(); toast("Glisse chaque clip jaune pour l'ajuster", 2600);
}

async function enregistrer(st) {
  if (!cur) return;
  if (st === "fait" && !segs.length) return toast("Ajoute au moins un clip, ou touche « Rien à garder »");
  const x = cur;
  x.statut = st;
  x.segments = st === "fait" ? segs.map((s) => s.slice()) : [];
  x.son = son; x.duree = D() || x.duree || 0;
  x.tags = parseTags($("#tags").value); retenir(x.tags);
  x.valide = Date.now();
  // les anciens clips de cette vidéo sont remplacés
  for (const c of clips.filter((c) => c.videoId === x.id)) db.del("clips", c.key);
  clips = clips.filter((c) => c.videoId !== x.id);
  x.coupe = st === "fait" ? "attente" : "";
  await db.put("videos", x);
  toast(st === "fait" ? `${pl(segs.length, "clip")} en découpe ✓` : "Écarté", 1500);
  lancerFile();
  const i = videos.indexOf(x);
  const suiv = videos.slice(i + 1).find((y) => !y.statut) || videos.find((y) => !y.statut);
  if (suiv) ouvrir(suiv); else afficherFini();
}

// ---------------------------------------------------------------- lecture
function majTemps() {
  const d = D(); tete.style.left = (d ? v.currentTime / d * 100 : 0) + "%";
  $("#tc").textContent = fr(v.currentTime) + " / " + fr(d) + " s";
  if (finSeg !== null && v.currentTime >= finSeg) { v.pause(); finSeg = null; }
}
v.ontimeupdate = majTemps;
// Le lecteur refuse le fichier : on le relance avec une copie en mémoire (2 essais), sinon on explique quoi faire
v.addEventListener("error", async () => {
  const x = cur; if (!x || !v.getAttribute("src")) return;
  x._relances = (x._relances || 0) + 1;
  let copie = null;
  try { copie = new Blob([await x.blob.arrayBuffer()], { type: "video/mp4" }); } catch {}
  if (cur !== x) return;
  if (!copie || !copie.size) return toast(`⚠️ Safari a perdu le fichier de ${nomCourt(x)} : renvoie la vidéo depuis TikTok, elle se remettra toute seule`, 9000);
  if (x._relances > 2) return toast(`⚠️ Lecture impossible pour ${nomCourt(x)} : recharge la page`, 6000);
  if (urls.has(x.id)) URL.revokeObjectURL(urls.get(x.id));
  urls.set(x.id, URL.createObjectURL(copie));
  v.src = urlCourante = urls.get(x.id); v.playbackRate = vit;
  v.play().catch(() => {});
  if (!x.bande) afficherBande(x);
});
v.onloadedmetadata = () => { dessiner(); majTemps(); };
const icoPlay = '<path d="M8 5v14l11-7z"/>', icoPause = '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>';
v.onplay = v.onpause = () => { $("#icoLec").innerHTML = v.paused ? icoPlay : icoPause; $("#bigplay").classList.toggle("vis", v.paused); };
(function boucle() { if (!v.paused) majTemps(); requestAnimationFrame(boucle); })();
function basculer() { finSeg = null; v.paused ? v.play() : v.pause(); }
$("#lecture").onclick = basculer;
$("#scene").onclick = basculer;
$("#recul").onclick = () => { v.currentTime = Math.max(0, v.currentTime - 1); majTemps(); };
$("#avance").onclick = () => { v.currentTime = Math.min(D(), v.currentTime + 1); majTemps(); };
// son de l'aperçu : coupé au départ (règle de l'iPad), le bouton le remet et c'est mémorisé
let ecoute = LS("ecoute") === "1";
const icoSon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H3v6h3l5 4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13"/></svg>';
const icoMuet = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H3v6h3l5 4z" fill="currentColor"/><path d="M16 9l6 6M22 9l-6 6"/></svg>';
function majMuet() { $("#muet").innerHTML = v.muted ? icoMuet : icoSon; $("#muet").classList.toggle("acc", !v.muted); }
$("#muet").onclick = () => { v.muted = !v.muted; ecoute = !v.muted; LSset("ecoute", ecoute ? "1" : "0"); majMuet(); if (!v.muted && v.paused) v.play().catch(() => {}); };
document.addEventListener("pointerdown", () => { if (ecoute && v.muted && cur) { v.muted = false; majMuet(); } }, { capture: true });
majMuet();
$("#vitesse").onclick = () => { vit = vit === 1 ? 2 : vit === 2 ? 0.5 : 1; v.playbackRate = vit; $("#vitesse").textContent = "×" + fr(vit, vit === 0.5 ? 1 : 0); };
$("#ajout").onclick = () => ajouter(v.currentTime);
document.querySelectorAll(".rep button[data-n]").forEach((b) => b.onclick = () => repartir(+b.dataset.n));
$("#entiere").onclick = toutGarder;
$("#valider").onclick = () => enregistrer("fait");
$("#rejeter").onclick = () => enregistrer("rejete");

// ---------------------------------------------------------------- timeline : glisser
let geste = null;
const tDe = (ev) => { const r = piste.getBoundingClientRect(); return Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * D(); };
piste.addEventListener("pointerdown", (ev) => {
  if (!D()) return;
  ev.preventDefault(); try { piste.setPointerCapture(ev.pointerId); } catch {}
  const t = tDe(ev), i = segs.findIndex((s) => !pleine(s, D()) && t >= s[0] && t <= s[1]);   // vidéo entière : le doigt déplace la lecture
  finSeg = null; geste = { etaitEnLecture: !v.paused }; v.pause();
  if (i >= 0) { sel = i; geste.seg = segs[i]; geste.ecart = t - segs[i][0]; v.currentTime = segs[i][0]; dessiner(); }
  else { geste.seg = null; v.currentTime = t; }
  majTemps();
});
piste.addEventListener("pointermove", (ev) => {
  if (!geste) return; ev.preventDefault();
  const t = tDe(ev);
  if (geste.seg) {
    placer(geste.seg, t - geste.ecart); v.currentTime = geste.seg[0];
    const e = piste.querySelectorAll(".sg")[sel], d = D();
    if (e) e.style.left = (geste.seg[0] / d * 100) + "%";
    const ch = $("#segs").children[sel]; if (ch && ch.querySelector(".t")) ch.querySelector(".t").textContent = `${fr(geste.seg[0])} → ${fr(geste.seg[1])} s`;
  } else v.currentTime = t;
  majTemps();
});
const finGeste = () => {
  if (!geste) return;
  const g = geste; geste = null;
  if (g.seg) { trier(); dessiner(); }
  else if (g.etaitEnLecture) v.play();
};
piste.addEventListener("pointerup", finGeste);
piste.addEventListener("pointercancel", finGeste);

document.addEventListener("keydown", (ev) => {
  if (ev.target.matches && ev.target.matches("input")) return;
  const k = ev.key.toLowerCase();
  if (k === " ") { ev.preventDefault(); basculer(); }
  else if (k === "c") ajouter(v.currentTime);
  else if (k === "arrowleft") { v.currentTime = Math.max(0, v.currentTime - 0.5); majTemps(); }
  else if (k === "arrowright") { v.currentTime = Math.min(D(), v.currentTime + 0.5); majTemps(); }
  else if (k === "enter") enregistrer("fait");
  else if (k === "x") enregistrer("rejete");
  else if (k === "delete" || k === "backspace") { if (sel >= 0) suppr(sel); }
});
document.addEventListener("gesturestart", (e) => e.preventDefault());

// ---------------------------------------------------------------- découpe (ffmpeg.wasm, file d'attente)
let detail = ""; const essais = new Set();
let ffmpeg = null, fileActive = false, journal = null, repos = 0;
// cadence et taille de la vidéo source, lues dans le journal de ffmpeg (« Video: h264 … 1080x1920 … 30 fps »)
function infosVideo(msg, info) {
  const du = msg.match(/Duration: (\d+):(\d+):([\d.]+)/); if (du && !info.duree) info.duree = +du[1] * 3600 + +du[2] * 60 + +du[3];
  if (info.w || !/Video:/.test(msg)) return;
  const t = msg.match(/ (\d{2,5})x(\d{2,5})[ ,\[]/), f = msg.match(/ ([\d.]+) fps/);
  const c = msg.match(/Video: (\w+)/); if (c) info.codec = c[1];
  if (t) { info.w = +t[1]; info.h = +t[2]; }
  if (f) info.fps = +f[1];
  const r = msg.match(/rotate[^\d-]*(-?\d+)|displaymatrix: rotation of (-?[\d.]+)/);
  if (r && Math.abs(Math.round(+(r[1] || r[2]))) % 180 === 90) [info.w, info.h] = [info.h, info.w];
}
async function getFFmpeg() {
  if (ffmpeg) return ffmpeg;
  const f = new FFmpeg();
  f.on("log", ({ message }) => { if (journal) journal(message); });
  const base = new URL("./vendor/ffmpeg/core/", location.href).href;
  await f.load({ coreURL: base + "ffmpeg-core.js", wasmURL: base + "ffmpeg-core.wasm" });
  ffmpeg = f;
  return f;
}
// une minute sans découpe : ffmpeg est libéré (mémoire de l'iPad), il se recharge à la découpe suivante
function libererFFmpeg() {
  clearTimeout(repos);
  repos = setTimeout(() => { if (fileActive || !ffmpeg) return; try { ffmpeg.terminate(); } catch {} ffmpeg = null; }, 60000);
}
// Vignette du clip pour la planche du Studio : l'image du milieu, 144×256, tirée de la vidéo déjà chargée dans ffmpeg
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
async function vignetteClip(ff, input, t) {
  try {
    const out = "vig.jpg";
    const code = await ff.exec(["-ss", t.toFixed(3), "-i", input, "-frames:v", "1", "-vf", "scale=144:256:force_original_aspect_ratio=increase,crop=144:256", "-q:v", "7", "-y", out]);
    if (code !== 0) return null;
    const j = await ff.readFile(out); await ff.deleteFile(out).catch(() => {});
    return j && j.length ? "data:image/jpeg;base64," + b64(j) : null;
  } catch { return null; }
}
async function lancerFile() {
  dessinerListe();
  if (fileActive) return;
  fileActive = true; clearTimeout(repos);
  try {
    for (;;) {
      if (remplace) return;
      const x = videos.find((y) => y.coupe === "attente" || y.coupe === "encours");
      if (!x) break;
      x.coupe = "encours"; dessinerListe();
      try {
        if (!(await lisible(x))) throw new Error("perdu");
        const ff = await getFFmpeg();
        const input = "in_" + safe(x.id) + ".mp4";
        await ff.writeFile(input, new Uint8Array(await x.blob.arrayBuffer()));
        const faits = [], info = {};
        journal = (m) => { infosVideo(m, info); if (/error|invalid|memory|abort/i.test(m)) detail = m; };
        await ff.exec(["-i", input]).catch(() => {});      // lit seulement le format (codec, taille, cadence)
        detail = "";
        for (let i = 0; i < x.segments.length; i++) {
          const [a, b] = x.segments[i];
          // tags en tête du nom : voix-off les relit dans l'export DaVinci pour choisir les B-roll
          const nom = `${prefixe(x.tags || [])}${safe(x.author || "tiktok")}_${safe(x.id)}_clip${String(i + 1).padStart(2, "0")}.mp4`;
          const cmd = ["-ss", a.toFixed(3), "-i", input, "-t", (b - a).toFixed(3),
            "-map", "0:v:0", "-c:v", "libx264", "-preset", "superfast", "-crf", "20", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart"];
          cmd.push(...(x.son ? ["-map", "0:a:0?", "-c:a", "aac", "-b:a", "192k"] : ["-an"]));
          let code = 1;
          // vidéo entière déjà en H.264 ou HEVC (lus par l'iPad et DaVinci) : copie telle quelle (immédiat, sans perte), sinon conversion
          if (pleine([a, b], x.duree || info.duree) && ["h264", "hevc"].includes(info.codec)) {
            code = await ff.exec(["-i", input, "-map", "0:v:0", ...(x.son ? ["-map", "0:a:0?"] : ["-an"]), "-c", "copy", ...(info.codec === "hevc" ? ["-tag:v", "hvc1"] : []), "-movflags", "+faststart", "-y", nom]);
          }
          if (code !== 0) code = await ff.exec([...cmd, "-y", nom]);
          if (code !== 0) throw new Error(`ffmpeg ${code}`);
          const data = await ff.readFile(nom);
          await ff.deleteFile(nom);
          const vig = await vignetteClip(ff, input, (a + b) / 2);
          // infos pour le Studio voix-off (clip utilisable au montage sans réexporter le .drp)
          const meta = { dur: +(b - a).toFixed(3), fps: info.fps || 30, w: info.w || 0, h: info.h || 0 };
          faits.push({ key: `${x.id}#${i + 1}`, videoId: x.id, n: i + 1, nom, meta, vig, blob: new Blob([data], { type: "video/mp4" }), enregistre: false });
        }
        journal = null;
        await ff.deleteFile(input).catch(() => {});
        if (remplace) return; // un autre onglet a repris la main (il relance la découpe)
        if (x.coupe !== "encours") continue; // revalidée entre-temps : on recommence
        for (const c of clips.filter((k) => k.videoId === x.id)) { await db.del("clips", c.key); if (c.url) URL.revokeObjectURL(c.url); }   // redécoupe : remplace
        clips = clips.filter((k) => k.videoId !== x.id);
        for (const c of faits) { clips.push(c); await db.put("clips", c); }
        x.coupe = "ok"; essais.delete(x.id);
      } catch (e) {
        console.error("[B-roll] découpe", e, detail);
        journal = null;
        try { if (ffmpeg) ffmpeg.terminate(); } catch {} ffmpeg = null;   // après un plantage, on repart d'un moteur neuf
        if (remplace) return;
        const perdu = e && e.message === "perdu";
        if (!perdu && !essais.has(x.id)) { essais.add(x.id); x.coupe = "attente"; continue; }   // un 2e essai automatique
        essais.delete(x.id); x.coupe = "erreur";
        toast(perdu ? `⚠️ Safari a perdu le fichier de ${nomCourt(x)} : renvoie la vidéo depuis TikTok, elle se remettra toute seule`
          : `⚠️ Découpe impossible pour ${nomCourt(x)} (${String(detail || (e && e.message) || e).slice(0, 90)}) : « Réessayer » dans « Déjà faites »`, 9000);
      }
      await db.put("videos", x);
      dessinerListe();
      if ($("#panneau").hidden === false) dessinerPanneau();
    }
  } finally { fileActive = false; dessinerListe(); libererFFmpeg(); }
}

// ---------------------------------------------------------------- vers le Studio voix-off (Montage / Mes B-roll)
// Les clips enregistrés (dans DaVinci Resolve Media › B-roll final) et les tags de leurs vidéos partent dans l'adresse :
// le Studio les ajoute à la bibliothèque du Montage sans réexporter le .drp.
const STUDIO = "https://voix-off-red.vercel.app/";
// s : sujet du jour (thème du Montage) ; 6e case d'un clip = 1 s'il vient d'une vidéo de ce sujet (passe devant au montage).
function lienStudio(page) {
  const s = sujet.join(" "), du = new Set(videos.filter((x) => s && x.sujet === s).map((x) => x.id));
  const c = clips.filter((k) => k.enregistre && k.meta).map((k) => [k.nom, k.meta.dur, k.meta.fps, k.meta.w, k.meta.h, du.has(k.videoId) ? 1 : 0]);
  const t = {};
  for (const x of videos) if (x.tags && x.tags.length) t[`${safe(x.author || "tiktok")}_${safe(x.id)}`] = x.tags;
  const data = encodeURIComponent(JSON.stringify({ c, t, s }));
  return page === "classer" ? `${STUDIO}classer.html#tkb=${data}` : `${STUDIO}#montage&tkb=${data}`;
}
// Le Studio s'ouvre dans un nouvel onglet : l'éditeur continue ses découpes. On prévient s'il manque des clips.
for (const a of document.querySelectorAll("a[data-studio]")) a.addEventListener("click", (ev) => {
  if (a.dataset.studio === "montage") {
    const enCours = videos.filter((x) => x.coupe === "attente" || x.coupe === "encours").reduce((n, x) => n + x.segments.length, 0);
    const pasRanges = nouveaux().length, n = enCours + pasRanges;
    if (n) {
      const quoi = [enCours && `${pl(enCours, "clip")} encore en découpe`, pasRanges && `${pl(pasRanges, "clip")} pas encore enregistré${pasRanges > 1 ? "s" : ""} dans Fichiers`].filter(Boolean).join(" et ");
      if (!confirm(`${quoi} : ${n > 1 ? "ils ne seront pas" : "il ne sera pas"} dans ce montage.\n\nOK : monter quand même\nAnnuler : ${enCours ? "attendre la fin de la découpe" : "les enregistrer d'abord"}`)) {
        ev.preventDefault();
        toast(enCours ? "La découpe continue : « Monter » dès qu'elle est finie" : `Touche « Enregistrer ${pl(pasRanges, "clip")} », puis « Monter »`, 3500);
        return;
      }
    }
  }
  a.href = lienStudio(a.dataset.studio);
  for (const c of clips) if (c.enregistre && c.meta && !c.envoye) { c.envoye = true; db.put("clips", c); }
  let w = null; try { w = window.open(a.href, "_blank"); } catch {}
  if (w) ev.preventDefault();                  // ouvert par window.open : le Studio peut nous parler (vignettes)
});
// Le Studio ouvert par « Monter » dit « prêt » : on lui envoie les vignettes des clips (nom du clip, et source)
const STUDIO_ORIGIN = new URL(STUDIO).origin;
window.addEventListener("message", (e) => {
  if (e.origin !== STUDIO_ORIGIN || !e.data || e.data.type !== "vo-pret" || !e.source) return;
  const v = {};
  for (const c of clips) if (c.vig) { v[c.nom] = c.vig; const x = videos.find((y) => y.id === c.videoId); if (x) v["src:" + `${safe(x.author || "tiktok")}_${safe(x.id)}`] = v["src:" + `${safe(x.author || "tiktok")}_${safe(x.id)}`] || c.vig; }
  try { e.source.postMessage({ type: "vo-vignettes", v }, e.origin); } catch {}
});

// ---------------------------------------------------------------- enregistrer les clips sur l'iPad
const fichier = (c) => new File([c.blob], c.nom, { type: "video/mp4" });
const peutPartager = (files) => { try { return !!(navigator.canShare && navigator.canShare({ files })); } catch { return false; } };
async function marquer(list) { for (const c of list) { c.enregistre = true; await db.put("clips", c); } dessinerListe(); dessinerPanneau(); }

$("#envoi").onclick = async () => {
  const list = nouveaux();
  if (!list.length) return;
  const files = list.map(fichier);
  if (peutPartager(files)) {
    try {
      await navigator.share({ files });
      await marquer(list);
      toast(`${pl(list.length, "clip")} enregistré${list.length > 1 ? "s" : ""} ✓ · « Monter » pour les utiliser`, 3500);
    } catch (e) { if (!e || e.name !== "AbortError") ouvrirPanneau(); }
  } else ouvrirPanneau();
};
$("#voirClips").onclick = () => ouvrirPanneau();
function ouvrirPanneau() { dessinerPanneau(); $("#panneau").hidden = false; }
$("#fermerPanneau").onclick = () => { $("#panneau").hidden = true; };
$("#panneau").onclick = (e) => { if (e.target.id === "panneau") $("#panneau").hidden = true; };
function dessinerPanneau() {
  const ul = $("#rlist"); ul.innerHTML = "";
  if (!clips.length) { ul.innerHTML = `<li class="mut">Aucun clip pour l'instant.</li>`; return; }
  for (const c of clips.slice().reverse()) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    if (!c.url) c.url = URL.createObjectURL(c.blob);
    a.href = c.url; a.download = c.nom; a.textContent = "Télécharger";
    li.innerHTML = `<span class="rn"></span><span class="rs">${(c.blob.size / 1e6).toFixed(1)} Mo</span>${c.enregistre ? '<span class="fait">✓</span>' : ""}`;
    li.querySelector(".rn").textContent = c.nom;
    li.append(a);
    if (peutPartager([fichier(c)])) {
      const b = document.createElement("button"); b.textContent = "Partager";
      b.onclick = () => navigator.share({ files: [fichier(c)] }).then(() => marquer([c])).catch(() => {});
      li.append(b);
    }
    if (!c.enregistre) {                    // téléchargé à la main : rangé dans B-roll final ? on le dit soi-même
      const b = document.createElement("button"); b.className = "range"; b.textContent = "Rangé ✓"; b.title = "Ce clip est dans DaVinci Resolve Media › B-roll final";
      b.onclick = () => marquer([c]);
      li.append(b);
    }
    ul.append(li);
  }
}

$("#liberer").onclick = async () => {
  const faites = videos.filter((x) => x.statut && x.coupe !== "attente" && x.coupe !== "encours");
  const garde = nouveaux().filter((c) => faites.some((x) => x.id === c.videoId)).length;
  if (!faites.length) return;
  const pasMontes = clips.filter((c) => c.enregistre && !c.envoye && faites.some((x) => x.id === c.videoId)).length;
  if (!confirm(`Supprimer de l'éditeur ${pl(faites.length, "vidéo")} déjà traitée${faites.length > 1 ? "s" : ""} et leurs clips déjà enregistrés ?`
    + (garde ? `\n(${pl(garde, "clip")} pas encore enregistré${garde > 1 ? "s sont gardés" : " est gardé"}.)` : "")
    + (pasMontes ? `\n\n⚠️ ${pl(pasMontes, "clip")} enregistré${pasMontes > 1 ? "s n'ont" : " n'a"} pas encore été envoyé${pasMontes > 1 ? "s" : ""} au Montage. Touche d'abord « Monter → » : après, il faudrait réexporter le .drp pour ${pasMontes > 1 ? "les" : "le"} retrouver.` : ""))) return;
  for (const x of faites) {
    const restants = clips.filter((c) => c.videoId === x.id && !c.enregistre);
    for (const c of clips.filter((c) => c.videoId === x.id && c.enregistre)) { await db.del("clips", c.key); if (c.url) URL.revokeObjectURL(c.url); }
    clips = clips.filter((c) => c.videoId !== x.id || !c.enregistre);
    if (restants.length) continue; // on garde la source tant que ses clips ne sont pas enregistrés
    await db.del("videos", x.id);
    if (urls.has(x.id)) { URL.revokeObjectURL(urls.get(x.id)); urls.delete(x.id); }
    videos = videos.filter((y) => y !== x);
    if (cur === x) cur = null;
  }
  exposer();
  if (!cur) { const p = videos.find((y) => !y.statut); p ? ouvrir(p) : afficherFini(); } else dessinerListe();
  toast("Espace libéré");
};

// ---------------------------------------------------------------- réception des vidéos
let demarre; const pret = new Promise((ok) => { demarre = ok; });   // la liste enregistrée est relue
async function recevoir({ id, author, title, blob }) {
  await pret;
  id = String(id || "import_" + Date.now());
  let x = videos.find((y) => y.id === id);
  if (x && !(await lisible(x))) {              // fichier perdu : la vidéo renvoyée le remplace, clips et tags gardés
    x.blob = blob; x.bande = null;
    if (urls.has(x.id)) { URL.revokeObjectURL(urls.get(x.id)); urls.delete(x.id); }
    if (x.coupe === "erreur") x.coupe = "attente";
    await db.put("videos", x);
    if (!cur || cur === x) ouvrir(x);
    toast(`${nomCourt(x)} : vidéo récupérée ✓`); lancerFile();
    return x;
  }
  if (x) { if (!cur) ouvrir(x); toast(`${nomCourt(x)} est déjà dans la liste`); return x; }
  x = { id, nom: title || `${author || "tiktok"}_${id}.mp4`, author: author || "", blob, ajout: Date.now(), statut: "", segments: [], son: false, coupe: "", bande: null,
    tags: [...sujet], sujet: sujet.join(" ") };
  videos.push(x);
  exposer();
  await db.put("videos", x);
  if (!cur) ouvrir(x); else { dessinerListe(); toast(`Nouvelle vidéo : ${nomCourt(x)}`, 1600); }
  return x;
}

window.addEventListener("message", (e) => {
  const d = e.data;
  if (!d || typeof d !== "object" || typeof d.type !== "string" || !d.type.startsWith("tkb-")) return;
  if (!isAllowedOrigin(e.origin)) return;
  const reply = (msg) => { try { e.source && e.source.postMessage(msg, e.origin); } catch {} };
  if (d.type === "tkb-ping") reply({ type: "tkb-ready" });
  else if (d.type === "tkb-status") {
    const t = String(d.text || ""), st = $("#status");
    st.textContent = t;
    if (!/\d\s*%/.test(t)) toast(t, /⚠️/.test(t) ? 9000 : 2500);      // les « … 37 % » restent dans la ligne d'état
    clearTimeout(st._t); if (/✓/.test(t)) st._t = setTimeout(() => { if (st.textContent === t) st.textContent = ""; }, 8000);
  }
  else if (d.type === "tkb-video") {
    const blob = d.buffer instanceof Blob ? d.buffer : new Blob([d.buffer], { type: "video/mp4" });
    if (!blob.size) return;
    recevoir({ id: d.id, author: d.author, title: d.title, blob }).then(() => reply({ type: "tkb-ack", id: d.id }));
  }
});

$("#file").addEventListener("change", async (e) => {
  for (const f of e.target.files) await recevoir({ id: safe(f.name.replace(/\.[^.]+$/, "")) + "_" + f.size, title: f.name, blob: f });
  e.target.value = ""; fermerListe();
});

// ---------------------------------------------------------------- un seul onglet éditeur
// Chaque « Découper » ouvre un nouvel onglet (pour qu'il passe au premier plan sur iPad).
// Le nouvel onglet prévient les anciens, qui s'arrêtent et se ferment : tout est déjà dans IndexedDB.
let remplace = false;
try {
  const bc = new BroadcastChannel("tkb-broll");
  bc.onmessage = (e) => {
    if (!e.data || e.data.type !== "nouvel-editeur" || remplace) return;
    remplace = true;
    v.pause();
    document.body.innerHTML = `<div style="position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;text-align:center;background:#121316;color:#eef0f4;font:17px -apple-system,system-ui,sans-serif"><div style="font-size:48px">↗️</div><b>L'éditeur est ouvert dans un autre onglet.</b><span style="color:#959ba7">Tu peux fermer celui-ci.</span></div>`;
    try { window.close(); } catch {}
  };
  bc.postMessage({ type: "nouvel-editeur", t: Date.now() });
} catch {}

// ---------------------------------------------------------------- démarrage
function exposer() { window.__tkb = { get videos() { return videos; }, get clips() { return clips; }, get cur() { return cur; } }; }
(async () => {
  const [vs, cs] = await Promise.all([db.all("videos"), db.all("clips")]);
  for (const x of vs.sort((a, b) => a.ajout - b.ajout)) if (!videos.some((y) => y.id === x.id)) videos.push(x);
  for (const c of cs) if (videos.some((x) => x.id === c.videoId)) clips.push(c);
  clips.sort((a, b) => (a.videoId === b.videoId ? a.n - b.n : 0));
  exposer();
  demarre();
  if (!cur) { const p = videos.find((x) => !x.statut); p ? ouvrir(p) : afficherFini(); }
  if (videos.some((x) => x.coupe === "attente" || x.coupe === "encours")) lancerFile();
  window.__tkbReady = true;
})();
