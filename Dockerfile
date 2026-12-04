# Image linux/amd64 uniquement : Audiveris ne publie son .deb que pour x86_64.
# Sur un Mac ARM, l'image tourne sous émulation (plus lent, mais ça marche).
# ponytail: pour un arm64 natif, compiler Audiveris depuis les sources (Gradle + JDK 21).
FROM --platform=$BUILDPLATFORM oven/bun:1 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile
COPY server.ts jobs.ts push.ts score-options.ts score-archive.js index.html editor.html editor.js favicon.svg ./
RUN bun build server.ts --compile --minify --sourcemap=none --target=bun-linux-x64 --outfile museocr

FROM ubuntu:24.04
ARG AUDIVERIS_VERSION=5.11.0
ADD https://github.com/Audiveris/audiveris/releases/download/${AUDIVERIS_VERSION}/Audiveris-${AUDIVERIS_VERSION}-ubuntu24.04-x86_64.deb /tmp/audiveris.deb
# Langues OCR des textes (titres, noms d'instruments). Modèles « tessdata » complets : Audiveris utilise le moteur legacy de Tesseract.
ADD https://github.com/tesseract-ocr/tessdata/raw/main/eng.traineddata \
    https://github.com/tesseract-ocr/tessdata/raw/main/fra.traineddata \
    https://github.com/tesseract-ocr/tessdata/raw/main/deu.traineddata \
    https://github.com/tesseract-ocr/tessdata/raw/main/ita.traineddata /root/.config/AudiverisLtd/audiveris/tessdata/
# yt-dlp change souvent pour suivre YouTube : reconstruire l'image (--no-cache) s'il ne télécharge plus.
# Deno : runtime JavaScript dont yt-dlp a besoin pour YouTube.
ADD --chmod=755 https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp /usr/local/bin/yt-dlp
ADD https://github.com/denoland/deno/releases/latest/download/deno-x86_64-unknown-linux-gnu.zip /tmp/deno.zip
# Le .deb est extrait plutôt qu'installé : son postinst (menus xdg) échoue sans bureau.
# GTK 3 est chargé par Audiveris même en mode batch.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libasound2t64 libbsd0 libx11-6 libxext6 libxi6 libxrender1 libxtst6 zlib1g libgtk-3-0t64 fonts-dejavu-core \
      ca-certificates python3 python3-venv ffmpeg img2pdf poppler-utils && \
    dpkg-deb -x /tmp/audiveris.deb / && \
    python3 -m zipfile -e /tmp/deno.zip /usr/local/bin/ && chmod +x /usr/local/bin/deno && \
    rm -rf /tmp/* /var/lib/apt/lists/*
WORKDIR /app
COPY requirements-scan.txt ./
RUN python3 -m venv /opt/museocr-scan && /opt/museocr-scan/bin/pip install --no-cache-dir -r requirements-scan.txt
COPY scan.py ./
COPY --from=build /app/museocr /app/score-archive.js ./
ENV AUDIVERIS=/opt/audiveris/bin/Audiveris PORT=3000 SCAN_PYTHON=/opt/museocr-scan/bin/python MUSEOCR_DATA_DIR=/data
EXPOSE 3000
CMD ["./museocr"]
