const backendUrl = process.env.SCHEDULER_BACKEND_URL?.trim();
const originError = 'Set SCHEDULER_BACKEND_URL to the public HTTPS origin of the Scheduler backend.';

if (!backendUrl) throw new Error(originError);

let backend;
try {
  backend = new URL(backendUrl);
} catch {
  throw new Error(originError);
}

const hostname = backend.hostname.replace(/\.$/, '');
const loopback = hostname === 'localhost' || hostname.endsWith('.localhost')
  || /^127(\.\d{1,3}){3}$/.test(hostname) || hostname === '[::1]' || hostname === '0.0.0.0';
if (backend.protocol !== 'https:' || backend.href !== `${backend.origin}/` || loopback) {
  throw new Error(originError);
}

const apiRoute = '/api/v1/:path*';

export const config = {
  framework: 'vite',
  installCommand: 'npm ci',
  buildCommand: 'npm run typecheck && npm run build',
  outputDirectory: 'dist',
  rewrites: [{ source: apiRoute, destination: `${backend.origin}${apiRoute}` }],
  headers: [{
    source: apiRoute,
    headers: [
      { key: 'Cache-Control', value: 'private, no-store' },
      { key: 'x-vercel-enable-rewrite-caching', value: '0' },
    ],
  }],
};
