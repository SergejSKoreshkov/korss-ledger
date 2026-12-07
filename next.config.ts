import type {NextConfig} from 'next';

const config: NextConfig = {
  ...(process.env.VERCEL ? {} : {output: 'standalone'}),
  turbopack: {root: process.cwd()},
  outputFileTracingRoot: process.cwd(),
  async rewrites(){return [{source:"/.well-known/oauth-protected-resource/mcp",destination:"/mcp/resource"},{source:"/.well-known/oauth-protected-resource",destination:"/mcp/resource"},{source:"/.well-known/oauth-authorization-server",destination:"/mcp/metadata"}];},
  async headers(){return [{source:'/:path*',headers:[
    {key:'X-Content-Type-Options',value:'nosniff'},
    {key:'Referrer-Policy',value:'no-referrer'},
    {key:'X-Frame-Options',value:'DENY'},
    {key:'Cross-Origin-Opener-Policy',value:'same-origin'},
    {key:'Permissions-Policy',value:'camera=(), microphone=(), geolocation=(), payment=(), usb=()'},
    {key:'Strict-Transport-Security',value:'max-age=63072000; includeSubDomains'}
  ]}];},
  poweredByHeader: false,
  serverExternalPackages: ['@prisma/client']
};

export default config;
