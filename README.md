# MuseOCR

MuseOCR transforme un PDF ou des photos de partition en MusicXML compressé (`.mxl`). Le fichier s’ouvre dans MuseScore pour la correction ou dans Bibi Trumpet pour travailler la partie de trompette. L’onglet YouTube accepte aussi les vidéos qui affichent le conducteur page par page.

## Installation sur Docker avec Caddy

Le Compose utilise le réseau externe `proxy-net` partagé avec Caddy Docker Proxy. Le label `caddy` configure le nom `museocr.billiar.info` et Caddy relaie les requêtes HTTPS vers le port interne 3000 du conteneur via ce réseau. Le DNS doit pointer vers le serveur qui reçoit le trafic pour Caddy.

Lancez ces commandes dans le dossier du projet. Le fichier `.env` sert aux réglages facultatifs. Compose monte le dossier `/opt/museocr` du serveur dans le conteneur sous `/data`.

```sh
cp -n .env.example .env
docker compose up -d --build
docker compose logs -f museocr
```

Ouvrez [MuseOCR en HTTPS](https://museocr.billiar.info) après la mise en service de Caddy. La commande `curl -fsS https://museocr.billiar.info/healthz` doit afficher `ok`. Pour arrêter le service, utilisez `docker compose down`.

Dans Dockhand, déployez la branche `main` avec **Build images on deploy**. Compose construit l’image à partir du code récupéré. Laissez **Re-pull images** désactivé pour cette image construite localement.

Le premier démarrage télécharge les outils et construit l’image Linux x86-64. Sur un Mac ARM, Docker l’exécute en émulation. Pour reproduire la configuration sur une autre machine, installez [Docker Desktop sous Windows](https://docs.docker.com/desktop/setup/install/windows-install/) ou [Docker Compose sous Linux](https://docs.docker.com/compose/install/linux/), puis créez le réseau `proxy-net` si nécessaire avec `docker network create proxy-net`.

## Photographier une partition dans Bibi Trumpet

Dans Bibi Trumpet, choisissez **Scanner**, prenez une photo de chaque page et lancez **Convertir et importer**. MuseOCR détecte le contour de la feuille lorsqu’il est visible, corrige la perspective, redresse les portées et atténue les ombres. Il crée un PDF temporaire, l’envoie à Audiveris, puis rend le `.mxl` disponible. Après confirmation de la réception, vous pouvez quitter Bibi Trumpet et reprendre la demande dans **Scanner**.

Cadrez les quatre coins de la feuille et utilisez un fond contrasté. Si les bords ne sont pas détectés, MuseOCR traite l’image entière et renvoie un avertissement. Vérifiez les rythmes, les altérations, les liaisons et la transposition après la conversion.

## API asynchrone

L’API ne demande aucun code. L’identifiant est un UUID aléatoire. Toute personne qui possède cet identifiant peut récupérer le résultat. Gardez-le privé.

| Méthode | Route | Résultat |
| --- | --- | --- |
| POST | `/api/v1/jobs` | `202` après enregistrement des fichiers. Renvoie `id`, `status`, `statusUrl` et `resultUrl`. |
| GET | `/api/v1/jobs/:id` | Statut, étape, détail et progression lorsqu’elle est connue. |
| GET | `/api/v1/jobs/:id/result` | Fichier MusicXML compressé. Renvoie `409` tant que le fichier est indisponible et `404` après expiration. |
| GET | `/api/v1/push` | Clé publique VAPID dans `publicKey`, ou `null` si les notifications sont désactivées. |

Envoyez une à six images dans le champ multipart répété `photos`, dans l’ordre, un fichier `pdf` ou un lien YouTube dans `url`. Les images JPEG, PNG, WebP et HEIC/HEIF sont limitées à 12 Mio et 30 mégapixels chacune. Le champ `mode` vaut `gray` (par défaut) ou `bw`. Le champ facultatif `name` donne le nom du résultat.

```sh
curl --fail-with-body -F "pdf=@partition.pdf" https://museocr.billiar.info/api/v1/jobs
curl --fail-with-body https://museocr.billiar.info/api/v1/jobs/ID
curl --fail-with-body -o partition.mxl https://museocr.billiar.info/api/v1/jobs/ID/result
```

Générez un UUID v4 avec `crypto.randomUUID()` et envoyez-le dans `Idempotency-Key` pour pouvoir retrouver la demande si la réponse au POST est perdue. Renvoyer le même identifiant renvoie la demande déjà enregistrée.

Les statuts `queued`, `processing`, `completed` et `failed` sont accompagnés de l’étape et de son détail. Les étapes comprennent la réception, la préparation, la reconnaissance Audiveris et l’export. Pour YouTube, le téléchargement et l’extraction des pages sont également visibles. Le champ `progress` varie entre 0 et 1 lorsqu’il est connu. Le champ `expiresAt` indique la date de fin de conservation et `error` donne le code et le message d’un échec.

`BIBI_ORIGINS` indique les origines autorisées à lire l’API dans un navigateur. La valeur par défaut est `https://billiar.info`. L’ancienne route synchrone `POST /api/v1/convert` reste disponible pour les clients existants.

## Stockage et journal

Une conversion est traitée à la fois. La file accepte jusqu’à 12 demandes en cours, en attente ou en train d’être envoyées. Les demandes interrompues par un redémarrage reprennent depuis les fichiers reçus.

Les fichiers source et intermédiaires sont effacés en fin de traitement. Les résultats et statuts sont gardés sept jours par défaut, réglables avec `MUSEOCR_RETENTION_HOURS`. La page conserve les identifiants dans **Mes conversions**, dans le navigateur utilisé.

Les événements d’acceptation et de fin sont consignés dans `/opt/museocr/conversions-AAAA-MM-JJ.ndjson`, avec l’IP, l’identifiant, le type de source et l’heure UTC. Leur durée de conservation suit celle des résultats, à la journée près. Sous Compose, l’IP provient de Caddy via le réseau Docker. En dehors de Compose, activez `MUSEOCR_TRUST_PROXY=1` si les requêtes passent par un proxy qui contrôle l’en-tête `X-Forwarded-For`.

## Notifications de Bibi Trumpet

Générez une seule paire de clés avec `npx --yes web-push@3.6.7 generate-vapid-keys --json`, puis configurez `MUSEOCR_VAPID_PUBLIC_KEY` et `MUSEOCR_VAPID_PRIVATE_KEY` dans la stack. Le navigateur envoie son abonnement sérialisé dans le champ multipart facultatif `pushSubscription`. MuseOCR émet une notification à la réussite ou à l’échec. Sur iPhone, installez Bibi Trumpet sur l’écran d’accueil et activez les notifications dans **Scanner**. La file et la récupération du fichier fonctionnent aussi sans notifications.

## Convertir un PDF depuis la page web

1. Numérisez la partition papier en PDF, de préférence à 300 dpi. Depuis un téléphone, enregistrez le scan en PDF avant de le sélectionner.
2. Dans MuseOCR, choisissez un PDF, des photos ou une vidéo YouTube. Après réception, vous pouvez fermer la page et reprendre la demande dans **Mes conversions**.
3. Cliquez sur **Télécharger le MusicXML (.mxl)**. Relisez le résultat, notamment les rythmes, les altérations, les liaisons et la transposition. Dans MuseScore, vous pouvez corriger la partition puis l’enregistrer en `.mscz`.
4. Cliquez sur **Ouvrir Bibi Trumpet** pour ouvrir la demande dans l’application. Pour un fichier corrigé, utilisez **Importer** et choisissez le `.mscz`. Pour un conducteur, sélectionnez la partie de trompette après l’import.

L’import personnel est disponible pendant la séance. Pour mettre une même partition à disposition de plusieurs élèves, communiquez-leur le fichier à importer.

## Comment Sylvain l’a construit

- [`index.html`](index.html) contient l’interface en HTML, CSS et JavaScript. Le navigateur enregistre une demande via `POST /api/v1/jobs` et demande son statut par identifiant.
- [`server.ts`](server.ts) est un petit serveur TypeScript lancé avec Bun. Il pilote [Audiveris](https://github.com/Audiveris/audiveris), qui fait la reconnaissance optique de la musique (OMR). Audiveris transcrit d’abord la partition dans un projet de travail `.omr`, puis exporte le MusicXML en ignorant les pages qu’il a marquées invalides.
- Pour YouTube, yt-dlp télécharge la vidéo. FFmpeg repère les changements de page, prend une image au milieu de chaque page fixe, retire les bordures noires lorsqu’il les détecte et découpe les doubles pages. img2pdf rassemble les images en PDF avant la transcription.
- [`Dockerfile`](Dockerfile) assemble le serveur et les outils dans la même image. Le serveur efface son dossier temporaire à la fin de chaque conversion.
- [`scan.py`](scan.py) prépare les photos avec Pillow et OpenCV. img2pdf conserve les pages comme images dans le PDF intermédiaire.

## Limites

- Audiveris peut confondre des symboles ou ignorer une page. Une photo floue ou une vidéo peu nette donne souvent un résultat difficile à exploiter.
- Pour un PDF à plusieurs mouvements, MuseOCR renvoie le premier fichier exporté. Le repérage demande des pages fixes à l’écran et peut échouer avec un défilement continu.
- Si YouTube cesse de fonctionner, reconstruisez l’image avec `docker compose build --no-cache`, puis relancez `docker compose up -d`.
- Pour publier une image Docker depuis un dépôt Git, le script `scripts/docker-publish.sh --help` décrit les options et la gestion des versions par étiquette Git.
