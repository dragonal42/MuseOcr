# Image linux/amd64 uniquement : Audiveris ne publie son .deb que pour x86_64.
# Sur un Mac ARM, l'image tourne sous émulation (plus lent, mais ça marche).
# ponytail: pour un arm64 natif, compiler Audiveris depuis les sources (Gradle + JDK 21).
FROM --platform=$BUILDPLATFORM oven/bun:1 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile
COPY server.ts jobs.ts push.ts score-options.ts score-archive.js index.html editor.html editor.js musescore.html musescore.js favicon.svg ./
RUN bun build server.ts --compile --minify --sourcemap=none --target=bun-linux-x64 --outfile museocr

FROM ubuntu:24.04 AS musescore-web
ADD --checksum=sha256:c4de6fb7adaaca819f3dff1f9efef0abeb02332dad82ce2cd5b0d2c44800760e https://codeload.github.com/rayfoolshs/musescore-online/tar.gz/033f85191edb7973767b3922b6d92896836656d1 /tmp/musescore-online.tar.gz
RUN mkdir /musescore-online && tar -xzf /tmp/musescore-online.tar.gz -C /musescore-online --strip-components=1
ADD --checksum=sha256:73e75f61f0dfce4fd83ad1f3f45d1d6f9ea8cdfd21a92d7a9216d47e5b3bbb88 https://raw.githubusercontent.com/rayfoolshs/musescore-online/f97d324e19e7a41229a2fa1743fdf050007d3ec3/LICENSE.txt /musescore-online/LICENSE.txt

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
ADD --checksum=sha256:e5aa6eb131234b87c0c51f82b89390f5e3e642b7b70f2b9bbe95b6a285a40c96 https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-ubuntu.zip /tmp/realesrgan.zip
# Le .deb est extrait plutôt qu'installé : son postinst (menus xdg) échoue sans bureau.
# GTK 3 est chargé par Audiveris même en mode batch.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libasound2t64 libbsd0 libx11-6 libxext6 libxi6 libxrender1 libxtst6 zlib1g libgtk-3-0t64 fonts-dejavu-core \
      ca-certificates python3 python3-venv ffmpeg img2pdf poppler-utils zip libvulkan1 mesa-vulkan-drivers libgomp1 && \
    dpkg-deb -x /tmp/audiveris.deb / && \
    python3 -m zipfile -e /tmp/deno.zip /usr/local/bin/ && chmod +x /usr/local/bin/deno && \
    mkdir -p /opt/realesrgan/models && \
    python3 -m zipfile -e /tmp/realesrgan.zip /opt/realesrgan && chmod +x /opt/realesrgan/realesrgan-ncnn-vulkan && \
    rm -rf /tmp/* /var/lib/apt/lists/*
WORKDIR /app
COPY requirements-scan.txt ./
RUN python3 -m venv /opt/museocr-scan && /opt/museocr-scan/bin/pip install --no-cache-dir -r requirements-scan.txt && \
    /opt/museocr-scan/bin/pip install --no-cache-dir --no-deps --only-binary=:all: ncnn==1.0.20250503
COPY scan.py upscale.py ./
COPY --from=build /app/museocr /app/score-archive.js ./
COPY --from=musescore-web /musescore-online ./musescore-online
ENV AUDIVERIS=/opt/audiveris/bin/Audiveris PORT=3000 SCAN_PYTHON=/opt/museocr-scan/bin/python MUSEOCR_DATA_DIR=/data
EXPOSE 3000
CMD ["./museocr"]
