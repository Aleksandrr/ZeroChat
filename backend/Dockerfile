# zerochat backend — Fastify API + WebSocket gateway
#
# Build:  docker build -t zerochat-backend ./backend
# Run:    see ../docker-compose.yml (compose is the entry point)
#
# Runtime contract (verified locally by scripts/e2e-docker-path.sh):
#   - startup command applies migrations first: npx prisma migrate deploy
#   - server runs compiled ESM output: node dist/server.js, NODE_ENV=production
#   - native deps (argon2, sharp, prisma engines) ship prebuilt linux-x64
#     binaries — no compiler toolchain is needed inside the image

# ---------- build stage: compile TypeScript ----------
FROM node:24-slim AS build
WORKDIR /app

# deps first for layer caching
COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps --no-audit --no-fund

# the generated Prisma client is required by tsc
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN npx prisma generate

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---------- runtime stage ----------
FROM node:24-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
# --legacy-peer-deps: npm ci --omit=dev hits an npm validation bug where
# peer deps of omitted dev-tree packages (prisma studio -> radix -> react)
# are demanded from the lock ("Missing: react@19.3.1 from lock file").
RUN npm ci --omit=dev --legacy-peer-deps --no-audit --no-fund

# prisma CLI is a PRODUCTION dependency (package.json): the container start
# command runs `prisma migrate deploy` and prisma.config.ts loads
# 'prisma/config' — both need the package in /app/node_modules.
COPY prisma.config.ts ./
COPY prisma ./prisma
RUN npx prisma generate

COPY --from=build /app/dist ./dist

# uploaded media lives here — mount a volume via docker-compose
RUN mkdir -p /app/uploads

EXPOSE 3001
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/server.js"]
