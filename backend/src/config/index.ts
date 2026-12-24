export const config = {
  // Server configuration
  server: {
    port: process.env['PORT'] || 3001,
    host: process.env['HOST'] || '0.0.0.0',
    cors: {
      origin: process.env['FRONTEND_URL'] || 'http://localhost:3000',
      credentials: true,
    },
  },

  // JWT configuration
  jwt: {
    secret: process.env['JWT_SECRET'] || 'dev-jwt-secret-do-not-use-in-production',
    expiresIn: process.env['JWT_EXPIRES_IN'] || '15m',
    refreshExpiresIn: process.env['JWT_REFRESH_EXPIRES_IN'] || '30d',
  },

  // Database configuration
  database: {
    url: process.env['DATABASE_URL'] || 'postgresql://localhost:5432/zerochat',
    ssl: process.env['NODE_ENV'] === 'production' ? { rejectUnauthorized: false } : false,
  },

  // Security configuration
  security: {
    bcryptRounds: 12,
    maxLoginAttempts: 5,
    lockoutDuration: 15 * 60 * 1000, // 15 minutes
    passwordMinLength: 8,
    passwordMaxLength: 128,
    sessionTimeout: 24 * 60 * 60 * 1000, // 24 hours
  },

  // WebSocket configuration
  websocket: {
    path: '/ws',
    heartbeatInterval: 30000, // 30 seconds
    maxConnections: 1000,
    messageSizeLimit: 1024 * 1024, // 1MB (legacy field — kept for back-compat)
    /**
     * C8: hard cap on a single WS frame.
     *
     * SECURITY (audit rec. P1-2, Task 16 report §5.3/§7): 25 MB, down from
     * the historical 150 MB. Large attachments no longer travel inline as
     * base64 inside the encrypted message JSON — the frontend streams them
     * through POST /api/media and references them by mediaId (see
     * services/media.ts). Inline base64 remains only for small attachments,
     * with the client accounting for the multi-device ciphertext fan-out,
     * so 25 MB is generous headroom while cutting the JSON.parse memory
     * amplitude from hundreds of MB to tens. Absurd frames are still
     * rejected at the socket layer before the JSON parser touches them.
     */
    wsMaxPayload: 25 * 1024 * 1024, // 25 MB
    // Per-user concurrent device cap (C7).
    maxDevicesPerUser: 10,
  },

  // File upload configuration
  upload: {
    maxFileSize: 10 * 1024 * 1024, // 10MB
    allowedTypes: [
      'image/jpeg',
      'image/png',
      'image/gif',
      'image/webp',
      'application/pdf',
      'text/plain',
      'application/json',
    ],
    uploadPath: process.env['UPLOAD_PATH'] || './uploads',
  },

  // Rate limiting
  rateLimit: {
    max: 100,
    timeWindow: 60000, // 1 minute
  },

  // File message rate limiting (Stage 5 - File Sharing)
  fileRateLimits: {
    maxPayloadSize: 100 * 1024 * 1024,    // 100 MB per message
    messagesPerMinute: 10,                 // 10 file messages per minute
    bytesPerHour: 500 * 1024 * 1024,       // 500 MB per hour
    sizeMismatchTolerance: 0.1,            // 10% tolerance for declared size
  },

  // Redis configuration
  redis: {
    url: process.env['REDIS_URL'] || null,
    enabled: !!process.env['REDIS_URL'],
    keyPrefix: 'zerochat:',
    sessionTTL: 3600, // 1 hour
    cacheTTL: 300, // 5 minutes
  },

  // LiveKit SFU configuration (unified calls: 1:1 + groups).
  // Read at module load; call-time env resolution for tests lives in
  // services/livekit.ts (resolveLiveKitCredentials).
  livekit: {
    /** true only when both API key and secret are present. */
    enabled: Boolean(process.env['LIVEKIT_API_KEY'] && process.env['LIVEKIT_API_SECRET']),
    apiKey: process.env['LIVEKIT_API_KEY'] ?? null,
    apiSecret: process.env['LIVEKIT_API_SECRET'] ?? null,
    /** ws(s):// URL of the livekit-server FOR CLIENTS. */
    url: process.env['LIVEKIT_URL'] ?? 'ws://localhost:7880',
    /** How long a minted token allows joining the room. */
    tokenTtl: 2 * 60 * 60, // 2 hours (reconnect window)
  },

  // Logging configuration
  logging: {
    level: process.env['LOG_LEVEL'] || 'info',
    format: 'json',
  },
};

export type Config = typeof config;