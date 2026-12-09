# MuseOCR

MuseOCR transforme un PDF, des photos ou une vidéo de partition en MusicXML compressé (`.mxl`). Le fichier s’ouvre dans MuseScore pour la correction ou dans [Bibi Trumpet](https://github.com/dragonal42/bibi-trumpet) pour travailler la partie de trompette. L’onglet **Vidéo** accepte un fichier local ou un lien YouTube qui affiche le conducteur page par page.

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

## Configuration du fichier `.env`

Placez `.env` à côté de `docker-compose.yml`. Dans Dockhand, saisissez ces mêmes valeurs dans les **variables d’environnement de la stack MuseOCR**, puis faites **Save & redeploy** pour recréer le conteneur. Avec la ligne de commande, appliquez les changements avec `docker compose up -d`.

Le [modèle `.env.example`](.env.example) peut être copié tel quel pour démarrer avec les valeurs par défaut. Conservez le fichier `.env` en dehors de Git. La clé privée VAPID reste sur le serveur.

### Variables lues par le Compose fourni

| Variable | Valeur par défaut | Utilisation |
| --- | --- | --- |
| `CADDY_URL` | `museocr.billiar.info` | Nom d’hôte public utilisé par Caddy. Renseignez le domaine sans protocole ni chemin. |
| `BIBI_ORIGINS` | `https://billiar.info` | Origines autorisées par CORS. Séparez-les par des virgules, sans chemin. Exemple pour un test local `https://billiar.info,http://localhost:5173`. |
| `TZ` | `Europe/Paris` | Fuseau horaire du conteneur. Les horodatages de l’API et des journaux MuseOCR sont en UTC. |
| `MUSEOCR_RETENTION_HOURS` | `168` (7 jours) | Durée de conservation après la fin du traitement, de `1` à `8760` heures. Utilisez `8760` pour 365 jours. Les conversions déjà terminées conservent leur date d’expiration. |
| `MUSEOCR_VAPID_PUBLIC_KEY` | Vide | Valeur `publicKey` de la paire VAPID. La clé publique est diffusée par `GET /api/v1/push`. |
| `MUSEOCR_VAPID_PRIVATE_KEY` | Vide | Valeur `privateKey` de la même paire. Renseignez les deux variables pour activer Web Push. |

### Réglages avancés du conteneur et du serveur

Pour modifier ces réglages sous Docker, déclarez-les sous `services.museocr.environment` dans le Compose, ou dans un fichier Compose de surcharge. Le fichier `.env` sert à l’interpolation Compose. Une variable ajoutée à `.env` entre dans le conteneur si le Compose la transmet. Hors Docker, définissez ces variables dans l’environnement du processus MuseOCR.

| Variable | Valeur dans Docker ou par défaut | Utilisation |
| --- | --- | --- |
| `MUSEOCR_DATA_DIR` | `/data` dans l’image, `./data` hors Docker | Dossier des demandes, des résultats et des journaux. Le Compose monte `/opt/museocr` vers `/data`. Si vous changez le chemin interne, adaptez aussi la cible du montage. |
| `MUSEOCR_TRUST_PROXY` | `1` dans le Compose Caddy, désactivé hors Compose | Utilise l’adresse transmise dans `X-Forwarded-For`. Activez-la quand le conteneur est accessible via un proxy de confiance qui contrôle cet en-tête. |
| `MUSEOCR_VAPID_SUBJECT` | `https://billiar.info` | Contact déclaré au service Web Push. Accepte une URL HTTPS publique ou un URI `mailto:`. |
| `BIBI_APP_URL` | `https://billiar.info/jeux/bibitrumpet/` | Adresse Bibi Trumpet incluse dans les données de la notification. Le service worker de l’application peut utiliser sa propre adresse d’installation. |
| `PORT` | `3000` | Port d’écoute du serveur. Si vous le changez avec Caddy, adaptez aussi le port dans le label `caddy.reverse_proxy`. |
| `AUDIVERIS` | `/opt/audiveris/bin/Audiveris` dans Docker | Chemin de l’exécutable Audiveris. Hors Docker, le chemin de repli est `/Applications/Audiveris.app/Contents/MacOS/Audiveris`. |
| `SCAN_PYTHON` | `/opt/museocr-scan/bin/python` dans Docker, `python3` hors Docker | Exécutable Python utilisé pour redresser et nettoyer les photos. |
| `SCAN_SCRIPT` | `/app/scan.py` | Chemin du script de préparation des photos. Indiquez le chemin local si vous lancez MuseOCR hors Docker. |
| `MUSESCORE_WEB_DIR` | `./musescore-online` | Dossier des fichiers statiques de MuseScore Online. Docker le prépare dans `/app/musescore-online`. |
| `PAGE_TURN` | `0.02` | Seuil de changement d’image utilisé par FFmpeg pour repérer une tourne de page dans une vidéo. Augmentez-le pour ignorer davantage de petits mouvements. |

`AUDIVERIS_VERSION` est un argument de construction de l’image, fixé à `5.11.0` par défaut. Pour le modifier, passez-le sous `services.museocr.build.args` ou avec `docker compose build --build-arg AUDIVERIS_VERSION=...`. La version doit fournir le paquet Ubuntu x86-64 attendu dans le Dockerfile.

Pour publier une image sur un registre avec [`scripts/docker-publish.sh`](scripts/docker-publish.sh), utilisez `DOCKER_USER` et `DOCKER_TOKEN` pour une exécution automatisée. En mode interactif, le script peut demander ces deux valeurs. `DOCKER_REGISTRY` permet de choisir un registre autre que Docker Hub et `GARDER_SESSION=1` conserve la connexion Docker après la publication. Ces variables appartiennent à l’environnement du script de publication.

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

Envoyez une seule source par demande. Utilisez `photos` pour une à six images dans l’ordre, `pdf` pour un PDF, `url` pour un lien YouTube ou `video` pour un fichier vidéo. Les images JPEG, PNG, WebP et HEIC/HEIF sont limitées à 12 Mio et 30 mégapixels chacune. Le champ `mode` vaut `gray` (par défaut) ou `bw`. Pour une vidéo, le mode single (par défaut) conserve chaque écran entier. Le mode double découpe deux pages côte à côte. La valeur auto reste acceptée et conserve chaque écran entier. Le champ facultatif `name` donne le nom du résultat.

Le champ facultatif `omit` peut être répété pour retirer des éléments du MusicXML exporté. Il accepte `texts` (textes et repères imprimés), `lyrics`, `accents`, `slurs` (liaisons d’expression), `ties` (liaisons de prolongation), `dynamics`, `ornaments` et `chords` (symboles d’accord). Par défaut, tout est conservé. Le filtrage est effectué après Audiveris. Il préserve les hauteurs, durées et altérations des notes.

```sh
curl --fail-with-body -F "pdf=@partition.pdf" https://museocr.billiar.info/api/v1/jobs
curl --fail-with-body -F "video=@conducteur.mov" -F "layout=single" https://museocr.billiar.info/api/v1/jobs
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

MuseOCR envoie une notification à la réussite ou à l’échec d’une conversion lorsque la demande contient un abonnement Web Push. Sur iPhone, installez Bibi Trumpet sur l’écran d’accueil, ouvrez-le depuis son icône et autorisez les notifications dans **Scanner**. La file et la récupération du fichier fonctionnent aussi sans notifications.

### Générer et installer les clés VAPID

1. Sur une machine équipée de Docker, générez une paire de clés avec ce conteneur temporaire.

   ```sh
   docker run --rm node:22-alpine npx --yes web-push@3.6.7 generate-vapid-keys --json
   ```

   Si Node.js est déjà installé sur la machine, `npx --yes web-push@3.6.7 generate-vapid-keys --json` produit le même résultat.

2. Dans `.env` ou dans les variables de la stack Dockhand, collez les **valeurs seules** du JSON, issues de la même génération. `publicKey` contient 87 caractères et `privateKey` en contient 43.

   ```dotenv
   MUSEOCR_VAPID_PUBLIC_KEY=valeur_de_publicKey
   MUSEOCR_VAPID_PRIVATE_KEY=valeur_de_privateKey
   ```

3. Redéployez MuseOCR et vérifiez que l’API renvoie une clé publique.

   ```sh
   curl -fsS https://museocr.billiar.info/api/v1/push
   ```

   Une réponse `{"publicKey":null}` indique que les notifications sont désactivées. Si le journal indique `Vapid public key should be 65 bytes long when decoded`, vérifiez que vous avez copié uniquement `publicKey` dans la bonne variable. Si le conteneur ne démarre plus, videz les deux variables VAPID et redéployez pour rétablir les conversions pendant la correction. Conservez ensuite la même paire pour garder les abonnements existants.

### Exemple JavaScript pour un client Web Push

Cet exemple envoie un PDF depuis une page HTTPS. La page prépare le service worker et récupère la clé publique. Le clic demande l’autorisation et joint l’abonnement Push à la conversion. Si l’utilisateur refuse les notifications, l’envoi du PDF fonctionne quand même. Ajoutez l’origine de la page dans `BIBI_ORIGINS` si elle diffère de la valeur par défaut.

```html
<input id="partition" type="file" accept="application/pdf,.pdf">
<button id="convertir" disabled>Convertir et notifier</button>
<output id="message" role="status"></output>
<script type="module">
  const api = "https://museocr.billiar.info/api/v1";
  const button = document.querySelector("#convertir");
  const message = document.querySelector("#message");
  const toBytes = key => Uint8Array.from(
    atob(key.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0)
  );
  let registration, publicKey;
  try {
    if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) {
      const config = await fetch(`${api}/push`);
      if (config.ok) ({ publicKey } = await config.json());
      if (publicKey) {
        await navigator.serviceWorker.register("./sw.js");
        registration = await navigator.serviceWorker.ready;
      }
    }
  } catch {
    message.textContent = "Notifications indisponibles.";
  }
  button.disabled = false;

  button.addEventListener("click", async () => {
    const pdf = document.querySelector("#partition").files[0];
    if (!pdf) return;
    button.disabled = true;
    try {
      const form = new FormData();
      form.set("pdf", pdf);
      if (registration && await Notification.requestPermission() === "granted") {
        try {
          const subscription = await registration.pushManager.getSubscription()
            || await registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: toBytes(publicKey),
            });
          form.set("pushSubscription", JSON.stringify(subscription));
        } catch {
          message.textContent = "Envoi du PDF sans notifications.";
        }
      }
      const id = crypto.randomUUID();
      localStorage.setItem("derniere-conversion-museocr", id);
      const response = await fetch(`${api}/jobs`, {
        method: "POST",
        headers: { "Idempotency-Key": id },
        body: form,
      });
      const job = await response.json();
      if (response.status !== 202) throw new Error(job.error?.message || "Envoi refusé.");
      message.textContent = `Fichiers reçus. Demande ${job.id}.`;
    } catch (error) {
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
</script>
```

Dans `sw.js`, ajoutez les deux événements ci-dessous. Au retour dans l’application, lisez le paramètre `museocrJob` pour consulter le statut et récupérer le `.mxl` via les routes de l’API.

```js
self.addEventListener("push", event => {
  const job = event.data?.json();
  if (!job || !["completed", "failed"].includes(job.status)) return;
  event.waitUntil(self.registration.showNotification(job.title, {
    body: job.body,
    tag: `museocr-${job.id}`,
    data: { id: job.id },
  }));
});

self.addEventListener("notificationclick", event => {
  const id = event.notification.data?.id;
  if (!id) return;
  event.notification.close();
  const url = new URL(self.registration.scope);
  url.searchParams.set("museocrJob", id);
  event.waitUntil(self.clients.openWindow(url.href));
});
```

## Convertir un PDF depuis la page web

1. Numérisez la partition papier en PDF, de préférence à 300 dpi. Depuis un téléphone, enregistrez le scan en PDF avant de le sélectionner.
2. Dans **Options de conversion**, décochez les éléments à retirer si nécessaire, puis choisissez un PDF, des photos, un fichier vidéo ou un lien YouTube. Après réception, vous pouvez fermer la page et reprendre la demande dans **Mes conversions**.
3. Cliquez sur **Télécharger le MusicXML (.mxl)**. Relisez le résultat, notamment les rythmes, les altérations, les liaisons et la transposition. Dans MuseScore, vous pouvez corriger la partition puis l’enregistrer en `.mscz`.
4. Cliquez sur **Modifier dans MuseScore Online** pour ouvrir le résultat dans l’éditeur graphique. Enregistrez la partition en MSCZ ou cliquez sur l’icône d’export de la barre d’outils et choisissez **MusicXML (.musicxml)**. Depuis Bibi Trumpet, utilisez ensuite **Importer** pour ouvrir le fichier de votre choix.

L’import personnel est disponible pendant la séance. Pour mettre une même partition à disposition de plusieurs élèves, communiquez-leur le fichier à importer.

### Retoucher une partition dans le navigateur

[MuseScore Online bêta](https://museocr.billiar.info/musescore) est l’éditeur graphique principal. Ouvrez-y le résultat d’un scan ou choisissez un fichier `.musicxml`, `.xml`, `.mxl`, `.mscx` ou `.mscz`. L’édition et les exports s’exécutent dans le navigateur. Les fichiers de l’éditeur sont servis par MuseOCR. Prévoyez un premier chargement plus long, notamment sur téléphone.

L’image Docker intègre une version figée du [portage web sous GPLv3](https://github.com/rayfoolshs/musescore-online/tree/033f85191edb7973767b3922b6d92896836656d1) et sa [licence](https://museocr.billiar.info/musescore-assets/LICENSE.txt). Le [code source correspondant et les correctifs de compilation](https://github.com/rayfoolshs/musescore-online/releases/tag/web-build-import) sont disponibles chez le mainteneur. Pour lancer MuseOCR hors Docker, extrayez les [fichiers statiques de cette version](https://github.com/rayfoolshs/musescore-online/archive/033f85191edb7973767b3922b6d92896836656d1.tar.gz) dans le dossier `musescore-online` ou indiquez son chemin dans `MUSESCORE_WEB_DIR`.

Le lien **Éditeur léger** ouvre les outils de retouche existants. Les fichiers importés sont lus dans le navigateur.

- Pour un fichier MusicXML, l’éditeur affiche la partition et permet de modifier le titre ou la hauteur des notes par partie et mesure. La rubrique **Source XML** permet d’appliquer d’autres corrections. **Enregistrer** télécharge un nouveau fichier `.musicxml`.
- Pour un fichier MuseScore, l’éditeur permet de modifier le titre et la source MSCX de la partition principale. Si vous avez ouvert un fichier `.mscz`, l’enregistrement conserve le format compressé, les parties séparées et les autres éléments de l’archive.

### Ouvrir un autre éditeur

- **Ouvrir dans Flat**, depuis un résultat de conversion, ouvre l’[import direct Flat](https://flat.io/developers/docs/import/) et lui transmet l’adresse du MXL.
- **Préparer pour Soundslice** télécharge le MusicXML et ouvre Soundslice dans un nouvel onglet. Dans votre bibliothèque, suivez [la procédure d’import par fichier](https://www.soundslice.com/help/en/creating/importing/71/importing/). L’export MusicXML depuis Soundslice est réservé aux [offres payantes](https://www.soundslice.com/help/en/creating/slice-manager/161/exporting/).
- Depuis l’éditeur MuseOCR, les deux boutons **Préparer pour** téléchargent la version éditée. Pour Flat, ouvrez votre bibliothèque et [importez le MusicXML ou le MSCZ](https://help.flat.io/en/music-notation-software/import/). Soundslice prend en charge les partitions MusicXML.

### Importer une vidéo de partition

Dans **Vidéo**, choisissez **Importer un fichier vidéo**, puis sélectionnez un MP4, MOV, M4V, WebM, MKV ou AVI de **100 Mo et une heure maximum**. Vous pouvez aussi coller un lien YouTube. Pour obtenir de bonnes images, laissez chaque page fixe quelques secondes et utilisez de préférence une vidéo nette en 1080p ou plus. Chaque écran est conservé entier par défaut, même en paysage. Choisissez **Deux pages côte à côte** uniquement si la vidéo affiche deux pages en même temps.

Dans **Extraction des pages**, indiquez le début et la fin en secondes depuis le début de la vidéo. Laissez les champs vides pour analyser la vidéo entière. La dernière image détectée est conservée même si elle reste peu de temps à l’écran. Indiquez une fin avant le générique si celui-ci apparaît dans les résultats. Pour l’API, utilisez les champs facultatifs `startSeconds` et `endSeconds`.

Cochez **Améliorer avec Real-ESRGAN** pour traiter chaque image avec le modèle `realesr-animevideov3` en ×4 avant le redimensionnement. Le PDF, le ZIP de PNG et la reconnaissance musicale utilisent ces images, dont le plus grand côté est limité à 4 000 pixels. L’API active ce mode avec `sharpen=true`. Si Vulkan ne détecte pas de périphérique ou si LLVM plante, MuseOCR poursuit la demande avec le même modèle sur le processeur, sans Vulkan. Ce calcul prend plus de temps. Les moteurs et les modèles sont inclus dans l’image Docker. Hors Docker, indiquez les chemins du binaire Vulkan et du dossier des modèles dans `REALESRGAN_BIN` et `REALESRGAN_MODELS`.

Une fois la demande terminée, **Télécharger les pages (PDF)** rassemble les pages dans l’ordre et **Télécharger les images (ZIP)** fournit un PNG numéroté par page. Retrouvez les deux fichiers dans **Mes conversions** tant que la demande est conservée. Ils sont aussi disponibles si les pages ont été extraites mais que la transcription en MusicXML a échoué. L’API fournit les liens dans `pages.pdf` et `pages.zip` dans le statut de la demande.

Certaines requêtes YouTube déclenchent un contrôle de connexion avant le téléchargement. MuseOCR affiche alors le code `youtube_auth_required` dans le statut de la demande et propose l’import du fichier vidéo. Si vous avez déjà la vidéo sur votre appareil, cet import fonctionne indépendamment de YouTube.

## Comment Sylvain l’a construit

- [`index.html`](index.html) contient l’interface en HTML, CSS et JavaScript. Le navigateur enregistre une demande via `POST /api/v1/jobs` et demande son statut par identifiant.
- [`server.ts`](server.ts) est un petit serveur TypeScript lancé avec Bun. Il pilote [Audiveris](https://github.com/Audiveris/audiveris), qui fait la reconnaissance optique de la musique (OMR). Audiveris transcrit d’abord la partition dans un projet de travail `.omr`, puis exporte le MusicXML en ignorant les pages qu’il a marquées invalides.
- Pour YouTube, yt-dlp télécharge la vidéo. Pour un lien comme pour un fichier local, FFmpeg repère les changements de page, prend une image au milieu de chaque page fixe, retire les bordures noires lorsqu’il les détecte et découpe les doubles pages selon la disposition choisie. img2pdf rassemble les images en PDF avant la transcription.
- [`Dockerfile`](Dockerfile) assemble le serveur et les outils dans la même image. Le serveur efface son dossier temporaire à la fin de chaque conversion.
- [`scan.py`](scan.py) prépare les photos avec Pillow et OpenCV. img2pdf conserve les pages comme images dans le PDF intermédiaire.

## Limites

- Audiveris peut confondre des symboles ou ignorer une page. Une photo floue ou une vidéo peu nette donne souvent un résultat difficile à exploiter.
- Pour un PDF à plusieurs mouvements, MuseOCR renvoie le premier fichier exporté. Le repérage demande des pages fixes à l’écran et peut échouer avec un défilement continu.
- Si yt-dlp est devenu trop ancien pour lire YouTube, reconstruisez l’image avec `docker compose build --no-cache`, puis relancez `docker compose up -d`. Si YouTube demande une connexion, utilisez l’import de fichier vidéo.
- Pour publier une image Docker depuis un dépôt Git, le script `scripts/docker-publish.sh --help` décrit les options et la gestion des versions par étiquette Git.
