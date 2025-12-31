# OGP Online Management (React)

Standalone React UI folder intended to be dockerized later.

## Dev

```bash
npm install
npm run dev
```

## Configure API

In dev, Vite proxies `/api/*` to your admin API.

By default it proxies to `http://localhost:3001`.

Set `VITE_API_BASE` to override the proxy target.

Example:

```bash
export VITE_API_BASE=http://localhost:3001
```
