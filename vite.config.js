import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import process from 'node:process'

const publicOrigin = process.env.PUBLIC_APP_URL
  || process.env.VERCEL_PROJECT_PRODUCTION_URL
  || process.env.VERCEL_URL
const siteUrl = publicOrigin
  ? new URL(publicOrigin.startsWith('http') ? publicOrigin : `https://${publicOrigin}`).origin
  : null

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'absolute-social-metadata',
      transformIndexHtml(html) {
        if (!siteUrl) return html
        return html
          .replace('content="/" />', `content="${siteUrl}/" />`)
          .replaceAll('content="/app-icon-512.png"', `content="${siteUrl}/app-icon-512.png"`)
          .replace('href="/api/feed"', `href="${siteUrl}/api/feed"`)
      },
    },
  ],
})
