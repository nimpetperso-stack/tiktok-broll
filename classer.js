// Classer ma bibliothèque B-roll : une vignette par vidéo source, des tags, export tags-broll.json.
// Tout se passe sur l'iPad (aucun envoi). Les tags déjà présents dans les noms de fichiers sont repris.
import { parseTags, vocab, retenir, lireNom, GROUPES } from "./tags.js";

const $ = (s) => document.querySelector(s);
const KEY = "tkb-classement";            // { source: [tags] } — gardé entre deux visites
let classement = {};
try { classement = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch {}
const sauver = () => { try { localStorage.setItem(KEY, JSON.stringify(classement)); } catch {} };

let groupes = [];                         // [{ num, source, fichiers: [File], vig: dataURL|null }]
let filtre = "tous";

function toast(t, ms = 2200) { const e = $("#toast"); e.textContent = t; e.classList.add("vis"); clearTimeout(e._t); e._t = setTimeout(() => e.classList.remove("vis"), ms); }
const pl = (n, m) => `${n} ${m}${n > 1 ? "s" : ""}`;

// ---------------------------------------------------------------- fichiers -> groupes par vidéo source
$("#fichiers").onchange = async (e) => {
  const files = [...e.target.files].filter((f) => /\.(mp4|mov|m4v)$/i.test(f.name));
  if (!files.length) return;
  const map = new Map(groupes.map((g) => [g.source, g]));
  for (const f of files) {
    const { source, tags } = lireNom(f.name);
    if (!map.has(source)) map.set(source, { source, fichiers: [], vig: null });
    const g = map.get(source);
    if (!g.fichiers.some((x) => x.name === f.name)) g.fichiers.push(f);
    if (tags.length && !(classement[source] || []).length) classement[source] = tags;   // tags déjà dans le nom
  }
  groupes = [...map.values()].sort((a, b) => a.source.localeCompare(b.source));
  groupes.forEach((g, i) => { g.num = i + 1; g.fichiers.sort((a, b) => a.name.localeCompare(b.name)); });
  sauver(); dessiner();
  toast(`${pl(files.length, "clip")} · ${pl(groupes.length, "vidéo source")}`);
  // directement en grand, sur la première vidéo pas encore classée
  const i = groupes.findIndex((g) => !(classement[g.source] || []).length);
  ouvrir(i < 0 ? 0 : i);
};

// Vignette : image à ~1 s du premier clip (ou au milieu s'il est court)
function vignette(file) {
  return new Promise((ok) => {
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto";
    const url = URL.createObjectURL(file);
    let fini = false;
    const fin = (r) => { if (fini) return; fini = true; URL.revokeObjectURL(url); v.removeAttribute("src"); v.load(); ok(r); };
    v.onloadedmetadata = () => { v.currentTime = Math.min(1, (v.duration || 2) / 2); };
    v.onseeked = () => {
      try {
        const c = document.createElement("canvas"); c.width = 180; c.height = 320;
        const g = c.getContext("2d"), r = Math.max(c.width / v.videoWidth, c.height / v.videoHeight);
        const w = v.videoWidth * r, h = v.videoHeight * r;
        g.drawImage(v, (c.width - w) / 2, (c.height - h) / 2, w, h);
        fin(c.toDataURL("image/jpeg", 0.72));
      } catch { fin(null); }
    };
    v.onerror = () => fin(null);
    setTimeout(() => fin(null), 8000);
    v.src = url;
  });
}
let vigEnCours = null;
function vignettes() { return vigEnCours || (vigEnCours = vignettesTout().finally(() => { vigEnCours = null; })); }
async function vignettesTout() {
  let n = 0;
  for (const g of groupes) {
    if (g.vig) continue;
    g.vig = await vignette(g.fichiers[0]);
    n++;
    const img = document.querySelector(`[data-src="${CSS.escape(g.source)}"] img`);
    if (img && g.vig) img.src = g.vig;
    $("#etat").textContent = `Vignettes : ${n} / ${groupes.length}`;
  }
  majEtat();
}

// ---------------------------------------------------------------- affichage
function majEtat() {
  const faits = groupes.filter((g) => (classement[g.source] || []).length).length;
  const clips = groupes.reduce((a, g) => a + g.fichiers.length, 0);
  $("#etat").textContent = groupes.length ? `${faits} / ${groupes.length} vidéos classées · ${pl(clips, "clip")}` : "";
  $("#exporter").disabled = !faits;
  $("#planche").disabled = !groupes.length;
  $("#reprendre").disabled = !groupes.length;
}
function dessiner() {
  const box = $("#grille"); box.innerHTML = "";
  const voc = vocab().slice(0, 18);
  for (const g of groupes) {
    const tags = classement[g.source] || [];
    if (filtre === "aclasser" && tags.length) continue;
    const c = document.createElement("div"); c.className = "carte" + (tags.length ? " ok" : ""); c.dataset.src = g.source;
    c.innerHTML = `<div class="vig"><img alt=""><span class="num">${g.num}</span><span class="nb">${pl(g.fichiers.length, "clip")}</span></div>
      <div class="corps"><div class="src"></div><input type="text" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="brochet balam attaque…"><div class="chips"></div></div>`;
    if (g.vig) c.querySelector("img").src = g.vig;
    c.querySelector(".src").textContent = g.source;
    const inp = c.querySelector("input"); inp.value = tags.join(" ");
    const maj = (t) => {
      classement[g.source] = t; retenir(t); sauver();
      inp.value = t.join(" "); c.classList.toggle("ok", !!t.length);
      c.querySelectorAll(".chips button").forEach((b) => b.classList.toggle("on", t.includes(b.textContent)));
      majEtat();
    };
    inp.onchange = () => maj(parseTags(inp.value));
    for (const w of voc) {
      const b = document.createElement("button"); b.type = "button"; b.textContent = w; b.classList.toggle("on", tags.includes(w));
      b.onclick = () => { const t = classement[g.source] || []; maj(t.includes(w) ? t.filter((x) => x !== w) : [...t, w]); };
      c.querySelector(".chips").append(b);
    }
    box.append(c);
  }
  majEtat();
}
document.querySelectorAll("#filtre button").forEach((b) => b.onclick = () => {
  filtre = b.dataset.f; document.querySelectorAll("#filtre button").forEach((x) => x.classList.toggle("on", x === b)); dessiner();
});

// ---------------------------------------------------------------- export / import
function telecharger(blob, nom) {
  const f = new File([blob], nom, { type: blob.type });
  try { if (navigator.canShare && navigator.canShare({ files: [f] })) return navigator.share({ files: [f] }).catch(() => {}); } catch {}
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = nom; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function exporter() {
  const sources = {}, fichiers = {};
  for (const [s, t] of Object.entries(classement)) if (t && t.length) sources[s] = t;
  for (const g of groupes) for (const f of g.fichiers) if (sources[g.source]) fichiers[f.name] = sources[g.source];
  const json = JSON.stringify({ version: 1, date: new Date().toISOString(), sources, fichiers }, null, 1);
  telecharger(new Blob([json], { type: "application/json" }), "tags-broll.json");
}
$("#exporter").onclick = exporter;
$("#importer").onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    for (const [s, t] of Object.entries(j.sources || {})) classement[s] = parseTags(Array.isArray(t) ? t.join(" ") : t);
    for (const [n, t] of Object.entries(j.fichiers || {})) { const { source } = lireNom(n); if (!(classement[source] || []).length) classement[source] = parseTags(Array.isArray(t) ? t.join(" ") : t); }
    sauver(); dessiner(); toast("Tags importés ✓");
  } catch { toast("Fichier .json illisible"); }
  e.target.value = "";
};

// ---------------------------------------------------------------- planche pour Claude (vignettes numérotées)
$("#planche").onclick = async () => {
  const COLS = 8, ROWS = 8, W = 150, H = 266, LBL = 26, PAR = COLS * ROWS;
  toast("Préparation des vignettes…");
  await vignettes();
  const liste = groupes.filter((g) => g.vig);
  if (!liste.length) return toast("Vignettes impossibles à créer");
  for (let p = 0; p * PAR < liste.length; p++) {
    const part = liste.slice(p * PAR, (p + 1) * PAR), rows = Math.ceil(part.length / COLS);
    const c = document.createElement("canvas"); c.width = COLS * W; c.height = rows * (H + LBL);
    const g = c.getContext("2d"); g.fillStyle = "#111"; g.fillRect(0, 0, c.width, c.height);
    for (let i = 0; i < part.length; i++) {
      const x = (i % COLS) * W, y = Math.floor(i / COLS) * (H + LBL);
      const img = await new Promise((ok) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => ok(null); im.src = part[i].vig; });
      if (img) g.drawImage(img, x + 2, y + 2, W - 4, H - 4);
      g.fillStyle = "#ff6a3d"; g.fillRect(x + 4, y + 4, 44, 26);
      g.fillStyle = "#fff"; g.font = "bold 18px -apple-system, sans-serif"; g.fillText(String(part[i].num), x + 8, y + 24);
      g.fillStyle = "#bbb"; g.font = "12px -apple-system, sans-serif"; g.fillText(part[i].source.slice(0, 22), x + 4, y + H + 17);
    }
    const blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.8));
    await telecharger(blob, `planche-broll-${p + 1}.jpg`);
  }
  toast("Envoie la ou les planches à Claude : il proposera les tags par numéro");
};

// ---------------------------------------------------------------- propositions de Claude : « 12: brochet balam » ou JSON
$("#collerBtn").onclick = () => { const b = $("#coller"); b.style.display = b.style.display === "block" ? "none" : "block"; };
$("#appliquer").onclick = () => {
  const txt = $("#collerTxt").value.trim(); if (!txt) return;
  let n = 0;
  const appli = (cle, t) => {
    const g = /^\d+$/.test(String(cle)) ? groupes.find((x) => x.num === +cle) : groupes.find((x) => x.source === cle) || { source: cle };
    if (!g) return;
    classement[g.source] = parseTags(Array.isArray(t) ? t.join(" ") : t); n++;
  };
  try { const j = JSON.parse(txt); for (const [k, t] of Object.entries(j.sources || j)) appli(k, t); }
  catch { for (const l of txt.split(/\n/)) { const m = l.match(/^\s*#?(\d+|[\w.-]+)\s*[:=\-–]\s*(.+)$/); if (m) appli(m[1], m[2]); } }
  retenir([...new Set(Object.values(classement).flat())]);
  sauver(); dessiner(); toast(`${pl(n, "vidéo")} classée${n > 1 ? "s" : ""}`);
};

// ---------------------------------------------------------------- mode rapide : une vidéo en grand, gros boutons
let cur = -1, clipIdx = 0, url = null, dernier = [];
const R = (q) => document.querySelector("#rapide " + q);

const tagsDe = (g) => classement[g.source] || [];
function poser(t) {
  classement[groupes[cur].source] = t; sauver();
  dessinerTags();
}
function boutonsTags() {
  const box = R("#rGroupes"); box.innerHTML = "";
  const connus = new Set(GROUPES.flatMap(([, l]) => l));
  const perso = [...new Set([...vocab(), ...Object.values(classement).flat()])].filter((t) => !connus.has(t)).slice(0, 20);
  for (const [nom, liste] of perso.length ? [["Mes tags", perso], ...GROUPES] : GROUPES) {
    const d = document.createElement("div"); d.className = "rg";
    d.innerHTML = `<h3>${nom}</h3><div></div>`;
    for (const t of liste) {
      const b = document.createElement("button"); b.type = "button"; b.textContent = t; b.dataset.t = t;
      b.onclick = () => { const s = tagsDe(groupes[cur]); poser(s.includes(t) ? s.filter((x) => x !== t) : [...s, t]); };
      d.lastElementChild.append(b);
    }
    box.append(d);
  }
}
function dessinerTags() {
  const t = tagsDe(groupes[cur]);
  if (t.some((x) => !R(`#rGroupes button[data-t="${CSS.escape(x)}"]`))) boutonsTags();   // tag tapé à la main : il rejoint « Mes tags »
  for (const b of R("#rGroupes").querySelectorAll("button")) b.classList.toggle("on", t.includes(b.dataset.t));
  R("#rMeme").disabled = !dernier.length;
  R("#rMeme").textContent = dernier.length ? "= " + dernier.slice(0, 3).join(" ") : "Comme la précédente";
  const faits = groupes.filter((g) => tagsDe(g).length).length;
  R(".rprog b").style.width = (100 * faits / Math.max(1, groupes.length)) + "%";
  R("#rExport").textContent = `Exporter (${faits})`;
}
function montrerClip() {
  const g = groupes[cur], n = g.fichiers.length, f = g.fichiers[clipIdx % n];
  if (url) URL.revokeObjectURL(url);
  url = URL.createObjectURL(f);
  const v = R("#rVideo"); v.src = url; v.play().catch(() => {});
  R("#rClip").textContent = n > 1 ? `clip ${clipIdx % n + 1} / ${n} · touche la vidéo pour le suivant` : "1 clip";
}
function ouvrir(i) {
  if (!groupes.length) return;
  cur = Math.max(0, Math.min(groupes.length - 1, i)); clipIdx = 0;
  $("#rapide").hidden = false; R("#rFin").hidden = true;
  document.body.style.overflow = "hidden";
  if (!R("#rGroupes").children.length) boutonsTags();
  R("#rNum").textContent = `${cur + 1} / ${groupes.length}`;
  R("#rSrc").textContent = groupes[cur].source;
  R("#rAutre").value = "";
  R(".rtags").scrollTop = 0;
  montrerClip(); dessinerTags();
}
// suivante à classer (en repartant du début si besoin) ; « Passer » va simplement à la suivante
function suivante(aClasser) {
  for (let k = 1; k <= groupes.length; k++) {
    const j = cur + k;
    if (!aClasser && j >= groupes.length) break;
    if (!aClasser || !tagsDe(groupes[j % groupes.length]).length) return ouvrir(j % groupes.length);
  }
  fin();
}
function fin() {
  const faits = groupes.filter((g) => tagsDe(g).length).length;
  R("#rVideo").pause();
  R("#rFin").hidden = false;
  R("#rFinTxt").textContent = `${faits} / ${groupes.length} vidéos classées. Exporte le fichier, puis charge-le dans voix-off (étape Montage).`;
}
function fermer() {
  $("#rapide").hidden = true; document.body.style.overflow = "";
  const v = R("#rVideo"); v.pause(); v.removeAttribute("src"); v.load();
  if (url) { URL.revokeObjectURL(url); url = null; }
  dessiner(); vignettes();
}
R("#rOk").onclick = () => {
  const t = tagsDe(groupes[cur]);
  if (!t.length) return toast("Touche au moins un tag, ou « Passer »");
  dernier = t; retenir(t); suivante(true);
};
R("#rPasser").onclick = () => suivante(false);
R("#rPrec").onclick = () => ouvrir(cur - 1);
R("#rMeme").onclick = () => { if (!dernier.length) return; poser([...dernier]); retenir(dernier); suivante(true); };
R("#rVideo").onclick = () => { clipIdx++; montrerClip(); };
R("#rFermer").onclick = fermer;
R("#rExport").onclick = exporter;
R("#rFinExport").onclick = exporter;
R("#rFinVoir").onclick = () => ouvrir(0);
R("#rAutre").onkeydown = (e) => {
  e.stopPropagation();
  if (e.key !== "Enter") return;
  const t = parseTags(R("#rAutre").value); if (!t.length) return;
  retenir(t); poser([...new Set([...tagsDe(groupes[cur]), ...t])]); R("#rAutre").value = ""; R("#rAutre").blur();
};
document.addEventListener("keydown", (e) => {
  if ($("#rapide").hidden || e.target.tagName === "INPUT") return;
  if (e.key === "Enter") { e.preventDefault(); R("#rOk").click(); }
  else if (e.key === "ArrowRight") R("#rPasser").click();
  else if (e.key === "ArrowLeft") R("#rPrec").click();
});
$("#reprendre").onclick = () => { const i = groupes.findIndex((g) => !tagsDe(g).length); ouvrir(i < 0 ? 0 : i); };

dessiner();
