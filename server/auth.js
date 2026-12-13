import { getAdminClient } from './push.js'

export async function getAuthenticatedSession(request, supabase = getAdminClient()) {
  const authorization = request.headers?.authorization || request.headers?.Authorization || ''
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
  if (!token) return null

  const { data: { user }, error } = await supabase.auth.getUser(token)
  if (error || !user) {
    console.warn('Could not verify the API bearer token with Supabase:', error?.message || 'No user returned.')
    return null
  }
  return { user }
}
