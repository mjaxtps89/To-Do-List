import { Buffer } from 'node:buffer'
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import process from 'node:process'
import nodemailer from 'nodemailer'
import { getAdminClient, parseBody } from '../../server/push.js'
import { getAuthenticatedSession, isMfaVerified } from '../../server/auth.js'

function getOtpSecret() {
  const secret = process.env.MFA_OTP_SECRET
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new Error('MFA_OTP_SECRET must be configured with at least 32 bytes.')
  }
  return secret
}

function hashCode(secret, userId, sessionId, code) {
  return createHmac('sha256', secret)
    .update(`${userId}:${sessionId}:${code}`)
    .digest('hex')
}

function getMailer() {
  const host = process.env.SMTP_HOST
  const port = Number(process.env.SMTP_PORT)
  const user = process.env.SMTP_USER
  const password = process.env.SMTP_PASSWORD
  const fromEmail = process.env.SMTP_FROM_EMAIL
  const fromName = process.env.SMTP_FROM_NAME || 'Stella’s To-Do-Lists'

  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !user || !password || !fromEmail) {
    throw new Error('SMTP settings are incomplete.')
  }

  return {
    transport: nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass: password },
    }),
    from: `"${fromName.replace(/[\r\n"]/g, '')}" <${fromEmail}>`,
  }
}

export default async function handler(request, response) {
  response.setHeader('Cache-Control', 'no-store')
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    return response.status(405).json({ error: 'Method not allowed.' })
  }

  try {
    const supabase = getAdminClient()
    const auth = await getAuthenticatedSession(request, supabase)
    if (!auth) return response.status(401).json({ error: 'Sign in with your password first.' })
    if (!auth.passwordVerified) {
      return response.status(403).json({ error: 'Email and password sign-in is required before OTP verification.' })
    }

    let body
    try {
      body = parseBody(request)
    } catch {
      return response.status(400).json({ error: 'Invalid request.' })
    }

    if (body.action === 'status') {
      const verified = await isMfaVerified(supabase, auth.user.id, auth.sessionId)
      return response.status(200).json({ verified })
    }

    if (body.action === 'send') {
      if (!auth.user.email) return response.status(400).json({ error: 'This account has no email address.' })
      if (await isMfaVerified(supabase, auth.user.id, auth.sessionId)) {
        return response.status(200).json({ verified: true })
      }

      const secret = getOtpSecret()
      const { transport, from } = getMailer()
      const code = String(randomInt(100000, 1000000))
      const codeHash = hashCode(secret, auth.user.id, auth.sessionId, code)
      const { data: limit, error: limitError } = await supabase.rpc('create_email_otp_challenge', {
        p_user_id: auth.user.id,
        p_session_id: auth.sessionId,
        p_code_hash: codeHash,
      })
      if (limitError) throw limitError
      if (limit?.verified) return response.status(200).json({ verified: true })
      if (!limit?.allowed) {
        return response.status(429).json({
          error: 'Please wait before requesting another code.',
          retryAfter: Number(limit?.retry_after) || 0,
        })
      }

      await transport.sendMail({
        from,
        to: auth.user.email,
        subject: 'Your sign-in verification code',
        text: `Your Stella's To-Do-Lists verification code is ${code}. It expires in 10 minutes. If you did not request this, you can ignore this email.`,
        html: `<p>Your Stella's To-Do-Lists verification code is:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p><p>It expires in 10 minutes. If you did not request this, you can ignore this email.</p>`,
      })

      return response.status(200).json({ sent: true })
    }

    if (body.action === 'verify') {
      if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) {
        return response.status(400).json({ error: 'Enter the six-digit code from your email.' })
      }

      const secret = getOtpSecret()
      const submittedHash = hashCode(secret, auth.user.id, auth.sessionId, body.code)
      const { data: challenge, error: challengeError } = await supabase
        .from('email_otp_challenges')
        .select('code_hash, expires_at, attempts')
        .eq('user_id', auth.user.id)
        .eq('session_id', auth.sessionId)
        .maybeSingle()
      if (challengeError) throw challengeError

      let isCodeValid = false
      if (challenge && challenge.attempts < 5 && new Date(challenge.expires_at).getTime() > Date.now()) {
        const expected = Buffer.from(challenge.code_hash, 'hex')
        const supplied = Buffer.from(submittedHash, 'hex')
        isCodeValid = expected.length === supplied.length && timingSafeEqual(expected, supplied)
      }

      if (isCodeValid && !auth.user.email_confirmed_at) {
        const { error: confirmError } = await supabase.auth.admin.updateUserById(auth.user.id, { email_confirm: true })
        if (confirmError) throw confirmError
      }

      const { data: result, error: verifyError } = await supabase.rpc('complete_email_otp_challenge', {
        p_user_id: auth.user.id,
        p_session_id: auth.sessionId,
        p_code_valid: isCodeValid,
        p_code_hash: submittedHash,
      })
      if (verifyError) throw verifyError
      if (result !== 'verified') {
        return response.status(400).json({ error: 'That code is invalid or expired. Request a new code and try again.' })
      }

      return response.status(200).json({ verified: true })
    }

    return response.status(400).json({ error: 'Unsupported OTP action.' })
  } catch (error) {
    console.error('Could not process email OTP:', error)
    return response.status(503).json({ error: 'Email verification is not configured or is temporarily unavailable.' })
  }
}
