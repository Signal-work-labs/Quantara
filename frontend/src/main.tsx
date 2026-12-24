import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/lato/400.css'
import '@fontsource/lato/700.css'
import '@fontsource/poppins/600.css'
import '@fontsource/source-code-pro/500.css'
import './index.css'
import App from './App'
import { reloadOnce } from './lib/reloadOnce'

// A page file from an older build is gone after a deploy: load the new build instead of failing
window.addEventListener('vite:preloadError', event => {
  if (reloadOnce()) event.preventDefault()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
