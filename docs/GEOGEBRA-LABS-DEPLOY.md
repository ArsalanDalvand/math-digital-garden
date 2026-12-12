# GeoGebra Interactive Labs — Production Isolation & Self-Hosted Mirror Guide

## 1. Isolated Viewer Subdomain (`PUBLIC_GEOGEBRA_VIEWER_ORIGIN`)

GeoGebra HTML5 applets run inside `<iframe sandbox="allow-scripts allow-same-origin">`. To prevent the iframe scripts from ever reading session cookies on the primary domain (`atomathix.ir`), **always** configure a separate cookieless origin in production:

```env
PUBLIC_GEOGEBRA_VIEWER_ORIGIN=https://ggb.atomathix.ir
```

In local development (`http://127.0.0.1:4321` / `http://localhost:4321`), `viewerOrigin()` automatically pairs `127.0.0.1` ↔ `localhost` so session cookies are isolated without extra setup. In non-local environments without `PUBLIC_GEOGEBRA_VIEWER_ORIGIN`, `resolveViewerPolicy()` drops `allow-same-origin` as a defensive fallback.

## 2. Self-Hosted GeoGebra HTML5 Bundle (`web3d` + `webSimple`)

Avoid runtime dependencies on external `cdn.geogebra.org` / `www.geogebra.org` servers by mirroring the bundle into `frontend/public/vendor/geogebra/` (ignored from Git):

```bash
pnpm vendor:geogebra
# Or offline/air-gapped via a pre-downloaded zip:
pnpm vendor:geogebra -- --archive /path/to/GeoGebra-HTML5-Bundle.zip
```

## 3. Recommended Nginx Configuration (`ggb.atomathix.ir` & `/vendor/geogebra/`)

```nginx
# Serve self-hosted GeoGebra viewer on a cookieless subdomain
server {
    listen 443 ssl http2;
    server_name ggb.atomathix.ir;

    # Reject any cookies on viewer origin
    proxy_hide_header Set-Cookie;

    location /drawings/geogebra {
        proxy_pass http://127.0.0.1:4321;
        proxy_set_header Host $host;
        add_header Cache-Control "public, max-age=3600, stale-while-revalidate=86400" always;
    }

    location /vendor/geogebra/ {
        alias /srv/math-digital-garden/frontend/public/vendor/geogebra/;
        brotli_static on;
        gzip_static on;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        add_header Cross-Origin-Resource-Policy "cross-origin" always;
    }

    location = /deployggb.js {
        alias /srv/math-digital-garden/frontend/public/deployggb.js;
        add_header Cache-Control "public, max-age=86400" always;
        add_header Cross-Origin-Resource-Policy "cross-origin" always;
    }
}
```

## 4. Build-Time Posters & Command Verification

```bash
pnpm labs:posters
pnpm labs:posters -- --verify-commands
```
