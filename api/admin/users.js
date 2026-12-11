import { getAdminClient, parseBody } from '../../server/push.js'
import { getAuthenticatedSession, isMfaVerified } from '../../server/auth.js'

const userIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const statuses = new Set(['pending', 'approved', 'rejected', 'suspended'])
const roles = new Set(['user', 'admin'])

async function requireAdmin(supabase, userId) {
  const { data: profile, error } = await supabase
    .from('profiles')
    .select('id, role, status')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw error

  return profile?.role === 'admin' && profile.status === 'approved' ? profile : null
}

async function isLastApprovedAdmin(supabase, profile) {
  if (profile.role !== 'admin' || profile.status !== 'approved') return false

  const { count, error } = await supabase
    .from('profiles')
    .select('id', { count: 'exact', head: true })
    .eq('role', 'admin')
    .eq('status', 'approved')
  if (error) throw error
  return count <= 1
}

export default async function handler(request, response) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    return response.status(405).json({ error: 'Method not allowed.' })
  }

  try {
    const supabase = getAdminClient()
    const auth = await getAuthenticatedSession(request, supabase)
    if (!auth) return response.status(401).json({ error: 'Sign in as an admin to manage users.' })
    if (!auth.passwordVerified) return response.status(403).json({ error: 'Sign in with your password first.' })
    if (!await isMfaVerified(supabase, auth.user.id, auth.sessionId)) {
      return response.status(403).json({ error: 'Complete email OTP verification first.' })
    }

    const admin = await requireAdmin(supabase, auth.user.id)
    if (!admin) return response.status(403).json({ error: 'Admin access is required.' })

    const { action, userId, status, role } = parseBody(request)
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
      if (target.id === admin.id && status !== 'approved') {
        return response.status(400).json({ error: 'You cannot remove your own admin access.' })
      }
      if (status !== 'approved' && await isLastApprovedAdmin(supabase, target)) {
        return response.status(400).json({ error: 'The last approved admin cannot be suspended or disabled.' })
      }

      const { error } = await supabase.from('profiles').update({ status }).eq('id', target.id)
      if (error) throw error
      return response.status(200).json({ user: { ...target, status } })
    }

    if (action === 'update-role') {
      if (!roles.has(role)) return response.status(400).json({ error: 'Invalid account role.' })
      if (target.id === admin.id && role !== 'admin') {
        return response.status(400).json({ error: 'You cannot remove your own admin role.' })
      }
      if (role !== 'admin' && await isLastApprovedAdmin(supabase, target)) {
        return response.status(400).json({ error: 'The last approved admin cannot be demoted.' })
      }

      const { error } = await supabase.from('profiles').update({ role }).eq('id', target.id)
      if (error) throw error
      return response.status(200).json({ user: { ...target, role } })
    }

    if (action === 'delete-user') {
      if (target.id === admin.id) return response.status(400).json({ error: 'You cannot delete your own account from the admin portal.' })
      if (await isLastApprovedAdmin(supabase, target)) {
        return response.status(400).json({ error: 'The last approved admin cannot be deleted.' })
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
