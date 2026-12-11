import process from 'node:process'

function escapeXml(value) {
  const validXmlText = Array.from(String(value ?? '')).filter((character) => {
    const codePoint = character.codePointAt(0)
    return codePoint === 0x9
      || codePoint === 0xa
      || codePoint === 0xd
      || (codePoint >= 0x20 && codePoint <= 0xd7ff)
      || (codePoint >= 0xe000 && codePoint <= 0xfffd)
      || (codePoint >= 0x10000 && codePoint <= 0x10ffff)
  }).join('')

  return validXmlText
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function getSiteUrl(request) {
  const configuredOrigin = process.env.PUBLIC_APP_URL
    || process.env.VERCEL_PROJECT_PRODUCTION_URL
    || process.env.VERCEL_URL
  if (configuredOrigin) {
    const origin = configuredOrigin.startsWith('http') ? configuredOrigin : `https://${configuredOrigin}`
    return new URL(origin).origin
  }

  const host = request.headers['x-forwarded-host'] || request.headers.host
  const protocol = request.headers['x-forwarded-proto'] || 'https'
  return `${protocol}://${host}`
}

export default async function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET')
    return response.status(405).send('Method not allowed')
  }

  const supabaseUrl = process.env.VITE_SUPABASE_URL
  const supabaseKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY
    || process.env.VITE_SUPABASE_ANON_KEY

  if (!supabaseUrl || !supabaseKey) {
    return response.status(500).send('Task feed is not configured.')
  }

  try {
    const url = new URL('/rest/v1/tasks', supabaseUrl)
    url.search = new URLSearchParams({
      select: 'id,title,category,priority,due_date,due_time,due_timezone,completed,created_at',
      order: 'created_at.desc',
      limit: '50',
    }).toString()

    const tasksResponse = await fetch(url, {
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
      },
    })

    if (!tasksResponse.ok) {
      console.error('Could not load tasks for RSS feed:', tasksResponse.status)
      return response.status(502).send('Could not load the task feed.')
    }

    const siteUrl = getSiteUrl(request)
    const tasks = await tasksResponse.json()
    const items = tasks.map((task) => {
      const taskUrl = `${siteUrl}/#task-${task.id}`
      const due = task.due_date
        ? `Due: ${task.due_date}${task.due_time ? ` ${task.due_time.slice(0, 5)}` : ''}${task.due_timezone ? ` (${task.due_timezone})` : ''}`
        : null
      const description = [
        `Category: ${task.category}`,
        `Priority: ${task.priority}`,
        `Status: ${task.completed ? 'Completed' : 'To do'}`,
        due,
      ].filter(Boolean).join(' · ')

      return `    <item>
      <title>${escapeXml(task.title)}</title>
      <link>${escapeXml(taskUrl)}</link>
      <guid isPermaLink="true">${escapeXml(taskUrl)}</guid>
      <description>${escapeXml(description)}</description>
      <category>${escapeXml(task.category)}</category>
      <pubDate>${new Date(task.created_at).toUTCString()}</pubDate>
    </item>`
    }).join('\n')

    response.setHeader('Content-Type', 'application/rss+xml; charset=utf-8')
    response.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300, stale-while-revalidate=600')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    return response.status(200).send(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Stella's To-Do-Lists</title>
    <link>${escapeXml(siteUrl)}</link>
    <atom:link href="${escapeXml(siteUrl)}/api/feed" rel="self" type="application/rss+xml" />
    <description>Latest tasks from the public Stella's To-Do-Lists workspace.</description>
    <language>en</language>
    <ttl>5</ttl>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${items}
  </channel>
</rss>`)
  } catch (error) {
    console.error('Could not generate the RSS feed:', error)
    return response.status(500).send('Could not generate the task feed.')
  }
}
