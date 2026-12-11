import process from 'node:process'
import { createClient } from '@supabase/supabase-js'
import { getAdminClient, parseBody } from '../../server/push.js'

const usernamePattern = /^[a-z0-9_]{3,24}$/

export default async function handler(request, response) {
  response.setHeader('Cache-Control', 'no-store')
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    return response.status(405).json({ error: 'Method not allowed.' })
  }

  let credentials
  try {
    credentials = parseBody(request)
  } catch {
    return response.status(400).json({ error: 'Invalid sign-in request.' })
  }

  const username = typeof credentials.username === 'string'
    ? credentials.username.trim().toLowerCase()
    : ''
  const password = typeof credentials.password === 'string' ? credentials.password : ''
  if (!usernamePattern.test(username) || !password || password.length > 256) {
    return response.status(400).json({ error: 'Enter a valid username and password.' })
  }

  try {
    const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
    const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY
      || process.env.VITE_SUPABASE_PUBLISHABLE_KEY
      || process.env.VITE_SUPABASE_ANON_KEY
    if (!supabaseUrl || !publishableKey || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return response.status(503).json({
        error: 'Admin sign-in is not configured. Set SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SERVICE_ROLE_KEY in the server environment, then redeploy.',
      })
    }

    const adminClient = getAdminClient()
    const { data: profile, error: profileError } = await adminClient
      .from('profiles')
      .select('email, role, status')
      .eq('username', username)
      .maybeSingle()

    if (profileError) throw profileError
    if (!profile?.email || profile.role !== 'admin' || profile.status !== 'approved') {
      return response.status(401).json({ error: 'Invalid admin username or password.' })
    }

    const authClient = createClient(supabaseUrl, publishableKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    })
    const { data, error } = await authClient.auth.signInWithPassword({
      email: profile.email,
      password,
    })
    if (error || !data.session) {
      return response.status(401).json({ error: 'Invalid admin username or password.' })
    }

    return response.status(200).json({ session: data.session })
  } catch (error) {
    console.error('Admin username sign-in failed:', error)
    return response.status(503).json({ error: 'Admin sign-in is temporarily unavailable. Please try again.' })
  }
}
