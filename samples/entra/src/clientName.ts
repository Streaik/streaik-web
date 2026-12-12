import type { EntraAuth } from './auth';

export function withEntraClientName(headersFor: EntraAuth['headers'], appName: string) {
  const name = appName.trim() || 'Streaik';
  // Fetch requires header values to be representable on the wire, even with Unicode branding.
  const clientName = `${/[^\x20-\x7e]/.test(name) ? encodeURIComponent(name.toWellFormed()) : name} (web)`;
  return async () => {
    const headers = new Headers(await headersFor());
    headers.set('X-Streaik-Client-Name', clientName);
    return headers;
  };
}
