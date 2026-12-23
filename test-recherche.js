// Page de test de recherche.user.js : lance 2 recherches, reçoit les vidéos, écrit un bilan à copier.
const $ = (s) => document.querySelector(s), TIKTOK = /^https:\/\/(www|m)\.tiktok\.com$/;
const ID = "test";
const recu = [];
const canal = "BroadcastChannel" in window ? new BroadcastChannel("vo-test-recherche") : null;
const b64 = (o) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const recherches = () => [$("#q1").value, $("#q2").value].map((x) => x.trim()).filter(Boolean);
const adresse = () => { const q = recherches(); return "https://www.tiktok.com/search/video?q=" + encodeURIComponent(q[0] || "") + "#vo=" + b64({ id: ID, retour: location.origin + location.pathname, q, n: 2 }); };
const el = (t, txt, cl) => { const e = document.createElement(t); if (txt) e.textContent = txt; if (cl) e.className = cl; return e; };

$("#go").onclick = () => {
  if (!recherches().length) { $("#etat").textContent = "Écris au moins une recherche."; return; }
  recu.length = 0; $("#vids").textContent = ""; $("#fin").hidden = true; $("#s3").hidden = true;
  const w = window.open(adresse(), "_blank");                      // garde le lien avec cette page (pas de noopener)
  $("#etat").textContent = w ? "TikTok est ouvert. J'attends les vidéos…" : "Safari a bloqué la fenêtre : autorise les pop-ups pour ce site, puis réessaie.";
};
$("#copie").onclick = async () => {
  const a = adresse();
  try { await navigator.clipboard.writeText(a); } catch { prompt("Copie cette adresse :", a); }
  $("#aide").hidden = false;
};

const boites = new Map();
function boite(q) {
  if (!boites.has(q) || !boites.get(q).isConnected) {
    const g = el("div", "", "vids"); $("#vids").append(el("h2", "« " + q + " »"), g); boites.set(q, g);
  }
  return boites.get(q);
}
const mo = (n) => (n / 1e6).toFixed(1).replace(".", ",") + " Mo";
function montrer(q, v, buffer) {
  $("#s3").hidden = false;
  const d = el("div"), vid = el("video"), lu = { id: v.id, lecture: "pas lue" };
  Object.assign(vid, { muted: true, loop: true, playsInline: true, controls: true, src: URL.createObjectURL(new Blob([buffer], { type: "video/mp4" })) });
  vid.onloadeddata = () => { lu.lecture = `ok ${vid.videoWidth}x${vid.videoHeight} ${vid.duration.toFixed(1)} s`; vid.play().catch(() => {}); };
  vid.onerror = () => { lu.lecture = "illisible"; };
  recu.push(lu);
  d.append(vid, el("small", `@${v.auteur} · ${Math.round(v.duree || 0)} s · ${mo(buffer.byteLength)}`));
  boite(q).append(d);
}

function ecrire(b) {
  const s = (ms) => (ms / 1000).toFixed(1) + " s", L = [];
  L.push("BILAN TEST RECHERCHE", `chemin : ${b.chemin} · total ${s(b.total)} · onglet caché ${s(b.cache || 0)} · extension ${b.extension ? "oui" : "NON"}`);
  for (const r of b.res) {
    L.push("", `« ${r.q} » : ${r.liens.length} résultats en ${s(r.ms)}${r.verif ? " · vérification demandée" : ""}${r.pb ? " · " + r.pb : ""}`);
    if (r.page) L.push(`  page : ${r.page.titre} | ${r.page.adresse} | ${r.page.liens} liens | ${r.page.texte}`);
    r.liens.slice(0, 5).forEach((l, i) => L.push(`  ${i + 1}. @${l.auteur} ${l.id} ${l.legende.slice(0, 70)}`));
    for (const v of r.videos || []) {
      const x = recu.find((y) => y.id === v.id);
      L.push(`  -> ${v.id} : ${v.pb ? "RATÉ, " + v.pb : `${mo(v.poids)}, voie ${v.voie}, ${s(v.ms)}, ${v.vues} vues, lecture ${x ? x.lecture : "non reçue"}`}`);
    }
  }
  L.push("", "iPad : " + navigator.userAgent);
  $("#texte").textContent = L.join("\n");
}
function fini(b, ailleurs) {
  const ok = b.res.reduce((n, r) => n + (r.videos || []).filter((v) => !v.pb).length, 0);
  $("#s3").hidden = false; $("#fin").hidden = false;
  $("#etat").textContent = ailleurs ? `${ok} vidéos arrivées dans l'autre onglet.` : ok ? `✓ ${ok} vidéos ramenées. Regarde-les, puis copie le bilan.` : "Aucune vidéo ramenée. Copie quand même le bilan : il dit ce qui bloque.";
  const z = $("#liens"); z.textContent = "";
  b.res.forEach((r, i) => { const a = el("a", r.q); a.href = "https://www.tiktok.com/search/video?q=" + encodeURIComponent(r.q); a.target = "_blank"; a.rel = "noopener"; if (i) z.append(", "); z.append(a); });
  ecrire(b);
  if (!ailleurs) setTimeout(() => ecrire(b), 2500);                 // le temps que les vidéos se lisent
  if (!ailleurs) for (const r of b.res) for (const v of r.videos || []) if (v.pb) boite(r.q).append(el("div", `@${v.auteur} : ${v.pb}`, "pb"));
}

addEventListener("message", (e) => {
  if (!TIKTOK.test(e.origin) || !e.data || e.data.id !== ID) return;
  const d = e.data;
  if (d.type === "vo-bonjour" && e.source) e.source.postMessage({ type: "vo-pret-recherche", id: ID }, e.origin);
  else if (d.type === "vo-video" && d.buffer instanceof ArrayBuffer) montrer(d.q, d.video, d.buffer);
  else if (d.type === "vo-fin") { fini(d.bilan); if (canal) canal.postMessage(d.bilan); }
});
if (canal) canal.onmessage = (e) => { if (!recu.length) fini(e.data, true); };

$("#bilan").onclick = async () => {
  try { await navigator.clipboard.writeText($("#texte").textContent); $("#bilan").textContent = "✓ Copié : colle-le dans la conversation"; }
  catch { const r = document.createRange(); r.selectNodeContents($("#texte")); getSelection().removeAllRanges(); getSelection().addRange(r); $("#bilan").textContent = "Sélectionné : touche Copier"; }
};
