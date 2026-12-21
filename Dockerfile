# The whole app in one image: the API also serves the built web app.
# Env: MUSIKQUIZ_PASSWORD, SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, SPOTIFY_REDIRECT_URI.
# Songs and lists live in /data, which needs a volume.
# Build for linux/amd64. sphn, a Demucs dependency, has no prebuilt arm64 wheel.

FROM node:22-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
RUN npm ci
COPY tsconfig.base.json ./
COPY apps/web apps/web
RUN cd apps/web && npx vite build

FROM python:3.11-slim
WORKDIR /app/apps/api
# yt-dlp needs a JavaScript runtime for YouTube.
COPY --from=web /usr/local/bin/node /usr/local/bin/node
COPY apps/api/requirements.txt ./
# No GPU in the cloud, so install the much smaller CPU build of PyTorch.
RUN torch=$(sed -nE 's/^torch==([0-9.]+).*/\1/p' requirements.txt | head -1) \
 && pip install --no-cache-dir "torch==$torch" --index-url https://download.pytorch.org/whl/cpu \
 && grep -vE '^(torch|--extra-index-url)' requirements.txt > /tmp/requirements.txt \
 && pip install --no-cache-dir -r /tmp/requirements.txt
# Bake the Demucs model into the image instead of downloading it on the first song.
RUN python -c "from demucs.pretrained import get_model; get_model('htdemucs')"
COPY apps/api ./
COPY --from=web /app/apps/web/dist /app/apps/web/dist
ENV MUSIKQUIZ_DATA=/data
CMD ["sh", "-c", "exec python -m uvicorn musikquiz_api.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
