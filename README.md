# Chrona

Chrona is a quiet, self-hostable journal for daily notes and progress. Write in Markdown, keep attachments as their original bytes, and organize everything by date. The resulting files can travel with you and open in any Markdown editor.

## Screenshots

| Desktop · Light | Mobile · Dark |
| --- | --- |
| <img src="docs/screenshots/desktop.png" width="580" alt="Chrona’s diary editor in the light theme"> | <img src="docs/screenshots/mobile.png" width="200" alt="Chrona’s diary editor on a phone in the dark theme"> |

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

```sh
npm run typecheck
npm test
npx playwright install chromium
npm run test:browser
```

## Self-host with Docker

### Local only

```sh
docker compose up --build
```

Open `http://localhost:8080`. By default, the server binds to loopback and leaves the WebDAV proxy disabled. Put Chrona behind HTTPS for installation from another device.

### Require sign-in

Set `CHRONA_INGRESS_USERNAME`, `CHRONA_INGRESS_PASSWORD` (at least 16 characters), and the exact `CHRONA_PUBLIC_ORIGIN` from [`.env.example`](.env.example). The password initializes the account on first boot. Keep the variable set to enable sign-in and use **Settings → Chrona session → Change password** for later changes. A password change refreshes your current session and signs out other devices. Sessions last up to 12 hours and end when the server restarts.

Compose keeps account settings in the `chrona_data` volume at `/data`. Back up this volume and keep backups private. If you provide a `CHRONA_DATA_KEY` as 64 hexadecimal characters, keep a secure copy of that key with your recovery information. Otherwise, Chrona creates a private key file in the volume. With sign-in enabled, opening Chrona requires a connection to the host. Local notes and backups remain in browser storage.

### Nextcloud through the WebDAV proxy

Copy [`.env.example`](.env.example) to `.env` and fill in the Nextcloud example. Set the exact public origin, configure HTTPS ingress, and choose a dedicated Chrona ingress username and password. The ingress login protects access to the proxy and the hosted app.

In Chrona, select **Settings → WebDAV**, choose the proxy target, and enter the Nextcloud username and app password. The configured root folder must already exist in Nextcloud. Use **Test Connection** before activating the workspace. [Proxy configuration and limits](docs/ARCHITECTURE.md#run-phase-2)

Choose **Save to Chrona account** to open the same WebDAV workspace automatically on new devices after signing in. The server encrypts the App Password on disk and sends it to the configured WebDAV server on your behalf. You can update or clear the saved profile in Settings. Direct WebDAV supports session-only access and optional browser storage.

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
