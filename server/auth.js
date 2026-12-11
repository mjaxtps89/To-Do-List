import { getAdminClient } from './push.js'

export async function getAuthenticatedSession(request, supabase = getAdminClient()) {
  const authorization = request.headers.authorization || ''
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
  if (!token) return null

  const { data: { user }, error } = await supabase.auth.getUser(token)
  if (error || !user) return null
  return { user }
}
