# Docker deployment (shared DEV infrastructure)

This Compose project runs only the PB Audit GPS application services:

- `web`: Nginx serving the built React application and proxying `/api` to the API.
- `api`: NestJS API.
- `video-worker`: FastAPI video/CV worker.

PostgreSQL and Redis are intentionally **not** defined here. They remain owned by the separate Infrastructure Compose project and are reached through the external Docker network `database-network`.

## First-time setup

1. Ensure the Infrastructure DEV services are running and healthy.
2. Ensure the external Docker network `database-network` exists.
3. Copy `.env.example` to `.env`.
4. Set `DATABASE_URL` to the DEV database at `postgres-dev:5432/gps_audit` and `REDIS_URL` to `redis-dev:6379`, using the credentials configured in Infrastructure. URL-encode reserved characters in URL credentials.
5. Build and start the application:

   ```bash
   docker compose config
   docker compose up -d --build
   ```

6. Open `http://localhost:8080`.

## Persistent application files

Application batch data and video evidence are persisted under `storage/app-data` on the host. CV model files are mounted from `storage/cv-models`.

## Important

- Do not run `docker compose down -v` as part of routine updates.
- This Compose file does not create, initialize, migrate, or delete PostgreSQL/Redis databases or volumes.
- Use the DEV credentials and DEV services for this project until application validation is complete.
- The API uses the `pg` Node.js driver and its SQL schema/bootstrap logic; this project does not use Prisma.
