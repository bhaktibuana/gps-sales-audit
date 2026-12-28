# Release v1.7.34

## Changes
- Navbar environment label now reads `VITE_APP_ENV` and displays Development or Production.
- Frontend Docker image receives `VITE_APP_ENV` as a build argument.
- Login username input starts empty instead of prefilled with `admin`.

## Environment configuration
DEV `.env`:
```env
VITE_APP_ENV=development
```

PROD `.env`:
```env
VITE_APP_ENV=production
```

Because Vite embeds this value during build, rebuild the web image after changing it:
```bash
docker compose up -d --build web
```
