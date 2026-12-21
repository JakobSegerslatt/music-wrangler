# Musikquiz

Turns songs into music quiz clips that are harder to recognize. The app fetches a song from a YouTube link, a Spotify playlist or an uploaded file, splits it into vocals, drums, bass and other with Demucs, and lets you remove the vocals and add echo, crowd noise and more. Songs are grouped into playlists. The admin view sets up each clip, and the quiz view plays them one at a time with the answer hidden. Clips can be exported as mp3.

The UI is in Swedish.

## Running

```sh
npm start
```

Then open <http://localhost:4200> on this computer. The web app also listens on the local network, so a phone or another computer on the same wifi reaches it at `http://<the computer's ip>:4200`. The API on port 8000 stays on this computer, and the web app forwards requests to it.

## Installing on a new computer

Requires Node and either Windows with Python 3.11 and an Nvidia GPU, or macOS with [uv](https://docs.astral.sh/uv/) (`brew install uv`), which fetches Python 3.11 itself. On a Mac the splitting runs on the GPU through MPS. Without an Nvidia card or a Mac it runs on the CPU, which is much slower.

```sh
npm install
npm run setup
```

`npm run setup` creates `apps/api/.venv` and installs PyTorch, Demucs, yt-dlp and ffmpeg there. That is just over 4 GB on Windows, less on macOS. The first time a song is split, the Demucs model is also downloaded to `~/.cache/huggingface`.

## Layout

The repo is an Nx monorepo with two projects.

| Project | Folder | Contents |
| --- | --- | --- |
| `web` | `apps/web` | The React app. Effects run in the browser with Web Audio, see `src/audio/engine.ts`. |
| `api` | `apps/api` | The Python server (FastAPI). Fetches audio with yt-dlp and splits it with Demucs. |

Songs, split stems and playlists are stored in `data`, which is not in git. A song takes about 40 MB per minute.

## Spotify

Pasting a Spotify playlist link creates a playlist in the app, with each song fetched from YouTube. It needs a Spotify app from <https://developer.spotify.com/dashboard> with the redirect URI `http://127.0.0.1:4200/api/spotify/callback`, and its keys in `.env` at the repo root:

```sh
SPOTIFY_CLIENT_ID=...
SPOTIFY_CLIENT_SECRET=...
```

## When YouTube stops working

YouTube changes often, and yt-dlp then needs an update:

```sh
# Windows
apps\api\.venv\Scripts\python.exe -m pip install --upgrade "yt-dlp[default]"
# macOS
uv pip install --python apps/api/.venv --upgrade "yt-dlp[default]"
```

If it still fails, upload the song as a file instead.

## Custom crowd sounds

Put audio files in `data/ambience`. They show up in the Publikljud list when the page reloads. The two that ship with the app are described in `apps/api/assets/ambience/README.md`.

## Deploying to Railway

The `Dockerfile` at the repo root builds one image in which the API also serves the built web app. Railway has no GPU, so Demucs runs on the CPU, which is much slower.

`.railway/railway.ts` describes the service, the volume and the variables as code. It needs Railway CLI 5.42.1 or newer:

```sh
railway login
railway link
railway config plan   # preview
railway config apply
```

It keeps the values you set under Variables in Railway for `MUSIKQUIZ_PASSWORD` and the Spotify keys, so set them there. A generated `*.up.railway.app` domain can't be declared there, so generate one under Settings, Networking.

To set it up by hand instead:

1. Create a project from the GitHub repo. Railway finds the `Dockerfile`.
2. Add a volume mounted at `/data`. Without it, songs and playlists are lost on every deploy.
3. Generate a domain under Settings, Networking.
4. Set these variables:

   | Variable | Value |
   | --- | --- |
   | `MUSIKQUIZ_PASSWORD` | Anything. The browser asks for it, and the user name is ignored. Leave it out and anyone with the address can use the app. |
   | `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` | From the Spotify app. |
   | `SPOTIFY_REDIRECT_URI` | `https://<your domain>/api/spotify/callback`. Add the same URI in the Spotify app. |

YouTube often blocks downloads from cloud servers. Uploaded files and songs already split keep working.

To try the image locally:

```sh
docker build --platform linux/amd64 -t musikquiz .
docker run -p 8000:8000 -v "$PWD/data:/data" -e MUSIKQUIZ_PASSWORD=test musikquiz
```
