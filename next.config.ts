import type { NextConfig } from 'next';
const config: NextConfig = { output: 'standalone', turbopack: {root:process.cwd()}, outputFileTracingRoot:process.cwd(), poweredByHeader: false, serverExternalPackages: ['@prisma/client'], experimental: { serverActions: { bodySizeLimit: '15mb' } } };
export default config;
