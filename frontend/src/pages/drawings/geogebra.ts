import type { APIRoute } from 'astro';
import { GEOGEBRA_FRAME_VERSION, geogebraFrame } from '../../lib/geogebra.mjs';

const CSP = [
  "default-src 'self' https://www.geogebra.org https://cdn.geogebra.org",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.geogebra.org https://cdn.geogebra.org",
  "style-src 'self' 'unsafe-inline' https://www.geogebra.org https://cdn.geogebra.org",
  "img-src 'self' data: blob: https://www.geogebra.org https://cdn.geogebra.org",
  "font-src 'self' data: https://www.geogebra.org https://cdn.geogebra.org",
  "connect-src 'self' https://www.geogebra.org https://cdn.geogebra.org",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ');

export const GET: APIRoute = ({ url }) => {
  const isCurrentVersion = url.searchParams.get('v') === GEOGEBRA_FRAME_VERSION;
  return new Response(geogebraFrame(null, ''), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': isCurrentVersion
        ? 'public, max-age=31536000, immutable'
        : 'no-cache, no-store, must-revalidate',
      'Content-Security-Policy': CSP,
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    },
  });
};
