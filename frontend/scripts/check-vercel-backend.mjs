const value = process.env.SCHEDULER_BACKEND_URL ?? '';
const backend = URL.parse(value);
const hostname = backend?.hostname.replace(/\.$/, '');
const loopback = hostname === 'localhost' || hostname?.endsWith('.localhost')
  || /^127(\.\d{1,3}){3}$/.test(hostname) || hostname === '[::1]' || hostname === '0.0.0.0';

if (!backend || backend.protocol !== 'https:' || value !== backend.origin || loopback) {
  console.error('Set SCHEDULER_BACKEND_URL to the public HTTPS origin of the Scheduler backend, without a trailing slash.');
  process.exitCode = 1;
}
