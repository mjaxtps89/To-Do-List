import { configureWebPush } from '../server/push.js'

export default function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET')
    return response.status(405).json({ error: 'Method not allowed.' })
  }

  try {
    const publicKey = configureWebPush()
    response.setHeader('Cache-Control', 'no-store')
    return response.status(200).json({ publicKey })
  } catch (error) {
    console.error('Push notifications are not configured:', error)
    return response.status(503).json({ error: 'Background notifications are not configured.' })
  }
}
