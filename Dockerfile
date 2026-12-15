# Produktions-Image: baut Web-App und Server, läuft als unprivilegierter Benutzer.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

# Spracherkennung: whisper.cpp (läuft vollständig auf dem eigenen Server)
FROM debian:bookworm-slim AS whisper
RUN apt-get update && apt-get install -y --no-install-recommends git cmake g++ make ca-certificates && rm -rf /var/lib/apt/lists/*
# Auf x86-Servern (Hetzner CPX, AMD EPYC) mit AVX2/FMA bauen: ohne diese Befehlssätze rechnet whisper.cpp
# nur mit SSE und ist um ein Vielfaches langsamer. whisper-server hält das Modell geladen.
RUN git clone --depth 1 --branch v1.9.6 https://github.com/ggml-org/whisper.cpp /src \
  && CPU_FLAGS="" && if [ "$(uname -m)" = "x86_64" ]; then CPU_FLAGS="-DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON -DGGML_BMI2=ON"; fi \
  && cmake -S /src -B /src/build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DGGML_NATIVE=OFF $CPU_FLAGS \
  && cmake --build /src/build -j"$(nproc)" --target whisper-cli whisper-server

FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=3000 STORAGE_DIR=/data/files
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libgomp1 ca-certificates && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /data/files && chown -R node:node /data
COPY --from=whisper /src/build/bin/whisper-cli /src/build/bin/whisper-server /usr/local/bin/
COPY --from=whisper /src/samples/jfk.wav /usr/local/share/whisper/jfk.wav
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/server/package.json ./server/
COPY --from=build --chown=node:node /app/server/dist ./server/dist
COPY --from=build --chown=node:node /app/server/migrations ./server/migrations
COPY --from=build --chown=node:node /app/web/dist ./web/dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/dist/index.js"]
