# TikTok B-roll

Ce dépôt sert à sélectionner des vidéos TikTok, à les découper et à enregistrer les morceaux **directement sur l'iPad**, sans serveur.

- Installation : https://nimpetperso-stack.github.io/tiktok-broll/
- Userscript : https://nimpetperso-stack.github.io/tiktok-broll/tiktok-broll.user.js
- Éditeur : https://nimpetperso-stack.github.io/tiktok-broll/editor.html

La découpe se fait dans le navigateur avec [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) (MIT, core LGPL/GPL), en `-c copy`, donc sans ré-encodage.
Le code source et les tests se trouvent dans le dépôt privé `tiktok-broll-api` (dossier `site/`).
