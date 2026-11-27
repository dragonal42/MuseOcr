#!/usr/bin/env bash
#
# Construit l'image de museocr et la publie sur un registre (même usage que celui de banda).
#
#   scripts/docker-publish.sh [dépôt] [--patch|--minor|--major] [--sans-bump]
#
# Le dépôt vaut par défaut « <identifiant>/museocr ».
#
# La version vient des étiquettes git (pas de package.json ici) : la dernière étiquette x.y.z est
# incrémentée (correctif par défaut) et posée, annotée et sans « v », sur HEAD. Rien n'est poussé
# vers le dépôt git. `--sans-bump` republie le numéro courant.
#
# Identifiants : DOCKER_USER et DOCKER_TOKEN, sinon saisie au clavier (secret masqué, transmis par
# l'entrée standard, jamais en argument). DOCKER_REGISTRY pour un autre registre que Docker Hub.
# GARDER_SESSION=1 pour rester connecté après la publication.
#
# Image linux/amd64 uniquement : Audiveris ne publie pas de paquet arm64.

set -euo pipefail

cd "$(dirname "$0")/.."

NIVEAU="patch"
BUMP=1
REPO_ARG=""

while [ $# -gt 0 ]; do
  case "$1" in
    --patch|--minor|--major) NIVEAU="${1#--}" ;;
    --sans-bump) BUMP=0 ;;
    -h|--help) awk 'NR>1 && /^#/ { sub(/^# ?/, ""); print; next } NR>1 { exit }' "$0"; exit 0 ;;
    -*) printf 'Option inconnue : %s\n' "$1" >&2; exit 1 ;;
    *) [ -z "$REPO_ARG" ] || { printf 'Un seul dépôt attendu.\n' >&2; exit 1; }; REPO_ARG="$1" ;;
  esac
  shift
done

say() { printf '\033[1;34m▸\033[0m %s\n' "$1"; }
die() { printf '\033[1;31m✗\033[0m %s\n' "$1" >&2; exit 1; }

command -v docker >/dev/null || die "Docker est introuvable."
docker info >/dev/null 2>&1 || die "Le démon Docker ne répond pas ; démarrez-le."

# ---------- Identifiants ----------

USER_NAME="${DOCKER_USER:-}"
SECRET="${DOCKER_TOKEN:-}"
if [ -z "$USER_NAME" ]; then
  [ -t 0 ] || die "DOCKER_USER doit être défini quand l'entrée n'est pas un terminal."
  read -r -p "Identifiant du registre : " USER_NAME
fi
[ -n "$USER_NAME" ] || die "Identifiant vide."
if [ -z "$SECRET" ]; then
  [ -t 0 ] || die "DOCKER_TOKEN doit être défini quand l'entrée n'est pas un terminal."
  printf 'Mot de passe ou jeton d’accès (saisie masquée) : '
  read -r -s SECRET
  printf '\n'
fi
[ -n "$SECRET" ] || die "Secret vide."

REPO="${REPO_ARG:-$USER_NAME/museocr}"
REGISTRY="${DOCKER_REGISTRY:-}"

# Connexion AVANT de poser l'étiquette : un jeton refusé ne doit pas consommer un numéro.
# shellcheck disable=SC2086
printf '%s' "$SECRET" | docker login $REGISTRY --username "$USER_NAME" --password-stdin >/dev/null
unset SECRET
say "Connecté${REGISTRY:+ à $REGISTRY}."
cleanup() {
  if [ "${GARDER_SESSION:-0}" != "1" ]; then
    # shellcheck disable=SC2086
    docker logout $REGISTRY >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

# ---------- Version ----------

CURRENT="$(git tag --list '[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | head -1)"
CURRENT="${CURRENT:-0.0.0}"
if [ "$BUMP" = "1" ]; then
  IFS=. read -r MA MI PA <<<"$CURRENT"
  case "$NIVEAU" in
    major) VERSION="$((MA + 1)).0.0" ;;
    minor) VERSION="$MA.$((MI + 1)).0" ;;
    patch) VERSION="$MA.$MI.$((PA + 1))" ;;
  esac
  git tag -a "$VERSION" -m "version: $VERSION" || die "Impossible de poser l'étiquette $VERSION ; rien n'est publié."
  say "Version     $VERSION (niveau $NIVEAU, étiquette git posée — NON poussée)"
else
  VERSION="$CURRENT"
  say "--sans-bump : republication du numéro courant, $VERSION."
fi

# ---------- Étiquettes ----------

REVISION="$(git rev-parse --short HEAD)"
if ! git diff --quiet || ! git diff --cached --quiet; then
  REVISION="$REVISION-modifie"
fi
BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

say "Dépôt       $REPO"
say "Étiquettes  latest, $VERSION, $REVISION"

# ---------- Construction et publication ----------

# Constructeur dédié (le pilote par défaut ne sait pas pousser une image d'une autre architecture).
if ! docker buildx inspect museocr >/dev/null 2>&1; then
  say "Création du constructeur."
  docker buildx create --name museocr --driver docker-container --bootstrap >/dev/null
fi

docker buildx build \
  --builder museocr \
  --platform linux/amd64 \
  --tag "$REPO:latest" --tag "$REPO:$VERSION" --tag "$REPO:$REVISION" \
  --label "org.opencontainers.image.title=museocr" \
  --label "org.opencontainers.image.description=Partition PDF ou vidéo YouTube vers MusicXML" \
  --label "org.opencontainers.image.revision=$REVISION" \
  --label "org.opencontainers.image.version=$VERSION" \
  --label "org.opencontainers.image.created=$BUILT_AT" \
  --push \
  .

say "Publié : $REPO:latest, $REPO:$VERSION, $REPO:$REVISION"
say "Pour l'utiliser : « image: $REPO:$VERSION » à la place de « build: . » dans docker-compose.yml."
[ "$BUMP" = "0" ] || say "Et « git push --follow-tags » pour pousser l'étiquette $VERSION."
