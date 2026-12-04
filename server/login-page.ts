import { randomBytes } from 'node:crypto'
import type { Context } from 'hono'
import { html } from 'hono/html'
import { eyeOffPath, eyePath } from '../shared/password-visibility.js'

export function loginPage(c: Context, failed = false) {
  const nonce = randomBytes(16).toString('base64')
  c.header('Content-Security-Policy', [
    "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
    "style-src 'unsafe-inline'", `script-src 'nonce-${nonce}'`,
  ].join('; '))
  c.header('Referrer-Policy', 'same-origin')
  return c.html(html`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#FAF9F6">
  <title>Sign in · Chrona</title>
  <script nonce="${nonce}">
    (() => {
      let theme
      try { theme = localStorage.getItem('chrona:theme') } catch {}
      const dark = theme === 'dark' || (theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
      document.querySelector('meta[name="theme-color"]').content = dark ? '#141413' : '#FAF9F6'
    })()
    document.addEventListener('DOMContentLoaded', () => {
      const password = document.getElementById('login-password')
      const toggle = document.getElementById('password-toggle')
      toggle.hidden = false
      toggle.addEventListener('click', () => {
        const visible = password.type === 'password'
        password.type = visible ? 'text' : 'password'
        const action = visible ? 'Hide password' : 'Show password'
        toggle.setAttribute('aria-label', action)
        toggle.title = action
        toggle.querySelector('.eye').hidden = visible
        toggle.querySelector('.eye-off').hidden = !visible
      })
    })
  </script>
  <style>
    :root {
      color-scheme: light;
      --paper: #faf9f6;
      --surface: #f2f0eb;
      --border: #e5e2dc;
      --ink: #1c1917;
      --on-button: #fff;
      --error: #963b32;
      background: var(--paper);
      color: var(--ink);
      font: 1rem/1.5 Inter, system-ui, sans-serif;
    }
    :root[data-theme="dark"] {
      color-scheme: dark;
      --paper: #141413;
      --surface: #1c1b19;
      --border: #2a2825;
      --ink: #e7e5e4;
      --on-button: #141413;
      --error: #e8a49a;
    }
    *, *::before, *::after { box-sizing: border-box; }
    body { min-height: 100dvh; margin: 0; display: flex; flex-direction: column; }
    header {
      display: flex;
      align-items: center;
      min-height: 58px;
      padding-inline: clamp(16px, 4.8vw, 72px);
      border-bottom: 1px solid var(--border);
      font: 600 1.46rem/1.2 Georgia, serif;
      letter-spacing: -.045em;
    }
    main { flex: 1; display: grid; place-items: center; padding: 2rem 1rem; }
    section { width: min(100%, 22rem); }
    h1 { margin: 0 0 1.5rem; font: 600 2rem/1.2 Georgia, serif; letter-spacing: -.035em; }
    form { display: grid; gap: 1rem; }
    label { display: grid; gap: .35rem; font-size: .875rem; font-weight: 600; }
    input, button {
      min-height: 44px;
      border: 1px solid var(--border);
      border-radius: 5px;
      padding: .5rem .75rem;
      font: inherit;
    }
    input { min-width: 0; background: var(--surface); color: var(--ink); font-size: 1rem; }
    button { margin-top: .25rem; background: var(--ink); color: var(--on-button); cursor: pointer; }
    .password-field { display: grid; gap: .35rem; }
    .password-input { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
    .password-input input { grid-column: 1 / -1; grid-row: 1; padding-inline-end: 3rem; }
    .password-input button {
      grid-column: 2;
      grid-row: 1;
      margin: 1px;
      min-height: 0;
      border: 0;
      background: transparent;
      color: var(--ink);
    }
    :focus-visible { outline: 2px solid var(--ink); outline-offset: 3px; }
    p { margin: 0; color: var(--error); font-size: .875rem; }
  </style>
</head>
<body>
  <header>Chrona</header>
  <main>
    <section aria-labelledby="sign-in-heading">
      <h1 id="sign-in-heading">Sign in to Chrona</h1>
      <form action="/login" method="post">
        ${failed ? html`<p role="alert">The username or password is incorrect.</p>` : ''}
        <label>Username <input name="username" autocomplete="username" required></label>
        <div class="password-field">
          <label for="login-password">Password</label>
          <div class="password-input">
            <input id="login-password" name="password" type="password" autocomplete="current-password" required>
            <button id="password-toggle" type="button" aria-label="Show password" title="Show password"
              aria-controls="login-password" hidden>
              <span class="eye"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${eyePath}"/></svg></span>
              <span class="eye-off" hidden><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${eyeOffPath}"/></svg></span>
            </button>
          </div>
        </div>
        <button type="submit">Sign in</button>
      </form>
    </section>
  </main>
</body>
</html>`, failed ? 401 : 200)
}
