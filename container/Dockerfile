# uploadmymodel slicer: CuraEngine from the official Cura LulzBot Edition 4.13.2 AppImage (the
# version the school uses), Cura's own 4.13.2 resource files from the same AppImage, and the
# resolver in engine/ that does Cura's setting formulas. See docs/ENGINE_OPTIONS.md.
#
# Build from the repo root:  docker build -f container/Dockerfile -t uploadmymodel-slicer .
# Run locally:               docker run --rm -p 8090:8080 uploadmymodel-slicer
#
# CuraEngine is AGPLv3 and is used unmodified; its source is at
# https://gitlab.com/lulzbot3d/cura-le/cura-engine-le . The resource files are LGPLv3.

# Base images pinned by digest (the multi-arch index of each tag on 2026-10-25), so a rebuild can't
# pick up a different base. To update: docker buildx imagetools inspect <tag>, and use Manifest.Digest.

# ---- Stage 1: take CuraEngine and the resources out of the AppImage ---------------------------
FROM debian:bookworm-slim@sha256:7ff6ba31527b9e336162fa061746c366c4b2032f4d2cff2078bea43f78efe3f8 AS appimage
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
ARG APPIMAGE_URL=https://software.lulzbot.com/Cura_LulzBot_Edition/Linux/4.13.2/Cura_LulzBot_Edition-4.13.2.AppImage
# sha256 of the file as downloaded on 2026-09-26 (193,339,368 bytes, dated 2023-12-15).
ARG APPIMAGE_SHA256=5bd642079462d8ef5b8e23c4e769da0a92b99288ed19b554e94fd05305a4856b
WORKDIR /tmp
RUN curl -fsSL -o cura.AppImage "$APPIMAGE_URL" \
    && echo "$APPIMAGE_SHA256  cura.AppImage" | sha256sum -c - \
    && chmod +x cura.AppImage && ./cura.AppImage --appimage-extract > /dev/null \
    && R=squashfs-root/usr/bin \
    && mkdir -p /out/bin /out/resources/quality \
    && cp $R/CuraEngine $R/libgomp.so.1 /out/bin/ \
    && cp -r $R/resources/definitions $R/resources/extruders $R/resources/gcodes $R/resources/materials /out/resources/ \
    && (cp -r $R/resources/intent $R/resources/variants /out/resources/ 2>/dev/null || true) \
    && cp -r $R/resources/quality/taz_workhorse /out/resources/quality/ \
    && test -x /out/bin/CuraEngine && test -f /out/resources/definitions/fdmprinter.def.json \
    && chmod -R a+rX /out \
    && rm -rf squashfs-root cura.AppImage

# ---- Stage 1b: CuraEngine 5.12.0 for the Elegoo Neptune 3 Pro (Dalton's home printer) -----------
# From the official UltiMaker Cura 5.12.0 Linux AppImage (the version on Dalton's home PC). Only the
# engine and the libraries it loads from its own folder; the Neptune's setting files are in the repo
# (engine/res512, profiles/neptune). Its ELF loader path is relative (lib64/...), so it is started
# through the system loader by run-engine (below), never directly. The binary is not changed.
FROM debian:bookworm-slim@sha256:7ff6ba31527b9e336162fa061746c366c4b2032f4d2cff2078bea43f78efe3f8 AS appimage512
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
ARG APPIMAGE512_URL=https://github.com/Ultimaker/Cura/releases/download/5.12.0/UltiMaker-Cura-5.12.0-linux-X64.AppImage
# sha256 published by GitHub for the release asset (335,198,712 bytes), checked 2026-11-28.
ARG APPIMAGE512_SHA256=d1e3bb834eb5481afbf2b9fea0bab1a3d4d6c980058c0cb6a63b5e2230336802
WORKDIR /tmp
RUN curl -fsSL -o cura.AppImage "$APPIMAGE512_URL" \
    && echo "$APPIMAGE512_SHA256  cura.AppImage" | sha256sum -c - \
    && chmod +x cura.AppImage && ./cura.AppImage --appimage-extract > /dev/null \
    && R=squashfs-root && mkdir -p /out512 \
    && cp $R/CuraEngine $R/libArcus.so $R/libpolyclipping.so.22 $R/libtbb.so.12 $R/libtbbmalloc.so.2 \
          $R/libtbbmalloc_proxy.so.2 $R/libssl.so.3 $R/libcrypto.so.3 /out512/ \
    && mkdir -p /out512py && cp $R/pyDulcificum.cpython-312-x86_64-linux-gnu.so /out512py/ \
    && chmod -R a+rX /out512 /out512py \
    && rm -rf squashfs-root cura.AppImage

# ---- Stage 2: the slicer service ----------------------------------------------------------------
# Python 3.12 on Debian 13 (trixie): CuraEngine 5.12 needs GCC 13+'s libstdc++ (GLIBCXX_3.4.32),
# which Debian 12 does not have. The 4.13.2 engine runs the same on it (checked by the RUN lines
# below and container/test-matrix.mjs).
FROM python:3.12-slim-trixie@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
COPY --from=appimage /out/bin /opt/curaengine
COPY --from=appimage /out/resources /opt/cura/resources
COPY --from=appimage512 /out512 /opt/curaengine512
COPY --chmod=755 container/run-engine-512.sh /opt/curaengine512/run-engine
# UltiMaker's pyDulcificum from the same AppImage (its Python 3.12 build, no other libraries): turns
# the Replicator+'s G-code into the .makerbot tool path exactly as Cura 5.12's MakerbotWriter does.
COPY --from=appimage512 /out512py /opt/curaengine512/python
# OMP_NUM_THREADS=2: the container has 2 vCPU (wrangler.jsonc), but the engine sees the host's cores and
# starts a thread per core, which fight over them (1 vCPU: 16.0 s instead of 17.3 s for a Benchy). Keep it
# equal to the vCPUs.
ENV LD_LIBRARY_PATH=/opt/curaengine \
    CURA_ENGINE=/opt/curaengine/CuraEngine \
    CURA_RESOURCES=/opt/cura/resources \
    CURA_ENGINE_512=/opt/curaengine512/run-engine \
    RES_OVERLAY= \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/opt/curaengine512/python \
    OMP_NUM_THREADS=2
# The engine must answer, or the image is broken.
RUN /opt/curaengine/CuraEngine help 2>&1 | grep -q "Cura_SteamEngine version 4.13.2"
RUN /opt/curaengine512/run-engine help 2>&1 | grep -q "Cura_SteamEngine version 5.12.0"
RUN python -c "import pyDulcificum as du; assert '\"move\"' in du.gcode_2_miracle_jtp(';LAYER:0\nG1 X1 Y1 Z0.2 E1\n', nb_extruders=1)"
WORKDIR /app
COPY engine/resolve.py engine/run.py engine/test_resolve.py /app/engine/
COPY engine/reference /app/engine/reference
COPY engine/res512 /app/engine/res512
COPY profiles/neptune /app/profiles/neptune
COPY profiles/neptune4plus /app/profiles/neptune4plus
COPY profiles/neptune2 /app/profiles/neptune2
COPY profiles/replicatorplus /app/profiles/replicatorplus
COPY profiles/davinci /app/profiles/davinci
COPY container/server.py container/pause.py container/makerbot.py container/xyz.py container/arm_values.json container/class_defaults.json /app/
# The AppImage's own 4.13.2 files (and the Neptune's 5.12 files) must resolve to exactly the checked
# references, or stop here.
RUN python /app/engine/test_resolve.py
# A non-root user for the service (the AppImage's folders were root-only; made readable above).
RUN useradd --system --no-create-home slicer
USER slicer
EXPOSE 8080
CMD ["python", "/app/server.py"]
