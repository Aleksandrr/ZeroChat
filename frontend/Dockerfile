# zerochat frontend — Vite SPA served by nginx
#
# The app talks to the backend SAME-ORIGIN through this nginx container:
#   /api/* -> backend:3001   (plain HTTP proxy)
#   /ws    -> backend:3001   (websocket upgrade)
# That is why VITE_API_URL=/api (relative fetch works from any host) and
# VITE_WS_URL=/ws (WebSocketContext upgrades relative URLs to
# ws(s)://<page-host> from window.location — no hardcoded host needed).

# ---------- build stage: Vite production build ----------
FROM node:24-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps --no-audit --no-fund

COPY . .

# Bake frontend config at build time (override via compose build args)
ARG VITE_API_URL=/api
ARG VITE_WS_URL=/ws
ARG VITE_TURN_URL=
ARG VITE_TURN_USER=
ARG VITE_TURN_PASS=
ENV VITE_API_URL=$VITE_API_URL \
    VITE_WS_URL=$VITE_WS_URL \
    VITE_TURN_URL=$VITE_TURN_URL \
    VITE_TURN_USER=$VITE_TURN_USER \
    VITE_TURN_PASS=$VITE_TURN_PASS

# Binary assets are not in git (ADR-0002): fetch pinned ffmpeg core +
# decode PWA icons from b64 sidecars BEFORE the build (build-time network
# only — the runtime serves everything from our own origin).
RUN npm run prepare:assets

RUN npm run build

# ---------- runtime stage: nginx ----------
FROM nginx:1.29-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
