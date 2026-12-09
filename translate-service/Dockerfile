# BudgetLife.eu translation sidecar — Mozilla Firefox Translations (Bergamot).
#
# Native CPU inference built from mozilla/translations at a pinned commit
# (bergamot v0.6.0 via inference/BERGAMOT_VERSION). Models come from Mozilla's
# official model registry at runtime, are checksum-verified and persist in a
# Docker named volume. The HTTP API is internal-only: docker-compose never
# publishes this port.
#
# Build:  docker compose build bergamot
# Run:    docker compose up -d bergamot   (started automatically by BudgetLife.eu)
# trixie toolchain: GCC 14. GCC 12 (bookworm) trips over -Werror=maybe-uninitialized
# false positives in intgemm's AVX-512 headers when inlined into marian sources.
FROM node:22-trixie AS build

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    git cmake g++ ca-certificates zlib1g-dev libopenblas-dev libpcre2-dev \
  && rm -rf /var/lib/apt/lists/*

# Pinned mozilla/translations revision (the inference engine sources; bergamot
# v0.6.0 is pinned inside via inference/BERGAMOT_VERSION). Bump deliberately —
# a new engine version changes model behaviour.
ARG MOZ_TRANSLATIONS_REF=69c16b73f5e907466799d79e14b8df2241479c41
RUN git init /src/mozilla-translations \
  && git -C /src/mozilla-translations remote add origin https://github.com/mozilla/translations.git \
  && git -C /src/mozilla-translations fetch --depth 1 origin ${MOZ_TRANSLATIONS_REF} \
  && git -C /src/mozilla-translations checkout FETCH_HEAD \
  && git -C /src/mozilla-translations submodule update --init --depth 1 --recursive \
    inference/3rd_party inference/marian-fork

# Our line-mode worker wraps the pinned bergamot API so models stay resident
# across requests (upstream's translator CLI reloads the model per invocation)
COPY worker_main.cpp /src/mozilla-translations/inference/src/app/worker_main.cpp
RUN printf '\nadd_executable(worker-cli worker_main.cpp)\ntarget_link_libraries(worker-cli PRIVATE bergamot-translator-source)\n' \
  >> /src/mozilla-translations/inference/src/app/CMakeLists.txt

# BUILD_ARCH pins -march deterministically (x86-64-v2 = SSE4.1 baseline) instead
# of -march=native, so the build never depends on the build host's CPU detection.
RUN cmake -S /src/mozilla-translations/inference -B /build \
    -DCMAKE_BUILD_TYPE=Release \
    -DBLA_VENDOR=OpenBLAS \
    -DCOMPILE_WASM=OFF \
    -DUSE_WASM_COMPATIBLE_SOURCE=OFF \
    -DCOMPILE_UNIT_TESTS=OFF \
    -DCOMPILE_TESTS=OFF \
    -DUSE_STATIC_LIBS=ON \
    -DCOMPILE_CUDA=OFF \
    -DBUILD_ARCH=x86-64-v2 \
  && cmake --build /build --target worker-cli -j"$(nproc)"

FROM node:22-trixie-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends libopenblas0 libgfortran5 libpcre2-8-0 zlib1g ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY --from=build /build/src/app/worker-cli /usr/local/bin/worker-cli
COPY server.mjs /app/server.mjs
COPY readiness.mjs /app/readiness.mjs

ENV NODE_ENV=production \
    PORT=8900 \
    MODEL_DIR=/models \
    WORKER_BIN=/usr/local/bin/worker-cli

RUN mkdir -p /models && chown node:node /models
USER node
VOLUME /models
EXPOSE 8900

HEALTHCHECK --interval=30s --timeout=5s --start-period=10m --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8900)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "/app/server.mjs"]
