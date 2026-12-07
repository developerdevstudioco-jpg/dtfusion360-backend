# DT-Fusion
Backend Repository

## API rate limits

The server limits each client to 300 API requests per 15-minute window. Authentication endpoints also allow no more than 10 failed attempts per 15-minute window. Successful authentication requests do not consume the stricter authentication quota.

Override the defaults with environment variables:

```env
RATE_LIMIT_WINDOW_MS=900000
RATE_LIMIT_MAX=300
AUTH_RATE_LIMIT_WINDOW_MS=900000
AUTH_RATE_LIMIT_MAX=10
```

Rejected requests return HTTP `429` with a JSON message, `retryAfterSeconds`, and standard rate-limit response headers.

## Production deployment with ClamAV

The backend Docker image installs ClamAV, updates its virus definitions at
startup, and keeps the definitions current in the background. Uploads fail
closed when an antivirus scan cannot be completed.

For the existing Render backend service:

1. Change the service runtime from **Node** to **Docker**. If Render does not
   allow changing the runtime, create a Docker web service for the same repo.
2. When the repository root is the parent project, set the Dockerfile path to
   `./DT-Fusion-main/Dockerfile` and the Docker build context to
   `./DT-Fusion-main`. If `DT-Fusion-main` is already the Render root directory,
   use `./Dockerfile` and `.` instead.
3. Preserve the service's existing environment variables and secrets.
4. Set the health-check path to `/health`, then deploy.

The image supplies these security settings, so they do not need to be added in
the Render dashboard:

```env
CLAMAV_COMMAND=/usr/bin/clamscan
UPLOAD_VIRUS_SCAN_MODE=required
```

The first startup can take longer while `freshclam` downloads the current virus
signature database. Do not set `UPLOAD_VIRUS_SCAN_MODE=optional` in production.
