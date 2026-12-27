import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv } from 'vite'
import { Buffer } from 'node:buffer'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

const projectRoot = fileURLToPath(new URL('.', import.meta.url))

function localApiRoutes() {
  return {
    name: 'local-api-routes',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const requestUrl = new URL(request.url || '/', 'http://localhost')
        if (!requestUrl.pathname.startsWith('/api/')) {
          next()
          return
        }

        const route = requestUrl.pathname.slice('/api/'.length)
        if (!/^[a-z0-9][a-z0-9/_-]*$/.test(route)) {
          response.statusCode = 404
          response.setHeader('Content-Type', 'application/json; charset=utf-8')
          response.end(JSON.stringify({ error: 'API route not found.' }))
          return
        }

        try {
          if (request.method !== 'GET' && request.method !== 'HEAD') {
            const chunks = []
            let size = 0
            for await (const chunk of request) {
              size += chunk.length
              if (size > 1024 * 1024) {
                response.statusCode = 413
                response.setHeader('Content-Type', 'application/json; charset=utf-8')
                response.end(JSON.stringify({ error: 'Request body is too large.' }))
                return
              }
              chunks.push(chunk)
            }
            const body = Buffer.concat(chunks).toString('utf8')
            try {
              request.body = body ? JSON.parse(body) : {}
            } catch {
              response.statusCode = 400
              response.setHeader('Content-Type', 'application/json; charset=utf-8')
              response.end(JSON.stringify({ error: 'Invalid JSON request body.' }))
              return
            }
          }

          const { default: handler } = await server.ssrLoadModule(`/api/${route}.js`)
          response.status = (statusCode) => {
            response.statusCode = statusCode
            return response
          }
          response.json = (data) => {
            response.setHeader('Content-Type', 'application/json; charset=utf-8')
            response.end(JSON.stringify(data))
            return response
          }
          response.send = (data) => {
            response.end(data)
            return response
          }

          await handler(request, response)
          if (!response.writableEnded) response.end()
        } catch (error) {
          if (error.code === 'MODULE_NOT_FOUND' || error.code === 'ERR_LOAD_URL') {
            response.statusCode = 404
            response.setHeader('Content-Type', 'application/json; charset=utf-8')
            response.end(JSON.stringify({ error: 'API route not found.' }))
            return
          }
          server.config.logger.error(`Local API route failed: ${requestUrl.pathname}`, { error })
          if (!response.headersSent) {
            response.statusCode = 500
            response.setHeader('Content-Type', 'application/json; charset=utf-8')
          }
          if (!response.writableEnded) response.end(JSON.stringify({ error: 'Local API request failed.' }))
        }
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, projectRoot, '')
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] == null) process.env[key] = value
  }

  const publicOrigin = process.env.PUBLIC_APP_URL
    || process.env.VERCEL_PROJECT_PRODUCTION_URL
    || process.env.VERCEL_URL
  const siteUrl = publicOrigin
    ? new URL(publicOrigin.startsWith('http') ? publicOrigin : `https://${publicOrigin}`).origin
    : null

  return {
    plugins: [
      tailwindcss(),
      localApiRoutes(),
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
  }
})
