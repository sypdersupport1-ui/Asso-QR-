import { startSupabaseDevServer } from './dev-server-supabase.ts';

startSupabaseDevServer().catch((err) => {
  console.error('Fatal error starting Supabase development server:', err.message);
  process.exit(1);
});

