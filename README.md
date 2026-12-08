# Chrona

[![CI](https://github.com/PandiMusR/Chrona/actions/workflows/ci.yml/badge.svg)](https://github.com/PandiMusR/Chrona/actions/workflows/ci.yml)

Chrona is a quiet, self-hostable journal for daily notes and progress. Write in Markdown, keep attachments as their original bytes, and organize everything by date. The resulting files can travel with you and open in any Markdown editor.

**[Try Live Demo](https://pandimusr.github.io/Chrona/)** — runs 100% locally in your browser with offline PWA support (no server or account required).

## Screenshots

| Desktop · Light | Mobile · Dark |
| --- | --- |
| <img src="docs/screenshots/desktop.png" width="580" alt="Chrona’s Diary editor in the warm paper Light theme"> | <img src="docs/screenshots/mobile.png" width="200" alt="Chrona’s Progress editor on a phone in the matte charcoal Dark theme"> |

## Writing and attachments

The borderless Markdown editor has a 700 px desktop writing measure and a compact toolbar for **Write**, **Preview**, formatting, and attachments. Browser spellcheck is off (`spellcheck="false"`) for mixed-language notes. Switch between warm paper **Light**, matte charcoal **Dark**, and **System** in Settings. System is the default. The Settings title and close button stay visible as the dialog scrolls.

Paste an image or file with **Ctrl+V** (**⌘V** on macOS), drop it onto the editor or the **Attach file or photo** dialog, or use the file picker. The dialog shows the filename, size, and an image thumbnail when available. Focus moves to **Caption**, where **Enter** attaches the file with or without a caption. Text pastes still go into the editor.

Chrona keeps the original bytes. For unnamed clipboard images it uses the MIME type to choose `.png`, `.jpg`, `.webp`, or `.gif`. All three attachment methods use the same date and time naming, with suffixes such as `_01` for additional files in the same minute.

## Storage

Choose a provider on first run. The editor and file layout work the same way in each mode.

| Mode | Where your files live |
| --- | --- |
| **Local (Offline)** | IndexedDB on this browser. Use ZIP backup in Settings to export or restore notes and original attachments. |
| **WebDAV** | A folder on Nextcloud or another WebDAV server. Connect directly over HTTPS or use the optional Docker proxy when the server restricts cross-origin requests. |
| **Google Drive** | A dedicated folder in My Drive. Chrona uses Google Identity Services and the per-file `drive.file` scope. Open Google Drive in Settings to connect. |

```text
Diary/2026/12-Desember/2026-12-04.md
Diary/2026/12-Desember/attachments/2026-12-04_2302.png
Progress/2026/12-Desember/2026-12-04.md
```

## Local development

Use Node.js 22.19 or later in the 22.x line.

```sh
npm ci
npm run dev
```

To try the installable production PWA and its service worker, run `npm run build` followed by `npm start`. The Hono server listens on port 8080 by default.

### Verification

```sh
npm run typecheck
npm test
npx playwright install chromium
npm run test:browser
```

`npm run test:browser` runs a production build and starts Hono for the Chromium suite. On Linux, Playwright can also install the browser’s system dependencies. [Playwright browser setup](https://playwright.dev/docs/browsers)

## Self-host with Docker

### Quick start (prebuilt image)

```sh
docker run --rm -p 127.0.0.1:8080:8080 -v chrona_data:/data ghcr.io/pandimusr/chrona:latest
```

Open `http://localhost:8080`. Multi-arch images (`linux/amd64` and `linux/arm64`) are published to GHCR on release tags.

### Local only (build with Compose)

```sh
docker compose up --build
```

Open `http://localhost:8080`. With the default configuration, Compose publishes the service on loopback and leaves sign-in and the WebDAV proxy disabled. Use an HTTPS reverse proxy when accessing the PWA from another device.

### Require sign-in

On a fresh setup, copy [`.env.example`](.env.example) to `.env`. Set `CHRONA_INGRESS_USERNAME`, `CHRONA_INGRESS_PASSWORD` (at least 16 characters), and `CHRONA_PUBLIC_ORIGIN` to the exact origin you open in the browser. Run `docker compose up --build` to apply the configuration. Chrona serves its own sign-in page even in a deployment without WebDAV.

The sign-in page and Settings password fields have visibility toggles. Chrona uses a signed `HttpOnly; SameSite=Lax` session cookie with `Secure` on HTTPS. Sessions last up to 12 hours and end when the server restarts. **Sign out** is under **Settings → Chrona session**.

The environment password initializes the account on first boot. Keep the variable set to enable sign-in and use **Settings → Chrona session → Change password** for later changes. Changing it in Settings refreshes the current session and revokes every previous session.

Compose mounts account state as `chrona_data:/data`. Keep volume backups private and preserve `CHRONA_DATA_KEY` with your recovery information if you configure it as 64 hexadecimal characters. Otherwise, Chrona creates a private key file in the volume. Opening a sign-in-enabled deployment requires a connection to the host. Local notes stay in browser storage.

### Nextcloud through the WebDAV proxy

Enable sign-in and fill in the Nextcloud target in [`.env.example`](.env.example) using your `.env` file. Run `docker compose up --build` to apply it. The configured root folder must already exist in Nextcloud, and the Chrona sign-in protects access to the proxy and hosted app. Use `docker compose --env-file .env.example config --quiet` to validate the checked-in example or `docker compose config --quiet` to validate your own configuration.

In **Settings → Workspace**, choose **WebDAV**, select the proxy target under **Connection route**, and enter the Nextcloud username and App Password. Use **Test Connection** before activating the workspace. [Proxy configuration and limits](docs/ARCHITECTURE.md#run-phase-2)

Choose **Save to Chrona account** and **Save and use WebDAV** to open the same workspace automatically on new devices after signing in. Chrona encrypts the App Password with AES-256-GCM at rest. The Hono proxy supplies the credential upstream, and browsers receive only the saved profile’s connection details. Settings lets you update or clear the profile and shows **Connected** after checking a saved account workspace. Direct WebDAV supports session-only credentials and optional browser storage.

For Nextcloud behind Cloudflare, the proxy requests `Accept-Encoding: identity` on upstream GET and HEAD requests and forwards `OC-ETag`. Chrona can use a strong `OC-ETag` or confirm the opaque tag of a weak `ETag` with a file `PROPFIND` before a conditional write. For `423 Locked`, close the file in Nextcloud Text or unlock it on the server, then retry in Chrona. [WebDAV write conditions](docs/ARCHITECTURE.md#direct-requests-and-write-conditions)

## Google Drive setup

1. Create a Google Cloud project and enable the Google Drive API. Configure the OAuth consent screen with `https://www.googleapis.com/auth/drive.file`. For an external app in Testing, add the intended Google accounts as test users. [Drive authentication and scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
2. Create a **Web application** OAuth client. Register the exact Chrona site origin under **Authorized JavaScript origins**, including its port when applicable. Examples are `http://localhost:5173` for Vite development and `https://chrona.example.com` for a hosted deployment. [Google Identity Services setup](https://developers.google.com/identity/oauth2/web/guides/get-google-api-clientid)
3. Supply the public Client ID as `GOOGLE_CLIENT_ID` for Docker or Hono, `VITE_GOOGLE_CLIENT_ID` for a static Vite build, or **Client ID override** in Settings.
4. Set a root folder name and sign in. Chrona creates or reopens its dedicated folder. Access tokens stay in browser memory. After expiry, sign in again from the editor to retry pending saves against the same folder.

Drive allows duplicate names. Chrona reports them before choosing a file. Its revision checks run before writes, so closely timed writes can still race. [Drive data and conflict handling](docs/ARCHITECTURE.md#phase-3--google-drive)

## Project docs

- [Product requirements](docs/PRD.md)
- [Architecture and deployment](docs/ARCHITECTURE.md)

Released under the [MIT License](LICENSE).
