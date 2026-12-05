# TikTok B-roll

Ce dépôt sert à sélectionner des vidéos TikTok, à les découper et à enregistrer les morceaux **directement sur l'iPad**, sans serveur.

- Installation : https://nimpetperso-stack.github.io/tiktok-broll/
- Userscript : https://nimpetperso-stack.github.io/tiktok-broll/tiktok-broll.user.js
- Éditeur : https://nimpetperso-stack.github.io/tiktok-broll/editor.html
- Classer et monter : dans le Studio Voix Off, https://voix-off-red.vercel.app/classer.html (l'ancienne adresse `classer.html` d'ici y renvoie avec les tags déjà posés).

Après la découpe : « Enregistrer les clips » dans Fichiers › Sur mon iPad › DaVinci Resolve › DaVinci Resolve Media › B-roll final, puis « Monter avec ces clips → » : le Studio s'ouvre dans un nouvel onglet (l'éditeur continue ses découpes) avec les clips, leurs tags et le sujet du jour (adresse `#tkb=…`), sans réexporter le `.drp`. L'éditeur prévient s'il reste des clips en découpe ou pas encore enregistrés. Un clip téléchargé à la main n'est compté enregistré qu'après « Rangé ✓ ». À la découpe, ffmpeg fait aussi une petite image de chaque clip (144×256) : le Studio la demande à l'éditeur qui l'a ouvert (`postMessage`, origine vérifiée) et la montre sur la planche du Montage.

**Sujet du jour** (en haut de l'éditeur, ex. `balam`) : ajouté aux tags de chaque vidéo reçue, gardé jusqu'à ce qu'on le change ; il devient le thème du Montage et ses clips y passent devant. « = précédente » reprend les tags de la dernière vidéo validée. Les pastilles sont rangées par famille (Poisson, Leurre, Moment, Lieu, Style, Mes tags) et ne bougent plus.

Tags : dans l'éditeur, les tags d'une vidéo sont mis en tête du nom de ses clips (`brochet-balam__auteur_id_clip01.mp4`). Pour les B-roll déjà faits, on les tague dans « Mes B-roll » du Studio.

La découpe se fait dans le navigateur avec [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) (MIT, core LGPL/GPL), en `-c copy`, donc sans ré-encodage.
Le code source et les tests se trouvent dans le dépôt privé `tiktok-broll-api` (dossier `site/`).

## Installation sur iPad

Suis la page d'installation : https://nimpetperso-stack.github.io/tiktok-broll/
Le réglage important : **Réglages → Apps → Safari → Extensions → Userscripts → « Autres sites web » : Autoriser**, et l'interrupteur en haut à droite du menu `</>` allumé.

## Traduction Webtoon FR (dossier `webtoon/`)

Userscript qui traduit les bulles des webtoons anglais en français sur l'iPad, sans PC :
- Installation : https://nimpetperso-stack.github.io/tiktok-broll/webtoon/
- `moteur.html` / `moteur.js` : page chargée en iframe cachée. Lecture du texte avec PaddleOCR (modèles `@gutenye/ocr-models`, onnxruntime-web, chargés depuis jsDelivr), puis traduction du texte seul par Google Traduction (point d'accès public, sans clé).
- `mots-anglais.txt` : liste SCOWL (voir `mots-anglais-LICENCE.txt`) pour recoller les espaces perdus par l'OCR.
