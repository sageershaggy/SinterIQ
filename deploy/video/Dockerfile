FROM mcr.microsoft.com/playwright:v1.63.0-noble
LABEL com.zengineering.app=imt-video
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core python3-venv tini && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/py && /opt/py/bin/pip install --no-cache-dir kokoro-onnx==0.6.1 soundfile==0.14.0 \
 && mkdir -p /opt/voice \
 && curl -fsSL -o /opt/voice/kokoro.onnx https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.fp16.onnx \
 && curl -fsSL -o /opt/voice/voices.bin https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin \
 && echo 'c1610a859f3bdea01107e73e50100685af38fff88f5cd8e5c56df109ec880204  /opt/voice/kokoro.onnx' | sha256sum -c - \
 && echo 'bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d  /opt/voice/voices.bin' | sha256sum -c - \
 && chmod 644 /opt/voice/*
WORKDIR /app
RUN npm init -y >/dev/null && npm pkg set type=module && npm install --omit=dev --no-audit --no-fund playwright@1.63.0
COPY shared/drawing.ts shared/intro-video-limits.ts shared/flow-kit.ts shared/flow-timing.ts ./shared/
COPY services/video/ ./services/video/
ENV PYTHON=/opt/py/bin/python VOICE_TMP=/run/voice PROFILE=/tmp/profile WORK_DIR=/tmp/work WORKERS=2 HOME=/tmp PYTHONDONTWRITEBYTECODE=1
USER pwuser
ENTRYPOINT ["/usr/bin/tini", "--", "node", "services/video/server.mjs"]
