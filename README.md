# MuseOCR

MuseOCR transforme un PDF ou des photos de partition en MusicXML compressé (`.mxl`). Le fichier s’ouvre dans MuseScore pour la correction ou dans Bibi Trumpet pour travailler la partie de trompette. L’onglet YouTube accepte aussi les vidéos qui affichent le conducteur page par page.

## Installation sur Docker avec Caddy

Le Compose utilise le réseau externe `proxy-net` partagé avec Caddy Docker Proxy. Le label `caddy` configure le nom `museocr.billiar.info` et Caddy relaie les requêtes HTTPS vers le port interne 3000 du conteneur via ce réseau. Le DNS doit pointer vers le serveur qui reçoit le trafic pour Caddy.

Lancez ces commandes dans le dossier du projet. La page web MuseOCR est publique. La clé générée dans `.env` protège l’API utilisée par Bibi Trumpet. La commande de création du fichier est à faire une seule fois.

```sh
cp -n .env.example .env
# Ajoutez à .env la valeur produite par openssl dans MUSEOCR_API_KEY.
openssl rand -hex 32
docker compose up -d --build
docker compose logs -f museocr
```

Ouvrez [MuseOCR en HTTPS](https://museocr.billiar.info) après la mise en service de Caddy. La commande `curl -fsS https://museocr.billiar.info/healthz` doit afficher `ok`. Pour arrêter le service, utilisez `docker compose down`.

Dans Dockhand, déployez la branche `main` avec **Build images on deploy**. Compose construit l’image à partir du code récupéré. Laissez **Re-pull images** désactivé pour cette image construite localement.

Le premier démarrage télécharge les outils et construit l’image Linux x86-64. Sur un Mac ARM, Docker l’exécute en émulation. Pour reproduire la configuration sur une autre machine, installez [Docker Desktop sous Windows](https://docs.docker.com/desktop/setup/install/windows-install/) ou [Docker Compose sous Linux](https://docs.docker.com/compose/install/linux/), puis créez le réseau `proxy-net` si nécessaire avec `docker network create proxy-net`.

## Photographier une partition dans Bibi Trumpet

Dans Bibi Trumpet, choisissez **Scanner**, prenez une photo de chaque page et lancez **Convertir et importer**. Saisissez le code configuré dans `MUSEOCR_API_KEY` à la première utilisation de la session. MuseOCR détecte le contour de la feuille lorsqu’il est visible, corrige la perspective, redresse les portées et atténue les ombres. Il crée un PDF temporaire en niveaux de gris ou en noir et blanc, l’envoie à Audiveris, puis renvoie le `.mxl`. Bibi Trumpet importe ce fichier à la fin de la conversion.

Cadrez les quatre coins de la feuille et utilisez un fond contrasté. Si les bords ne sont pas détectés, MuseOCR traite l’image entière et renvoie un avertissement. Vérifiez les rythmes, les altérations, les liaisons et la transposition après la conversion.

## API pour les autres logiciels

`POST /api/v1/convert` attend `Authorization: Bearer <clé>` et un corps `multipart/form-data`. Passez une à six images dans le champ répété `photos`, dans l’ordre des pages, ou un seul fichier dans `pdf`. Les formats photo sont JPEG, PNG, WebP et HEIC/HEIF, jusqu’à 12 Mio et 30 mégapixels par image. Le champ facultatif `mode` vaut `gray` par défaut ou `bw` pour le noir et blanc. Le champ facultatif `name` fournit le nom de la partition sans extension.

```sh
curl --fail-with-body \
  -H "Authorization: Bearer ${MUSEOCR_API_KEY}" \
  -F "photos=@page-1.heic" -F "photos=@page-2.jpg" \
  -F "mode=gray" -F "name=Mon morceau" \
  -o partition.mxl https://museocr.billiar.info/api/v1/convert
```

Une réponse `200` contient le `.mxl` binaire (`application/vnd.recordare.musicxml`). Le nom est dans `Content-Disposition` et les avertissements éventuels dans `X-MuseOCR-Warning` (UTF-8 encodé pour une URL). Les erreurs de l’API sont des objets JSON de la forme `{"error":{"code":"…","message":"…"}}`. Une conversion est traitée à la fois. Si le serveur est occupé, l’API répond `503` avec `Retry-After`. Une conversion peut durer plusieurs minutes, avec un délai maximal de dix minutes.

Pour un appel depuis un navigateur, `BIBI_ORIGINS` contient les origines autorisées, séparées par des virgules. L’origine de production par défaut est `https://billiar.info`. Bibi Trumpet conserve le code dans la session du navigateur après un premier appel réussi. Un autre logiciel peut lire la clé depuis son propre environnement.

## Convertir un PDF depuis la page web

1. Numérisez la partition papier en PDF, de préférence à 300 dpi. Depuis un téléphone, enregistrez le scan en PDF avant de le sélectionner.
2. Dans MuseOCR, utilisez **Choisir un PDF** ou glissez le fichier dans la page. L’onglet **Vidéo YouTube** permet aussi de coller un lien et de lancer la conversion.
3. Cliquez sur **Télécharger le MusicXML (.mxl)**. Relisez le résultat, notamment les rythmes, les altérations, les liaisons et la transposition. Dans MuseScore, vous pouvez corriger la partition puis l’enregistrer en `.mscz`.
4. Cliquez sur **Ouvrir Bibi Trumpet**, puis sur **Importer**. Choisissez le `.mxl` téléchargé ou le `.mscz` corrigé. Pour un conducteur, sélectionnez la partie de trompette après l’import.

Le bouton ouvre l’application. Le transfert se fait en sélectionnant le fichier téléchargé dans Bibi Trumpet. L’import personnel est disponible pendant la séance. Pour mettre une même partition à disposition de plusieurs élèves, communiquez-leur le fichier à importer.

## Comment Sylvain l’a construit

- [`index.html`](index.html) contient l’interface en HTML, CSS et JavaScript. Le navigateur envoie le PDF ou l’URL via `POST /convert`. Le serveur écrit un objet JSON par ligne à mesure que la conversion avance et renvoie le fichier à la fin.
- [`server.ts`](server.ts) est un petit serveur TypeScript lancé avec Bun. Il pilote [Audiveris](https://github.com/Audiveris/audiveris), qui fait la reconnaissance optique de la musique (OMR). Audiveris transcrit d’abord la partition dans un projet de travail `.omr`, puis exporte le MusicXML en ignorant les pages qu’il a marquées invalides.
- Pour YouTube, yt-dlp télécharge la vidéo. FFmpeg repère les changements de page, prend une image au milieu de chaque page fixe, retire les bordures noires lorsqu’il les détecte et découpe les doubles pages. img2pdf rassemble les images en PDF avant la transcription.
- [`Dockerfile`](Dockerfile) assemble le serveur et les outils dans la même image. Le serveur efface son dossier temporaire à la fin de chaque conversion.
- [`scan.py`](scan.py) prépare les photos avec Pillow et OpenCV. img2pdf conserve les pages comme images dans le PDF intermédiaire.

## Limites

- Audiveris peut confondre des symboles ou ignorer une page. Une photo floue ou une vidéo peu nette donne souvent un résultat difficile à exploiter.
- Pour un PDF à plusieurs mouvements, MuseOCR renvoie le premier fichier exporté. Le repérage demande des pages fixes à l’écran et peut échouer avec un défilement continu.
- La conversion se fait pendant la requête, sans file d’attente. Laissez la page ouverte jusqu’au téléchargement. Si YouTube cesse de fonctionner, reconstruisez l’image avec `docker compose build --no-cache`, puis relancez `docker compose up -d`.
- Pour publier une image Docker depuis un dépôt Git, le script `scripts/docker-publish.sh --help` décrit les options et la gestion des versions par étiquette Git.
