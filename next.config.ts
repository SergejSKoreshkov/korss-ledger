import type {NextConfig} from 'next';

const config: NextConfig = {
  ...(process.env.VERCEL ? {} : {output: 'standalone'}),
  turbopack: {root: process.cwd()},
  outputFileTracingRoot: process.cwd(),
  poweredByHeader: false,
  serverExternalPackages: ['@prisma/client']
};

export default config;
