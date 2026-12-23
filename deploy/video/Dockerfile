FROM mcr.microsoft.com/playwright:v1.63.0-noble
LABEL com.zengineering.app=imt-video
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3-venv tini && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/py && /opt/py/bin/pip install --no-cache-dir kokoro-onnx==0.6.1 soundfile==0.14.0 \
 && mkdir -p /opt/voice \
 && curl -fsSL -o /opt/voice/kokoro.onnx https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx \
 && curl -fsSL -o /opt/voice/voices.bin https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin \
 && chmod 644 /opt/voice/*
WORKDIR /app
RUN npm init -y >/dev/null && npm pkg set type=module && npm install --omit=dev --no-audit --no-fund playwright@1.63.0
COPY shared/drawing.ts ./shared/
COPY services/video/ ./services/video/
ENV PYTHON=/opt/py/bin/python PROFILE=/tmp/profile WORK_DIR=/tmp/work WORKERS=2 HOME=/tmp PYTHONDONTWRITEBYTECODE=1
USER pwuser
ENTRYPOINT ["/usr/bin/tini", "--", "node", "services/video/server.mjs"]
