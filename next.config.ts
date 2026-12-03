import type {NextConfig} from 'next';

const config: NextConfig = {
  ...(process.env.VERCEL ? {} : {output: 'standalone'}),
  turbopack: {root: process.cwd()},
  outputFileTracingRoot: process.cwd(),
  async rewrites(){return [{source:"/.well-known/oauth-protected-resource/mcp",destination:"/mcp/resource"},{source:"/.well-known/oauth-protected-resource",destination:"/mcp/resource"},{source:"/.well-known/oauth-authorization-server",destination:"/mcp/metadata"}];},
  poweredByHeader: false,
  serverExternalPackages: ['@prisma/client']
};

export default config;
