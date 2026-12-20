import 'fake-indexeddb/auto'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { describe, expect, it } from 'vitest'
import { ZipBackup } from '../src/storage/backup'
import { LocalProvider } from '../src/storage/local'
import { storagePath } from '../src/storage/provider'
import { defaultPreferences, expandTemplate, noteTemplate, templatePath } from '../src/workspace/dates'
import { appendUnfinishedTasks, insertEntry, toggleTask } from '../src/workspace/markdown'
import { WorkspaceFiles } from '../src/workspace/workspace'

function setup() {
  const local = new LocalProvider(crypto.randomUUID())
  return { local, files: new WorkspaceFiles(local) }
}

describe('custom daily templates', () => {
  it('expands {{date}}, {{weekday}}, and {{time}} in the configured locale and time zone', () => {
    const now = new Date('2026-12-20T00:30:00Z')
    const raw = '# {{date}} ({{weekday}})\nStarted at {{time}} · {{unknown}}'

    expect(expandTemplate(raw, '2026-12-20', defaultPreferences, now)).toBe(
      '# 2026-12-20 (Minggu)\nStarted at 07:30 WIB · {{unknown}}',
    )
    expect(expandTemplate(raw, '2026-12-20', { locale: 'en', timeZone: 'Asia/Makassar' }, now)).toBe(
      '# 2026-12-20 (Sunday)\nStarted at 08:30 WITA · {{unknown}}',
    )
  })

  it('falls back to the built-in template when missing or blank and never alters existing saved notes', async () => {
    const { local, files } = setup()
    const prefs = { locale: 'en' as const, timeZone: 'Asia/Jakarta' }

    // Missing template -> built-in default, no file created lazily.
    const emptyDefault = await files.openDay('Diary', '2026-12-04', prefs)
    expect(emptyDefault.note.exists).toBe(false)
    expect(emptyDefault.note.source).toBe(noteTemplate('Diary', '2026-12-04', 'en'))
    expect(await local.list(storagePath('Diary/2026/12-December'))).toEqual([])

    // Blank/whitespace custom template also falls back cleanly.
    await local.write({
      path: templatePath('Diary'),
      condition: { kind: 'create' },
      bytes: new Blob(['   \n\t  '], { type: 'text/markdown;charset=utf-8' }),
    })
    const emptyBlank = await files.openDay('Diary', '2026-12-04', prefs)
    expect(emptyBlank.note.exists).toBe(false)
    expect(emptyBlank.note.source).toBe(noteTemplate('Diary', '2026-12-04', 'en'))

    // Save an existing note, then save a custom template; existing note stays untouched.
    const saved = await files.save(emptyDefault.note, '# Existing saved note\n\nKeep me.')
    await files.saveTemplate('Diary', '# Custom {{date}}\n\nMood: ')
    const reopened = await files.openDay('Diary', '2026-12-04', prefs)
    expect(reopened.note.exists).toBe(true)
    expect(reopened.note.source).toBe(saved.source)

    // Another empty day receives the custom template without writing the note file.
    const freshDay = await files.openDay('Diary', '2026-12-05', prefs)
    expect(freshDay.note.exists).toBe(false)
    expect(freshDay.note.source).toBe('# Custom 2026-12-05\n\nMood: ')
    expect(await files.listMonthDates('Diary', '2026-12')).toEqual(new Set(['2026-12-04']))
  })

  it('saves, updates, and resets templates without touching Diary or Progress folders', async () => {
    const { local, files } = setup()
    expect(await files.readTemplate('Progress')).toBeNull()

    await files.saveTemplate('Progress', '# {{date}} Plan\n\n- [ ] Focus')
    expect(await files.readTemplate('Progress')).toBe('# {{date}} Plan\n\n- [ ] Focus')
    expect(await local.list(storagePath('Progress'))).toEqual([])
    expect(await local.list(storagePath('Diary'))).toEqual([])

    // Update existing template (exercises conditional replace with revision).
    await files.saveTemplate('Progress', '# {{date}} ({{weekday}})\n\n- [ ] Updated task')
    expect(await files.readTemplate('Progress')).toBe('# {{date}} ({{weekday}})\n\n- [ ] Updated task')

    // Reset deletes the template file cleanly; resetting again is a no-op.
    await files.resetTemplate('Progress')
    expect(await files.readTemplate('Progress')).toBeNull()
    await files.resetTemplate('Progress')
    expect(await files.readTemplate('Progress')).toBeNull()

    // Saving blank content resets the template file cleanly.
    await files.saveTemplate('Diary', '# Custom')
    await files.saveTemplate('Diary', '   \n')
    expect(await files.readTemplate('Diary')).toBeNull()
  })

  it('works cleanly with + Entry, checkbox toggling, and Pull unfinished', () => {
    const now = new Date('2026-12-20T00:30:00Z')
    const expanded = expandTemplate('# Progress {{date}}\n\n- [ ] Daily check\n', '2026-12-20', defaultPreferences, now)

    const entry = insertEntry(expanded, '07:30 WIB')
    expect(entry.source).toContain('## 07:30 WIB')
    expect(entry.source).toContain('- [ ] Daily check')

    const checkboxOffset = expanded.indexOf('[ ]') + 1
    const toggled = toggleTask(expanded, checkboxOffset, true)
    expect(toggled).toContain('- [x] Daily check')

    const pulled = appendUnfinishedTasks(expanded, '- [ ] Carry-over item\n- [ ] Daily check')
    expect(pulled.added).toEqual(['- [ ] Carry-over item'])
    expect(pulled.source).toContain('- [ ] Carry-over item')
  })

  it('preserves _templates/*.md in ZIP backup and restore while rejecting unexpected template paths', async () => {
    const source = setup()
    await source.files.saveTemplate('Diary', '# Diary {{date}}\n\nMorning:')
    await source.files.saveTemplate('Progress', '# Progress {{date}}\n\n- [ ] Top task')
    await source.local.write({
      path: storagePath('Diary/2026/12-Desember/2026-12-04.md'),
      condition: { kind: 'create' },
      bytes: new Blob(['# Saved day']),
    })

    const archive = await new ZipBackup(source.local).export()
    const target = setup()
    const backup = new ZipBackup(target.local)
    const plan = await backup.inspect(archive)
    expect(plan.missing).toHaveLength(3)
    expect(plan.conflicts).toHaveLength(0)
    await backup.commit(plan)

    expect(await target.files.readTemplate('Diary')).toBe('# Diary {{date}}\n\nMorning:')
    expect(await target.files.readTemplate('Progress')).toBe('# Progress {{date}}\n\n- [ ] Top task')

    // Reject unexpected files or nested folders under _templates/.
    const badZip = new ZipWriter(new BlobWriter('application/zip'))
    await badZip.add('_templates/other.md', new TextReader('nope'))
    await expect(backup.inspect(await badZip.close())).rejects.toThrow(/Unexpected file or folder/)

    const nestedZip = new ZipWriter(new BlobWriter('application/zip'))
    await nestedZip.add('_templates/sub/diary.md', new TextReader('nope'))
    await expect(backup.inspect(await nestedZip.close())).rejects.toThrow(/Unexpected file or folder/)
  })
})
