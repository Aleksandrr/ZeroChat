import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: './prisma/schema.prisma',
  migrations: {
    path: './prisma/migrations',
  },
  datasource: {
    // Placeholder fallback keeps `prisma generate` working in Docker build
    // stages and CI where no real DATABASE_URL exists yet: the client
    // generator never connects, it only needs a syntactically valid URL.
    url:
      process.env.DATABASE_URL ??
      'postgresql://postgres:postgres@localhost:5432/zerochat',
  },
});
