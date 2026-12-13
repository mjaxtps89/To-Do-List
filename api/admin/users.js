import { getAdminClient, parseBody } from '../../server/push.js'
import { getAuthenticatedSession } from '../../server/auth.js'

const userIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const statuses = new Set(['pending', 'approved', 'rejected', 'suspended'])
const superAdminEmail = 'zmyujatawng@gmail.com'

async function requireSuperAdmin(supabase, userId) {
  const { data: profile, error } = await supabase
    .from('profiles')
    .select('id, email, role, status')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw error

  return profile?.role === 'super_admin'
    && profile.status === 'approved'
    && profile.email?.toLowerCase() === superAdminEmail
    ? profile
    : null
}

export default async function handler(request, response) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    return response.status(405).json({ error: 'Method not allowed.' })
  }

  try {
    const supabase = getAdminClient()
    const auth = await getAuthenticatedSession(request, supabase)
    if (!auth) {
      return response.status(401).json({
        error: 'Your sign-in session could not be verified. Sign out and back in; if this persists, make sure server SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY belong to the same project as VITE_SUPABASE_URL.',
      })
    }

    const superAdmin = await requireSuperAdmin(supabase, auth.user.id)
    if (!superAdmin) return response.status(403).json({ error: 'Super admin access is required.' })

    const { action, userId, status } = parseBody(request)
    if (typeof action !== 'string' || typeof userId !== 'string' || !userIdPattern.test(userId)) {
      return response.status(400).json({ error: 'Invalid user action.' })
    }

    const { data: target, error: targetError } = await supabase
      .from('profiles')
      .select('id, email, role, status')
      .eq('id', userId)
      .maybeSingle()
    if (targetError) throw targetError
    if (!target) return response.status(404).json({ error: 'User not found.' })

    if (action === 'update-status') {
      if (!statuses.has(status)) return response.status(400).json({ error: 'Invalid account status.' })
      if (target.role === 'super_admin' && status !== 'approved') {
        return response.status(400).json({ error: 'The super admin account must remain approved.' })
      }

      const { error } = await supabase.from('profiles').update({ status }).eq('id', target.id)
      if (error) throw error
      return response.status(200).json({ user: { ...target, status } })
    }

    if (action === 'delete-user') {
      if (target.role === 'super_admin') {
        return response.status(400).json({ error: 'The super admin account cannot be deleted here.' })
      }

      const { error } = await supabase.auth.admin.deleteUser(target.id)
      if (error) throw error
      return response.status(200).json({ deleted: true })
    }

    return response.status(400).json({ error: 'Unsupported user action.' })
  } catch (error) {
    console.error('Could not perform admin user action:', error)
    return response.status(500).json({ error: 'Could not complete the user action.' })
  }
}
