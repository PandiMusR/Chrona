# Chrona architecture

React, TypeScript, Vite, and Tailwind render a mobile-first PWA. CodeMirror 6 edits raw Markdown. The application layer owns paths, note templates, save state, and attachment workflows. Storage adapters work with paths, original bytes, and revisions. Markdown files and their relative `attachments/` directories are the source of truth. See the [PRD](./PRD.md) for product behavior and Phase 1 acceptance.

## Repository layout

Create `src/`, `public/`, and test directories in Stage 2. Add server and remote provider paths in their delivery stages.

```text
docs/                       PRD and architecture
src/
  app/                      Routing, layout, provider selection, settings
  features/                 Diary, Progress, date navigation, backup screens
  editor/                   CodeMirror, GFM preview, checkbox source edits
  workspace/                Date/path rules, note and attachment services, save queue
  storage/                  StorageProvider, errors, IndexedDB and ZIP adapters
    webdav/                 WebDAV and transport adapters (Stage 3)
    gdrive/                 Google Drive adapter and OAuth (Stage 4)
  pwa/                      Service worker registration and update prompt
public/                     PWA icons
tests/                      Storage contracts and browser flows
server/                     Hono static hosting, proxy, public config (Stage 3+)
Dockerfile                  Multi-stage static build and non-root Node runtime (Stage 3)
docker-compose.yml          HTTPS ingress and optional proxy configuration (Stage 3)
```

## Storage contract

`StoragePath` is a validated, case-preserving path relative to a provider root. The workspace layer constructs it from safe segments and rejects absolute paths, traversal, and control characters. Adapters expose opaque revisions from the same snapshot as the file bytes. The component layer talks to the workspace service through React hooks.

```typescript
declare const pathBrand: unique symbol;
declare const revisionBrand: unique symbol;

type StoragePath = string & { readonly [pathBrand]: true };
type Revision = string & { readonly [revisionBrand]: true };

type StorageEntry =
  | { readonly kind: 'directory'; readonly path: StoragePath }
  | { readonly kind: 'file'; readonly path: StoragePath; readonly size: number; readonly revision: Revision | null };

interface FileSnapshot {
  readonly bytes: Blob;
  readonly revision: Revision | null;
}

type WriteCondition =
  | { readonly kind: 'create' }
  | { readonly kind: 'replace'; readonly expected: Revision };

interface FileWrite {
  readonly path: StoragePath;
  readonly bytes: Blob;
  readonly condition: WriteCondition;
}

interface DeleteCondition {
  readonly kind: 'delete';
  readonly expected: Revision;
}

interface FileDelete {
  readonly path: StoragePath;
  readonly condition: DeleteCondition;
}

type FileMutation = FileWrite | FileDelete;

interface DirectoryGuard {
  readonly directory: StoragePath | null;
  readonly entries: readonly StorageEntry[];
}

interface StorageProvider {
  list(directory: StoragePath | null, signal?: AbortSignal): Promise<readonly StorageEntry[]>;
  read(path: StoragePath, signal?: AbortSignal): Promise<FileSnapshot>;
  write(file: FileWrite, signal?: AbortSignal): Promise<Revision | null>;
  delete(path: StoragePath, condition: DeleteCondition, signal?: AbortSignal): Promise<void>;
  writeBatch?(files: readonly FileMutation[], signal?: AbortSignal,
    guards?: readonly DirectoryGuard[]): Promise<readonly (Revision | null)[]>;
}
```

- `list` returns immediate children. Pass `null` for the provider root. `write` creates parent directories as needed. `create` requires the path to be absent. `replace` requires the exact revision and treats disappearance as a conflict. A `null` revision means the adapter could not establish a safe write validator. Refresh the snapshot before attempting a subsequent edit.
- `delete` removes a file only when its revision matches. A missing or changed target conflicts. `writeBatch`, when available, checks revision conditions and any directory snapshots before committing the whole batch. It returns revisions in input order and `null` for deletions. Attachment cleanup updates the note and removes unreferenced bytes in the same local batch. Adapters report typed `conflict`, `not-found`, `offline`, `unauthorized`, `locked`, `quota`, `unsupported-condition`, and `io` errors. ZIP import/export has a separate local backup service.
- Keep one save queue per open note and carry the latest confirmed revision into the next write. Debounce typing by 500 ms. Queue checkbox and explicit save actions immediately. Flush on navigation and keep failed drafts available until resolved. Use the GFM syntax tree and a source range verified against the current editor buffer to patch just the checkbox marker. Use parsed top-level headings to insert entries and locate the attachment section, keeping fenced Markdown and unrelated text intact.

```mermaid
flowchart LR
    UI["Diary, Progress, Settings"] --> Workspace["Workspace service and save queue"]
    UI --> Editor["CodeMirror and GFM preview"]
    Editor --> Workspace
    Workspace --> Storage["StorageProvider"]
    Storage --> Local["LocalProvider / IndexedDB"]
    Storage --> DAV["WebDAVProvider / direct or Hono proxy"]
    Storage --> Drive["GDriveProvider / Drive API v3"]
    UI --> Backup["ZIP backup service"]
    Backup --> Local
```

## Phase 1 · Local provider and offline PWA

- Use IndexedDB via `idb`. Key files by path and list directories by scanning metadata with the matching path prefix. Store notes and attachments as `Blob`s with local revision IDs. Check revision and mutate in the same read/write transaction across tabs. Save an attachment and the updated note in one transaction. Allocate its suffix from same-minute sibling paths, retrying allocation after a create collision. Request `navigator.storage.persist()` on the first write when supported and surface the result in Settings. [StorageManager.persist](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist)
- Snapshot file paths and `Blob`s in a read transaction before exporting with zip.js. Write attachment ZIP entries with compression level `0`. For restore, validate the supported tree shape, archive paths, duplicates, checksums, and extracted sizes before promotion. Accept unencrypted ZIPs with up to 20,000 entries and 2 GiB of extracted data. Stage extracted blobs in IndexedDB and atomically promote them after rechecking active paths and import conflicts. Clean abandoned staging data when safe. [zip.js writer options](https://gildas-lormeau.github.io/zip.js/api/interfaces/ZipWriterAddDataOptions.html)
- Keep Markdown rendering local. Disable raw HTML, validate relative attachment paths against the note’s own `attachments/` directory, and resolve them only on click. Lazy-load the lightbox and fetch the selected blob. Use original raster pixels, supported browser audio/video, escaped text, or PDF.js canvas rendering without interactive PDF actions. Offer downloads for unsupported or failed previews. Revoke object URLs when the modal closes. [PDF.js setup](https://mozilla.github.io/pdf.js/getting_started/)
- Use `vite-plugin-pwa` with Workbox `generateSW` to precache the app shell and built assets needed for offline editing and preview, including lazy chunks used for offline editing and image previews. Load the first-page PDF renderer and worker only when a PDF is opened and cache those assets separately on demand. Original PDFs stay downloadable offline when the renderer is unavailable. Verify required assets are within the precache limits. Exclude `/api/` from navigation fallback and keep workspace files, OAuth, and WebDAV requests out of service worker caches. Prompt for an update after pending saves settle. Serve on HTTPS outside localhost. Validate installation on Android Chrome, iOS Safari via Add to Home Screen, and desktop Chromium. [Vite PWA guide](https://vite-pwa-org.netlify.app/guide/)

## Phase 2 · WebDAV and Docker

### Direct requests and write conditions

Settings accept HTTPS Base URL, root path, username, and app password. Default to session-only credentials for shared devices. Offer an explicit **Remember on this device** option for Nextcloud app passwords. Store the opt-in credential in origin-scoped IndexedDB, keyed to its endpoint and account. Explain that scripts running on the same origin can access remembered credentials. Provide **Forget credentials** and clear remembered credentials on disconnect. Keep credentials out of backups, service worker caches, and logs. Fetch an index with `PROPFIND Depth: 1` on open, traversing the selected year/month collections as needed. Parse `207 Multi-Status`, check each resource status, and scope returned paths to the configured root. Read Markdown on selection and attachment bytes on click. Use `MKCOL` for missing parents. Require a conforming endpoint and test against Nextcloud, ownCloud, Synology, and InfiniCLOUD before claiming compatibility. [RFC 4918](https://www.rfc-editor.org/rfc/rfc4918.html)

| Operation | Condition |
| --- | --- |
| Create a note, attachment, or conflict copy | `PUT` with `If-None-Match: *`. |
| Replace an existing file | `PUT` with `If-Match` using the strong ETag paired with the loaded bytes. |
| Delete an attachment or resolved conflict copy | `DELETE` using the same revision conditions as replacement. |
| Replace or delete on a Last-Modified-only server | `If-Unmodified-Since` where the endpoint enforces it and guarantees distinct timestamps for distinct writes. Otherwise use the timestamp to flag changes and limit the adapter to safe reads and conditional creation. |
| Resolve a conflict | Reload the current snapshot, retry against the freshly confirmed revision for **Force Overwrite**, or conditionally create a same-folder `*.conflict.md` copy. |

**Test Connection** lists the configured root, creates a randomly named `.chrona-connection-*.tmp` file, checks that stale PUT and DELETE requests fail, and removes the probe. Run the same check before the first write of a restored session. Surface `412`, or disappearance after loading, as a conflict. After a successful write without a usable validator, read back the bytes and adopt the new revision only if they still match. On a timeout with an unknown outcome, check the stored state before retrying. Keep the draft on error and pause remote saves while offline. [RFC 9110 conditional requests](https://www.rfc-editor.org/rfc/rfc9110.html#name-conditional-requests)

For an attachment, list same-minute siblings and upload with create-only semantics, retrying if the exact path collides. Then conditionally save the Markdown link. After a link write failure, the draft retains the link to the uploaded file. **Retry save**, **Force Overwrite**, and **Save as Conflict Copy** reuse that link. For removal, commit the unlink first, check sibling notes, then conditionally delete an unreferenced attachment. A shared attachment or a failed cleanup leaves the file in place. WebDAV checks apply to individual resources, so checking references and deleting an attachment cannot form one atomic transaction.

```mermaid
sequenceDiagram
    participant W as Workspace save queue
    participant D as WebDAVProvider
    participant R as WebDAV server
    W->>D: Read selected note
    D->>R: GET (direct or through Hono)
    R-->>D: Markdown and revision validator
    D-->>W: Snapshot
    W->>D: Save draft with expected revision
    D->>R: Conditional PUT
    alt Write committed
        R-->>D: 2xx and validator if available
        D-->>W: Saved revision
    else Revision changed
        R-->>D: 412 Precondition Failed
        D-->>W: Conflict, retain draft and show resolution options
    end
```

### Optional same-origin proxy

Direct WebDAV requires preflight support for its DAV methods and request headers, including `Authorization`, `Depth`, and the conditional headers. Expose `ETag` and `OC-ETag` when present. Chrona uses a strong `OC-ETag` when the standard header lacks a strong validator. If a CDN weakens the standard tag, Chrona can also confirm the same opaque tag with a depth-zero file `PROPFIND`. When direct CORS fails, the client can select a configured proxy target for the same endpoint.

- Hono serves the built SPA. Setting both ingress credentials enables Chrona’s sign-in page even without a WebDAV proxy. The server compares the username and password hash with timing-safe checks. Sign-in, sign-out, and account changes require the configured origin. The signed, host-only session cookie is `HttpOnly` and `SameSite=Lax`, with `Secure` on HTTPS. Sessions expire after 12 hours and are held in server memory. Sign-out revokes the session, and a server restart ends all sessions. The authenticated shell requires a network connection and replaces an existing offline worker. Browser-stored notes remain on the device.
- A single Hono process owns `account.json` in `CHRONA_DATA_DIR`. Docker Compose mounts the `chrona_data` volume there as `/data`. Hono initializes the account only when ingress is enabled. On first boot, it derives the password hash using scrypt with a random salt. Settings changes replace the JSON atomically. A successful password change invalidates all previous sessions and issues a fresh cookie to the requesting browser.
- A saved WebDAV profile contains the configured target, base URL, workspace root and username. The server encrypts its App Password using AES-256-GCM with a fresh IV and authenticates the profile metadata with the same encryption key. `CHRONA_DATA_KEY` accepts 64 hexadecimal characters. Otherwise, Hono creates an `account.key` file with mode `0600`. Keep the data and its key available to restore a backup.
- The authenticated bootstrap response includes only the saved profile metadata. The browser uses it to reopen WebDAV before first-run onboarding and marks proxy requests that use the account credential. Hono attaches the upstream authorization only when the request matches the saved target, base URL, and root and passes the proxy checks. A device can choose another workspace in Settings while leaving the account default available on other devices. Clearing the saved profile removes its account credential.
- `/api/webdav-proxy` and `/api/webdav-targets` are disabled until configured and require a Chrona session when enabled. Requests supply a target ID, the configured Base URL, and a resource path scoped to that target's root. The proxy verifies the configured application origin for browser requests. It reads the WebDAV credential from a dedicated header and uses it as upstream authorization. The session cookie and ingress credential stay on the Chrona origin.
- Validate and encode individual path segments, enforce the root boundary, and reject redirects. Validate upstream IPv4 and IPv6 addresses at connection time and connect to an approved address with TLS hostname verification. Deny loopback, link-local, metadata, and other special-use destinations. Allow private addresses only for explicitly configured target address ranges, so a self-hoster can opt in to a LAN WebDAV server. [OWASP SSRF prevention guidance](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
- Forward only `PROPFIND`, `MKCOL`, `GET`, `PUT`, `DELETE`, and `HEAD`. Use a fixed property query with depth 0 or 1. Allowlist headers needed for auth, content type, and conditional requests. Send `Accept-Encoding: identity` upstream for reads. Forward status and required representation headers, including `ETag`, `OC-ETag`, and `Last-Modified`. Strip cookies and hop-by-hop headers. Return proxy content with `Cache-Control: no-store`, `Content-Disposition: attachment`, and `X-Content-Type-Options: nosniff`. Stream bodies with configurable limits, timeouts, concurrency and request caps. Redact credentials, note text, and attachment data from logs.
- Build static assets and the server in a multi-stage Docker image, run as a non-root user, and put the service behind HTTPS. Local-only Docker use serves the PWA with the proxy disabled. Store user data in the selected provider.

## Phase 3 · Google Drive

The first-run picker offers Local, WebDAV, and Google Drive. Local opens the editor in one click. Cloud choices open the corresponding Settings form. Existing Local data and remembered WebDAV connections bypass the picker.

The browser loads Google Identity Services when the user selects Drive. It requests only `https://www.googleapis.com/auth/drive.file`. The Client ID precedence is the Settings override, Hono’s uncached public `/api/config` response from `GOOGLE_CLIENT_ID`, then Vite’s `VITE_GOOGLE_CLIENT_ID`. Keep access tokens in memory and attach them only to requests to the Google API origin. Expiration or a `401` prompts for sign-in. Chrona verifies access to the same folder ID before resuming pending drafts. Sign-out clears the in-memory token and leaves the workspace selected. To revoke the authorization grant, use Google Account permissions. The saved profile contains the folder name and optional public Client ID override. The browser asks for sign-in again after a reload. [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), [GIS token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model)

Chrona creates or reopens a marked folder under My Drive. Resolve `Diary/`, `Progress/`, and relative `attachments/` through parent IDs. Paginate metadata searches and lists so same-folder duplicates are reported even across pages. Duplicate checks cover the items visible under the `drive.file` grant. Download Markdown or attachment bytes when opened. Preserve original attachment bytes using multipart upload for smaller files and a resumable session for files over 5 MiB. [Drive folder creation](https://developers.google.com/workspace/drive/api/guides/folder), [Drive upload types](https://developers.google.com/workspace/drive/api/guides/manage-uploads)

### Drive write conditions

- **Create.** Look up the exact name within its parent and reuse a generated Drive ID when retrying an uncertain upload. Query again after creation. Drive allows duplicate names, so independent clients can create matching names concurrently. Chrona reports duplicates when they appear in search results and leaves both items available for reconciliation.
- **Read.** Pair downloaded bytes with the file ID and Drive `version`. Check that the file's version, name, and parent still match after downloading the bytes.
- **Replace and delete.** Recheck the ID, parent, name, and `version` before starting a write or moving a file to Trash. This detects changes visible at the check. The documented Drive v3 media API provides no atomic compare-and-write guarantee for the interval between that check and the commit. A resumable upload can widen that interval. Use WebDAV when a server-enforced atomic revision precondition is required.
- **Attachments.** Upload the file before saving its Markdown link. A failed link save leaves the uploaded path in the draft so the user can sign in or retry without uploading another copy.

[Drive file resource](https://developers.google.com/workspace/drive/api/reference/rest/v3/files) · [Generate file IDs](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/generateIds) · [Drive file update](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update)

## Proposed npm dependencies

Use Node.js 22.19+ on the 22.x line and npm. Pin the direct dependencies below, commit `package-lock.json` in Stage 2, and use `npm ci` in CI and Docker. The later-stage packages are proposed additions for their respective implementations. [Vite runtime requirements](https://vite.dev/guide/), [Vite PWA package](https://github.com/vite-pwa/vite-plugin-pwa)

| Stage | Group | Exact packages |
| --- | --- | --- |
| 2 | UI | `react@19.3.1`, `react-dom@19.3.1` |
| 2 | Markdown editing | `codemirror@6.0.2`, `@codemirror/state@6.7.6`, `@codemirror/lang-markdown@6.5.3`, `@codemirror/language@6.13.1`, `@codemirror/view@6.44.2`, `@lezer/highlight@1.2.5` |
| 2 | GFM and parsing | `react-markdown@10.1.0`, `unified@11.0.5`, `remark-parse@11.0.0`, `remark-gfm@4.0.1` |
| 2 | Local storage and preview | `idb@8.0.4`, `@zip.js/zip.js@2.25.1`, `pdfjs-dist@6.5.438` |
| 2 | PWA runtime | `workbox-window@7.4.1` |
| 2 | Build and CSS · dev | `typescript@6.0.3`, `vite@8.4.1`, `@vitejs/plugin-react@6.3.1`, `tailwindcss@4.3.5`, `@tailwindcss/vite@4.3.5`, `vite-plugin-pwa@2.0.0`, `workbox-build@7.4.1` |
| 2 | Types · dev | `@types/react@19.3.3`, `@types/react-dom@19.3.0`, `@types/node@22.20.7`, `@types/mdast@4.0.4` |
| 2 | Verification · dev | `vitest@5.1.2`, `fake-indexeddb@6.2.6`, `@playwright/test@1.65.2` |
| 3 | Proxy runtime | `hono@4.13.23`, `@hono/node-server@2.1.11`, `undici@8.14.1`, `ipaddr.js@2.5.0` |
| 3 | WebDAV XML | `saxes@6.0.0` |
| 4 | OAuth types · dev | `@types/google.accounts@0.0.18`. Load the Google-hosted GIS SDK and call Drive with `fetch`. |

Before releasing Phase 1, run `tsc`, `vite build`, and Vitest for path/date rules, IndexedDB transactions, GFM checkbox edits, and ZIP byte round-trips. Use Playwright for write, reload, attachment, and offline journeys. Verify real Android/iOS installation, including a cold offline launch after initial setup.

## Run Phase 1 locally

Run `npm ci` and `npm run dev` for development. Use `npm run build` and `npm run preview` to exercise the service worker and installable manifest locally. Run `npm test` for storage and Markdown contracts. Install the Chromium test browser with `npx playwright install chromium`, then run `npm run test:browser` for the production-build flows.

## Run Phase 2

- **Local only.** Run `docker compose up --build` and open `http://localhost:8080`. The default Compose binding is loopback and the WebDAV proxy is off. For Node without Docker, run `npm run build` followed by `npm start`.
- **Direct WebDAV.** In Settings, select WebDAV. For Nextcloud, a Base URL example is `https://cloud.example.com/remote.php/dav/files/alex/`. Set **Root Path** to an existing folder such as `/Personal`. Enter the Nextcloud username and app password, test the connection, then select **Use WebDAV**. The server needs CORS support for the DAV methods and headers and must expose `ETag`. Use **Remember on this device** only on a trusted browser profile. **Forget credentials** clears the saved password and leaves the current session connected. Switching to Local disconnects WebDAV and clears remembered credentials.
- **WebDAV through the proxy.** Fill in the Nextcloud block in [`.env.example`](../.env.example) and use it as `.env`. Set the exact browser origin, configure HTTPS ingress to the loopback port, and choose a distinct Chrona ingress username and password. Sign in to Chrona, then select the configured target under **Connection route** in Settings. The browser still asks for the Nextcloud username and app password. If the upstream resolves to a private address, authorize an exact address or narrow subnet using the target's `privateCidrs` field. The example lists the defaults for the file size, request time, rate, and concurrency limits.

The test suite exercises a local mock WebDAV server through the adapter and proxy. The Playwright production suite runs against the Hono static server. Run `npm run typecheck`, `npm run build`, `npm test`, and `npm run test:browser` to repeat the checks.
