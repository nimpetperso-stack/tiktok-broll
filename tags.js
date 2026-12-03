// Tags des B-roll : partagés par l'éditeur (nom des clips) et l'écran « Classer ma bibliothèque ».
// Un clip tagué s'appelle   brochet-balam-attaque__auteur_id_clip01.mp4
// (les tags voyagent avec le fichier jusque dans DaVinci, puis dans l'export .drp lu par voix-off).

export const VOCAB_DEFAUT = [
  "brochet", "perche", "sandre", "blackbass", "silure", "truite", "chevesne", "aspe",
  "balam", "vnm", "shad", "swimbait", "jerkbait", "spinnerbait", "crankbait", "cuillere", "texas", "dropshot", "leurre",
  "attaque", "touche", "combat", "epuisette", "prise", "lancer", "animation", "relache", "suivi",
  "bateau", "floattube", "bord", "canal", "lac", "riviere", "nuit", "materiel", "moulinet", "canne", "montage",
  "lifestyle", "illustration",
];

// Tags rangés par famille, pour l'écran « Classer » (gros boutons)
export const GROUPES = [
  ["Poisson", ["brochet", "perche", "sandre", "blackbass", "silure", "truite", "chevesne", "aspe"]],
  ["Style", ["lifestyle", "illustration", "materiel", "moulinet", "canne", "montage"]],
  ["Leurre", ["balam", "vnm", "shad", "swimbait", "jerkbait", "spinnerbait", "crankbait", "cuillere", "texas", "dropshot", "leurre"]],
  ["Moment", ["attaque", "touche", "combat", "epuisette", "prise", "lancer", "animation", "relache", "suivi"]],
  ["Lieu", ["bateau", "floattube", "bord", "canal", "lac", "riviere", "nuit"]],
];

export const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9]+/g, "");   // un tag = un mot (le tiret sépare les tags dans les noms)

// « Brochet, Balam  attaque » -> ["brochet","balam","attaque"]
export const parseTags = (txt) => [...new Set(String(txt || "").split(/[\s,;#/]+/).map(norm).filter(Boolean))];

// Préfixe de nom de fichier (40 caractères max pour garder des noms lisibles dans DaVinci)
export function prefixe(tags) {
  let out = "";
  for (const t of tags) { const n = out ? out + "-" + t : t; if (n.length > 40) break; out = n; }
  return out ? out + "__" : "";
}

// Nom de fichier -> { source, tags } ; source = vidéo d'origine (les clipNN d'une même vidéo la partagent)
// (« clip02 2.mp4 » = copie faite par l'app Fichiers : même clip que « clip02.mp4 »)
export function lireNom(nom) {
  const base = String(nom).replace(/\.[^.]+$/, "").replace(/ \d+$/, "");
  const m = base.match(/^(?:([a-z0-9-]+)__)?(.+?)(?:_clip\d+)?$/i);
  return { source: m ? m[2] : base, tags: m && m[1] ? m[1].split("-").filter(Boolean) : [] };
}

// Vocabulaire : tags par défaut + ceux déjà utilisés (les plus récents d'abord)
const KEY = "tkb-vocab";
export function vocab() {
  let v = [];
  try { v = JSON.parse(localStorage.getItem(KEY) || "[]"); } catch {}
  return [...new Set([...v, ...VOCAB_DEFAUT])];
}
export function retenir(tags) {
  const v = [...new Set([...tags, ...vocab().filter((t) => !VOCAB_DEFAUT.includes(t) || tags.includes(t))])].slice(0, 80);
  try { localStorage.setItem(KEY, JSON.stringify(v)); } catch {}
}
