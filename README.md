# TikTok B-roll

Ce dépôt sert à sélectionner des vidéos TikTok, à les découper et à enregistrer les morceaux **directement sur l'iPad**, sans serveur.

- Installation : https://nimpetperso-stack.github.io/tiktok-broll/
- Userscript : https://nimpetperso-stack.github.io/tiktok-broll/tiktok-broll.user.js
- Éditeur : https://nimpetperso-stack.github.io/tiktok-broll/editor.html
- Classer ma bibliothèque (tags des B-roll, pour le montage automatique de voix-off) : https://nimpetperso-stack.github.io/tiktok-broll/classer.html

Tags : dans l'éditeur, les tags d'une vidéo sont mis en tête du nom de ses clips (`brochet-balam__auteur_id_clip01.mp4`). Pour les B-roll déjà faits, « Classer » exporte `tags-broll.json` sans renommer les fichiers.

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
