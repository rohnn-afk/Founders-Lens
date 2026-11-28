// Database tooling configuration. The Prisma CLI reads schema and migration
// paths here. The runtime API constructs its database client separately.

import { defineConfig } from 'prisma/config';

// Generation and validation work offline without database credentials.
// Only the guarded database tool supplies URLs for migration execution.
const migrationUrl = process.env['MIGRATION_DATABASE_URL'];
const shadowDatabaseUrl = process.env['SHADOW_DATABASE_URL'];

export default defineConfig({
  schema: 'apps/api/prisma/schema.prisma',
  migrations: { path: 'apps/api/prisma/migrations' },
  ...(migrationUrl ? {
    datasource: {
      url: migrationUrl,
      ...(shadowDatabaseUrl ? { shadowDatabaseUrl } : {})
    }
  } : {})
});
