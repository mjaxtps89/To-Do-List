import { Buffer } from 'node:buffer'
import { getAdminClient } from './push.js'

const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function getAuthenticatedSession(request, supabase = getAdminClient()) {
  const authorization = request.headers.authorization || ''
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
  if (!token) return null

  const { data: { user }, error } = await supabase.auth.getUser(token)
  if (error || !user) return null

  try {
    const parts = token.split('.')
    if (parts.length !== 3) return null
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    const sessionId = claims.session_id
    if (claims.sub !== user.id || !sessionIdPattern.test(sessionId)) return null
    const passwordVerified = Array.isArray(claims.amr)
      && claims.amr.some((factor) => factor?.method === 'password')
    return { user, sessionId, passwordVerified }
  } catch {
    return null
  }
}

export async function isMfaVerified(supabase, userId, sessionId) {
  const { data, error } = await supabase
    .from('mfa_verified_sessions')
    .select('session_id')
    .eq('user_id', userId)
    .eq('session_id', sessionId)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle()

  if (error) throw error
  return Boolean(data)
}
