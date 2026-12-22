import { startDevServer } from './dev-server-pglite.ts';

startDevServer().catch((err) => {
  console.error('Fatal error starting dev server:', err);
  process.exit(1);
});

