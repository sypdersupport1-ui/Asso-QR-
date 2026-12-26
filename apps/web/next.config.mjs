import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@asso/api-client'],
  distDir: process.env.NEXT_DIST_DIR || '.next',
  eslint: {
    ignoreDuringBuilds: true,
  },
  async rewrites() {
    // Under Vercel Services, top-level vercel.json routes API paths directly to `api`.
    // Skip Next.js proxy rewrites on Vercel unless INTERNAL_API_URL is explicitly provided.
    if (process.env.VERCEL === '1' && !process.env.INTERNAL_API_URL) {
      return [];
    }
    const apiBase = (
      process.env.INTERNAL_API_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      'http://127.0.0.1:4010'
    ).replace(/\/$/, '');
    return [
      {
        source: '/customer/v1/:path*',
        destination: `${apiBase}/customer/v1/:path*`,
      },
      {
        source: '/staff/v1/:path*',
        destination: `${apiBase}/staff/v1/:path*`,
      },
      {
        source: '/admin/v1/:path*',
        destination: `${apiBase}/admin/v1/:path*`,
      },
      {
        source: '/mock/:path*',
        destination: `${apiBase}/mock/:path*`,
      },
    ];
  },
  webpack: (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      '@asso/api-client': path.resolve(__dirname, '../../packages/api-client/src/index.ts'),
    };
    config.resolve.extensionAlias = {
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
    };
    return config;
  },
};

export default nextConfig;
