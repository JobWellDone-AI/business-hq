import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { APP_NAME } from './lib/brand'

document.title = APP_NAME

const rootEl = document.getElementById('root')!

// Load App dynamically so a startup error (e.g. missing VITE_SUPABASE_* env
// vars on a Vercel preview) shows on screen instead of a blank page.
import('./App.tsx')
  .then(({ default: App }) => {
    createRoot(rootEl).render(
      <StrictMode>
        <App />
      </StrictMode>,
    )
  })
  .catch((e: unknown) => {
    console.error(e)
    const pre = document.createElement('pre')
    pre.style.cssText = 'margin:2rem;white-space:pre-wrap;font:14px ui-monospace,monospace;color:#b91c1c'
    pre.textContent = `${APP_NAME} failed to start:\n\n${e instanceof Error ? e.message : String(e)}`
    rootEl.replaceChildren(pre)
  })
