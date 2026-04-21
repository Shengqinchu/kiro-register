import { fetch } from 'undici'

const DEFAULT_SCOPES = [
  'codewhisperer:completions',
  'codewhisperer:analysis',
  'codewhisperer:conversations',
  'codewhisperer:transformations',
  'codewhisperer:taskassist'
]

export type DeviceLoginResult = {
  success: true
  userCode: string
  verificationUri: string
  deviceCode: string
  clientId: string
  clientSecret: string
  expiresAt: number
  interval: number
} | { success: false; error: string }

export type PollResult = {
  success: true
  completed: false
  status: 'pending' | 'slow_down'
} | {
  success: true
  completed: true
  accessToken: string
  refreshToken: string
  clientId: string
  clientSecret: string
  region: string
} | { success: false; error: string }

export async function startDeviceLogin(region = 'us-east-1'): Promise<DeviceLoginResult> {
  const oidcBase = `https://oidc.${region}.amazonaws.com`
  const startUrl = 'https://view.awsapps.com/start'

  try {
    const regRes = await fetch(`${oidcBase}/client/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientName: 'Kiro IDE',
        clientType: 'public',
        scopes: DEFAULT_SCOPES,
        grantTypes: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token'],
        issuerUrl: startUrl
      })
    })

    if (!regRes.ok) return { success: false, error: `OIDC 客户端注册失败: ${regRes.status}` }

    const regData = await regRes.json() as any
    if (!regData.clientId || !regData.clientSecret) {
      return { success: false, error: 'OIDC 注册返回缺少 clientId/clientSecret' }
    }

    const authRes = await fetch(`${oidcBase}/device_authorization`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: regData.clientId, clientSecret: regData.clientSecret, startUrl })
    })

    if (!authRes.ok) return { success: false, error: `设备授权失败: ${authRes.status}` }

    const authData = await authRes.json() as any
    const interval = authData.interval ?? 5
    const expiresIn = authData.expiresIn ?? 600

    return {
      success: true,
      userCode: authData.userCode,
      verificationUri: authData.verificationUriComplete || authData.verificationUri,
      deviceCode: authData.deviceCode,
      clientId: regData.clientId,
      clientSecret: regData.clientSecret,
      expiresAt: Date.now() + expiresIn * 1000,
      interval
    }
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export async function pollDeviceAuth(params: {
  region: string
  clientId: string
  clientSecret: string
  deviceCode: string
}): Promise<PollResult> {
  const oidcBase = `https://oidc.${params.region}.amazonaws.com`

  try {
    const res = await fetch(`${oidcBase}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: params.clientId,
        clientSecret: params.clientSecret,
        grantType: 'urn:ietf:params:oauth:grant-type:device_code',
        deviceCode: params.deviceCode
      })
    })

    if (res.status === 200) {
      const data = await res.json() as any
      return {
        success: true, completed: true,
        accessToken: data.accessToken, refreshToken: data.refreshToken,
        clientId: params.clientId, clientSecret: params.clientSecret,
        region: params.region
      }
    }

    if (res.status === 400) {
      const err = await res.json() as any
      if (err.error === 'authorization_pending') return { success: true, completed: false, status: 'pending' }
      if (err.error === 'slow_down') return { success: true, completed: false, status: 'slow_down' }
      if (err.error === 'expired_token') return { success: false, error: '设备码已过期' }
      if (err.error === 'access_denied') return { success: false, error: '用户拒绝授权' }
      return { success: false, error: `授权错误: ${err.error}` }
    }

    return { success: false, error: `未知响应: ${res.status}` }
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) }
  }
}
