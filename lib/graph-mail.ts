import { fetch } from 'undici'

const AWS_SENDERS = ['no-reply@signin.aws', 'no-reply@verify.signin.aws', 'noreply@amazon.com']

const CODE_PATTERNS = [
  /(?:verification\s*code|验证码|Your code is|code is)[：:\s]*(\d{6})/gi,
  /(?:is|为)[：:\s]*(\d{6})\b/gi,
  /^\s*(\d{6})\s*$/gm,
  />\s*(\d{6})\s*</gi
]

function extractCode(text: string): string | null {
  if (!text) return null
  for (const pattern of CODE_PATTERNS) {
    pattern.lastIndex = 0
    let match
    while ((match = pattern.exec(text)) !== null) {
      const code = match[1]
      if (code && /^\d{6}$/.test(code)) {
        const start = Math.max(0, match.index - 20)
        const end = Math.min(text.length, match.index + match[0].length + 20)
        const ctx = text.slice(start, end)
        if (ctx.includes('#' + code)) continue
        if (/color[:\s]*[^;]*\d{6}/i.test(ctx)) continue
        if (/\d{7,}/.test(ctx)) continue
        return code
      }
    }
  }
  return null
}

function htmlToText(html: string): string {
  if (!html) return ''
  let text = html
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  return text.trim()
}

export async function getGraphAccessToken(clientId: string, refreshToken: string): Promise<string | null> {
  const endpoints = [
    { url: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token', scope: 'https://graph.microsoft.com/Mail.Read' },
    { url: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', scope: 'https://graph.microsoft.com/Mail.Read' },
    { url: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token', scope: 'https://graph.microsoft.com/.default' },
    { url: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token', scope: null },
  ]

  for (const ep of endpoints) {
    try {
      const body = new URLSearchParams()
      body.append('client_id', clientId)
      body.append('refresh_token', refreshToken)
      body.append('grant_type', 'refresh_token')
      if (ep.scope) body.append('scope', ep.scope)

      const res = await fetch(ep.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      })

      if (res.ok) {
        const data = await res.json() as any
        if (data.access_token) return data.access_token
      }
    } catch { continue }
  }
  return null
}

export async function pollForVerificationCode(
  clientId: string,
  refreshToken: string,
  log: (msg: string) => void,
  timeoutSec = 120
): Promise<string | null> {
  log('获取 Graph API access_token...')
  const accessToken = await getGraphAccessToken(clientId, refreshToken)
  if (!accessToken) {
    log('✗ 无法获取 Graph access_token（此号可能不支持 Mail.Read）')
    return null
  }
  log('✓ access_token 已获取')

  const startTime = Date.now()
  const checkInterval = 5000
  const checkedIds = new Set<string>()

  while (Date.now() - startTime < timeoutSec * 1000) {
    try {
      const params = new URLSearchParams({
        '$top': '20',
        '$orderby': 'receivedDateTime desc',
        '$select': 'id,subject,from,receivedDateTime,bodyPreview,body'
      })

      const mailRes = await fetch(`https://graph.microsoft.com/v1.0/me/messages?${params}`, {
        headers: { 'Authorization': `Bearer ${accessToken}` }
      })

      if (!mailRes.ok) {
        log(`邮件获取失败: ${mailRes.status}`)
        await new Promise(r => setTimeout(r, checkInterval))
        continue
      }

      const mailData = await mailRes.json() as any
      const messages = mailData.value || []
      log(`检查 ${messages.length} 封邮件...`)

      for (const mail of messages) {
        const from = mail.from?.emailAddress?.address?.toLowerCase() || ''
        const isAws = AWS_SENDERS.some(s => from.includes(s.toLowerCase()))

        if (isAws && !checkedIds.has(mail.id)) {
          checkedIds.add(mail.id)
          log(`发现 AWS 邮件: ${mail.subject?.substring(0, 50)}`)

          let code = extractCode(htmlToText(mail.body?.content || ''))
          if (!code) code = extractCode(mail.body?.content || '')
          if (!code) code = extractCode(mail.bodyPreview || '')

          if (code) {
            log(`✓ 找到验证码: ${code}`)
            return code
          }
        }
      }

      log(`未找到验证码，${checkInterval / 1000}s 后重试...`)
      await new Promise(r => setTimeout(r, checkInterval))

    } catch (e) {
      log(`获取邮件异常: ${e}`)
      await new Promise(r => setTimeout(r, checkInterval))
    }
  }

  log('✗ 获取验证码超时')
  return null
}
