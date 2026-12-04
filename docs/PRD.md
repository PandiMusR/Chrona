# Chrona PRD

Chrona is an open-source, mobile-first diary and daily progress PWA for personal use. It runs in a desktop browser, installs on Android and iOS, and keeps notes as plain Markdown with original attachments in a layout usable from Obsidian and VS Code. Phase 1 runs entirely in the browser. Docker self-hosting ships in Phase 2.

## Users

| Persona | Needs |
| --- | --- |
| Personal journaler | Open today on a phone, capture a timestamped thought or photo, and work offline. |
| Daily progress writer | Track work and tasks in GFM, check items off in preview, and revisit a day from a desktop. |
| Self-hoster | Keep a portable archive and, in Phase 2, use a personal WebDAV server from multiple devices. |

## Core flows

First-run onboarding offers Local (Offline), WebDAV, or Google Drive. Local opens the editor in one click. The cloud options open setup in Settings. Returning users keep their selected workspace or sign in again to reopen Drive.

1. **Open a day.** Start in Diary on today’s date. Use the date picker or previous/next day controls and switch between Diary and Progress without changing the selected date. Opening an empty day shows an editable template. The file is created on the first edit or explicit **+ New Entry** action.
2. **Write a diary entry.** **+ New Entry** appends the current time below the last diary entry and above the attachment block. The editor focuses the blank line under the heading. Repeated actions in one minute may produce identical headings. Save edits automatically and show pending, saved, or failed state.
3. **Write progress notes.** Use the raw Markdown editor and a GFM preview for checklists, headings, fenced code, and tables. A preview checkbox changes its corresponding source marker and enters the save queue immediately, bypassing the typing debounce. Keep both views in sync and preserve unrelated source text.
4. **Attach a file or photo.** Pick a file or use the phone’s available photo picker. An optional caption appears in the link. Report success after the file and its link are saved. Opening a link loads the original on demand in a dismissible modal with zoom for images, preview for supported file types, and **Download original**. For other formats, the modal shows file details and the download action.
5. **Clean up files.** Remove a mistaken attachment from the note and delete its bytes when no sibling note or conflict copy still links to it. A resolved conflict copy can be deleted after confirmation. Show an error and preserve a file whose revision changed.
6. **Back up or restore.** Export a ZIP from Settings and import it into Chrona on another browser profile or device. Import previews the result, adds missing files, and skips byte-identical files. A path with different bytes blocks the import and is shown to the user. Existing work stays intact. Changing browser profile, site origin, or clearing site data can remove access to local notes, so offer ZIP backup from day one.

## Markdown and attachments

- Use `Diary/YYYY/MM-MonthName/YYYY-MM-DD.md` and `Progress/YYYY/MM-MonthName/YYYY-MM-DD.md`. Files are UTF-8 Markdown. A progress note starts with `# Progress YYYY-MM-DD (Weekday)` and accepts ordinary GFM.
- Default to Indonesian (`id-ID`) and `Asia/Jakarta`. Settings offer English (`en`), Indonesian, and a workspace time zone. Display `WIB`, `WITA`, or `WIT` for the corresponding Indonesian zones and a UTC offset for other zones. The workspace zone determines today and the current 24-hour time, including when editing a past date.
- Keep existing paths and headings when settings change. Reuse an existing month folder for new notes in that workspace and month. Prefer the current locale when both folder names already exist. If both folders contain a note for the same date, let the user select the file to open. New month folders use the configured locale.
- Place attachments in the `attachments/` folder beside the note. Use the selected note date plus the current workspace time, `YYYY-MM-DD_HHmm.<ext>`. Start with `_01`, `_02`, and so on when the minute already has attachments in that directory. Keep the safe original extension, if present, and preserve the original bytes. Append the link under a terminal `## Attachments` section, creating the section when needed. This convention works in both workspaces.

```markdown
# Diary 2026-12-04 (Jumat)

## 22:45 WIB
<diary entry content...>

---

## Attachments
- [23:02 WIB, Timeprint maintenance POP Adiarsa](./attachments/2026-12-04_2302.png)
```

The time is the link label when the caption is empty. Escape caption characters as Markdown and put each caption on one line. The ZIP preserves these paths and links and uses stored ZIP entries for attachment bytes.

## Conflicts and save failures

On a stale revision, pause saves for that note and keep the local draft editable. Show the three actions below for WebDAV in Phase 2. Local mode uses the same conflict flow when multiple tabs edit a note.

| Action | Result |
| --- | --- |
| Reload Remote | After confirmation, replace the draft with the latest stored version. In Local mode, label this action **Reload Saved**. |
| Force Overwrite | Confirm replacing the latest observed version with the draft. If the stored version changes again before the write, show the conflict again. |
| Save as Conflict Copy | Save the draft beside the original as `YYYY-MM-DD.conflict.md`, then `YYYY-MM-DD_01.conflict.md` and so on if needed. Keep relative attachment links valid. |

Show quota, permission, and network failures as actionable save errors. Preserve the draft while the app stays open and offer retry. WebDAV is online-first and pauses saves during a connection loss.

Phase 2 defaults to session-only WebDAV credentials. Nextcloud users can opt in to **Remember on this device** for an app password and can forget it from Settings.

Google Drive uses per-file access to a dedicated Chrona folder. The editor prompts for sign-in again after token expiry and keeps unsaved drafts available. Chrona reports duplicate names and detects revision changes before writes. See the [Drive write conditions](./ARCHITECTURE.md#drive-write-conditions) for concurrency limits.

## MVP acceptance

- Diary and Progress work at phone and desktop widths. Install the HTTPS app on Android and iOS and verify both workspaces after a first successful online load followed by a cold offline launch.
- The diary example, English month and weekday names, date rollover in the workspace zone, and same-minute attachment suffixes produce the specified paths and Markdown.
- A preview checkbox persists across reloads. Ordinary edits auto-save. A stale tab prompts for resolution and preserves its draft.
- Uploading, previewing, downloading, and ZIP round-tripping an attachment preserve its byte hash. Rendering a note makes zero attachment reads until a link is opened. Failed uploads leave the saved note free of dangling links.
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
