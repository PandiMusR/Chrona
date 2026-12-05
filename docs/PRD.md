# Chrona PRD

Chrona is an open-source, mobile-first diary and daily progress PWA for personal use. It runs in a desktop browser, installs on Android and iOS, and keeps notes as plain Markdown with original attachments in a layout usable from Obsidian and VS Code. Run it as a static PWA or self-host it with Docker.

## Users

| Persona | Needs |
| --- | --- |
| Personal journaler | Open today on a phone, capture a timestamped thought or photo, and work offline. |
| Daily progress writer | Track work and tasks in GFM, check items off in preview, and revisit a day from a desktop. |
| Self-hoster | Keep a portable archive and open a personal WebDAV workspace from multiple devices. |

## Core flows

First-run onboarding offers Local (Offline), WebDAV, or Google Drive. Local opens the editor in one click. The cloud options open setup in Settings. Returning users keep their selected workspace or sign in again to reopen Drive. Signing in to a deployment with a saved WebDAV account opens that workspace on a new browser without onboarding.

1. **Open a day.** Start in Diary on today’s date. Use the date picker or previous/next day controls and switch between Diary and Progress without changing the selected date. Opening an empty day shows an editable template. The file is created on the first edit or explicit **+ Entry** action.
2. **Write a diary entry.** **+ Entry** appends the current time below the last diary entry and above the attachment block. The blinking caret stays visible at the start of the blank line under the heading in both themes. Repeated actions in one minute may produce identical headings. Save edits automatically and show pending, saved, or failed state.
3. **Write progress notes.** Use the raw Markdown editor and a GFM preview for checklists, headings, fenced code, and tables. A preview checkbox changes its corresponding source marker and enters the save queue immediately, bypassing the typing debounce. Keep both views in sync and preserve unrelated source text.
4. **Attach a file or photo.** Use the file picker, paste a clipboard file with **Ctrl+V** or **⌘V**, or drag a file onto the editor or **Attach file or photo** dialog. The dialog selects one file, shows its filename and size, and shows a thumbnail for images when available. Focus moves to **Caption** so **Enter** attaches the file with or without a caption. Plain text still pastes into the editor. Report success after the file and its link are saved. Opening a link loads the original on demand with preview, image zoom, and **Download original**.
5. **Clean up files.** Remove a mistaken attachment from the note and delete its bytes when no sibling note or conflict copy still links to it. A resolved conflict copy can be deleted after confirmation. Show an error and preserve a file whose revision changed.
6. **Back up or restore.** Export a ZIP from Settings and import it into Chrona on another browser profile or device. Import previews the result, adds missing files, and skips byte-identical files. A path with different bytes blocks the import and is shown to the user. Existing work stays intact. Changing browser profile, site origin, or clearing site data can remove access to local notes, so offer ZIP backup from day one.

## Writing interface

The editor is borderless, with a 700 px desktop writing measure and a compact mobile toolbar. Chrona offers warm paper **Light**, matte charcoal **Dark**, and **System** themes. System is the default. Set `spellcheck="false"` on the Markdown surface for mixed Indonesian, English, and technical notes. Keep the Settings title and close button sticky while the body scrolls. Show **Connected** for a server-saved WebDAV workspace after a successful read-only check.

## Markdown and attachments

- Use `Diary/YYYY/MM-MonthName/YYYY-MM-DD.md` and `Progress/YYYY/MM-MonthName/YYYY-MM-DD.md`. Files are UTF-8 Markdown. A progress note starts with `# Progress YYYY-MM-DD (Weekday)` and accepts ordinary GFM.
- Default to Indonesian (`id-ID`) and `Asia/Jakarta`. Settings offer English (`en`), Indonesian, and a workspace time zone. Display `WIB`, `WITA`, or `WIT` for the corresponding Indonesian zones and a UTC offset for other zones. The workspace zone determines today and the current 24-hour time, including when editing a past date.
- Keep existing paths and headings when settings change. Reuse an existing month folder for new notes in that workspace and month. Prefer the current locale when both folder names already exist. If both folders contain a note for the same date, let the user select the file to open. New month folders use the configured locale.
- Place attachments in the `attachments/` folder beside the note. Use the selected note date plus the current workspace time, `YYYY-MM-DD_HHmm.<ext>`. Start with `_01`, `_02`, and so on when the minute already has attachments in that directory. Preserve the original bytes and keep the safe extension of a named file. For unnamed or generic clipboard images, infer `.png`, `.jpg`, `.webp`, or `.gif` from the MIME type when available. Append the link under a terminal `## Attachments` section, creating the section when needed. This convention works in both workspaces.

```markdown
# Diary 2026-12-04 (Jumat)

## 22:45 WIB
<diary entry content...>

---

## Attachments
- [23:02 WIB, Sample sketch](./attachments/2026-12-04_2302.png)
```

The time is the link label when the caption is empty. Escape caption characters as Markdown and put each caption on one line. The ZIP preserves these paths and links and uses stored ZIP entries for attachment bytes.

## Conflicts and save failures

On a stale revision, pause saves for that note and keep the local draft editable. WebDAV shows the three actions below. Local mode uses the same conflict flow when multiple tabs edit a note.

| Action | Result |
| --- | --- |
| Reload Remote | After confirmation, replace the draft with the latest stored version. In Local mode, label this action **Reload Saved**. |
| Force Overwrite | Confirm replacing the latest observed version with the draft. If the stored version changes again before the write, show the conflict again. |
| Save as Conflict Copy | Save the draft beside the original as `YYYY-MM-DD.conflict.md`, then `YYYY-MM-DD_01.conflict.md` and so on if needed. Keep relative attachment links valid. |

Show quota, permission, network, and lock failures as actionable save errors. Preserve the draft while the app stays open and offer retry. A WebDAV `423 Locked` message tells the user to close the file in Nextcloud Text or unlock it on the server before retrying.

For Nextcloud behind Cloudflare, the Hono proxy requests `Accept-Encoding: identity` for upstream reads. Use a strong `OC-ETag` or a matching `PROPFIND` tag when the usual `ETag` is weak. Conditional writes require a usable revision paired with the loaded bytes.

Google Drive uses per-file access to a dedicated Chrona folder. The editor prompts for sign-in again after token expiry and keeps unsaved drafts available. Chrona reports duplicate names and detects revision changes before writes. See the [Drive write conditions](./ARCHITECTURE.md#drive-write-conditions) for concurrency limits.

## Self-hosted sign-in and WebDAV accounts

- Optional ingress credentials enable Chrona’s native sign-in page. Sign-in uses a signed `HttpOnly; SameSite=Lax` cookie with `Secure` on HTTPS. The sign-in page and Settings password fields offer visibility toggles. **Settings → Chrona session → Change password** requires the current password and a confirmed new password of at least 16 characters. It refreshes the current session and revokes all previous sessions.
- Direct WebDAV defaults to session-only credentials and offers **Remember on this device**. For a configured proxy target, **Save to Chrona account** stores the workspace profile in the `chrona_data:/data` volume. Encrypt the App Password at rest with AES-256-GCM. The Hono proxy supplies authentication upstream. The browser gets only the profile metadata needed to open that workspace automatically on new devices. The user can update or clear the saved credentials in Settings.

## MVP acceptance

- Diary and Progress work at phone and desktop widths. Install the HTTPS app on Android and iOS and verify both workspaces after a first successful online load followed by a cold offline launch.
- The diary example, English month and weekday names, date rollover in the workspace zone, and same-minute attachment suffixes produce the specified paths and Markdown.
- A preview checkbox persists across reloads. Ordinary edits auto-save. A stale tab prompts for resolution and preserves its draft.
- Picking, pasting or dropping, previewing, downloading, and ZIP round-tripping an attachment preserve its byte hash. Rendering a note makes zero attachment reads until a link is opened. Failed uploads leave the saved note free of dangling links.
- The first PDF page renders on demand when the renderer is available. The original PDF remains downloadable on a cold offline launch.
- Import restores a fresh workspace in the exact hierarchy. Invalid ZIPs, quota failures, and import collisions leave the active workspace intact.

## Scope and delivery

| Stage | Deliverable |
| --- | --- |
| 1 | Review this PRD, the [architecture and dependency proposal](./ARCHITECTURE.md), and approve scaffolding. |
| 2 · Phase 1 MVP | Static React PWA, IndexedDB, Diary and Progress, original attachments and lightbox, ZIP backup and restore. |
| 3 · Phase 2 | Online-first WebDAV, conflict actions, optional Hono CORS proxy, Dockerfile, and Docker Compose. |
| 4 · Phase 3 | Google Drive with `drive.file`, storage onboarding, and a polished public GitHub README. |

### Non-goals

- Three-way merge, a background sync engine, and remote offline write queues.
- Server databases for notes, third-party plugins, and automatic image compression or resizing.
