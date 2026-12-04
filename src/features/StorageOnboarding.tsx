import type { StorageMode } from '../storage/gdrive/preferences'

export function StorageOnboarding({ reconnect, choose }: {
  reconnect: boolean
  choose(mode: StorageMode): void
}) {
  return <section className="storage-onboarding" aria-labelledby="storage-onboarding-title">
    <h1 id="storage-onboarding-title">{reconnect ? 'Open your Drive workspace' : 'Where should your notes live?'}</h1>
    <p>{reconnect ? 'Sign in to open your Google Drive folder.' : 'Choose a workspace for your diary and progress notes.'}</p>
    <ul className="storage-choices">
      {!reconnect && <li>
        <div><strong>Local (Offline)</strong><p>Write on this device, even without a connection.</p></div>
        <button className="button primary" onClick={() => choose('local')}>Start with Local</button>
      </li>}
      {!reconnect && <li>
        <div><strong>WebDAV</strong><p>Use Nextcloud or your own WebDAV server.</p></div>
        <button className="button" onClick={() => choose('webdav')}>Set up WebDAV</button>
      </li>}
      <li>
        <div><strong>Google Drive</strong><p>Keep your Markdown and attachments in a Drive folder.</p></div>
        <button className={'button' + (reconnect ? ' primary' : '')} onClick={() => choose('gdrive')}>Set up Google Drive</button>
      </li>
    </ul>
    {reconnect && <button className="button" onClick={() => choose('local')}>Use Local storage</button>}
  </section>
}
