import { chromium, type Browser, type Page } from 'playwright'
import { pollForVerificationCode } from './graph-mail.js'

export type AccountInput = {
  email: string
  password: string
  msClientId: string
  msRefreshToken: string
}

export type RegisterResult = {
  success: boolean
  email: string
  awsPassword?: string
  error?: string
}

type Log = (msg: string) => void

const NAMES = [
  'James', 'John', 'Robert', 'Michael', 'David', 'William', 'Richard', 'Joseph', 'Thomas', 'Christopher',
  'Mary', 'Patricia', 'Jennifer', 'Linda', 'Barbara', 'Elizabeth', 'Susan', 'Jessica', 'Sarah', 'Karen'
]
const LAST_NAMES = [
  'Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Garcia', 'Miller', 'Davis', 'Wilson', 'Anderson',
  'Taylor', 'Thomas', 'Moore', 'Jackson', 'Martin', 'Lee', 'Thompson', 'White', 'Harris', 'Clark'
]

function randomName(): string {
  return NAMES[Math.floor(Math.random() * NAMES.length)] + ' ' + LAST_NAMES[Math.floor(Math.random() * LAST_NAMES.length)]
}

function makeAwsPassword(base: string): string {
  return base + 'Kw1!'
}

async function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms))
}

async function submitWithEnter(page: Page, selector: string, log: Log, description: string, timeout = 10000): Promise<boolean> {
  try {
    const el = page.locator(selector).first()
    await el.waitFor({ state: 'visible', timeout })
    await el.focus()
    await sleep(300)
    await page.keyboard.press('Enter')
    log(`✓ ${description} (focus+Enter)`)
    return true
  } catch (e) {
    log(`✗ ${description} 失败: ${e instanceof Error ? e.message.substring(0, 80) : e}`)
    return false
  }
}

async function fillField(page: Page, selector: string, value: string, log: Log, description: string, timeout = 10000): Promise<boolean> {
  try {
    const el = page.locator(selector).first()
    await el.waitFor({ state: 'visible', timeout })
    await el.fill(value)
    log(`✓ ${description}`)
    return true
  } catch (e) {
    log(`✗ ${description} 失败: ${e instanceof Error ? e.message.substring(0, 80) : e}`)
    return false
  }
}

export async function registerOne(
  account: AccountInput,
  deviceLogin: { userCode: string; verificationUri: string },
  log: Log,
  options: { proxyUrl?: string } = {}
): Promise<RegisterResult> {
  const awsPassword = makeAwsPassword(account.password)
  const name = randomName()
  let browser: Browser | null = null

  try {
    log(`邮箱: ${account.email}`)
    log(`姓名: ${name}`)
    log(`AWS密码: ${awsPassword}`)

    browser = await chromium.launch({
      headless: false,
      channel: 'chrome',
      args: ['--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check'],
      ...(options.proxyUrl ? { proxy: { server: options.proxyUrl } } : {})
    })

    const context = await browser.newContext({
      viewport: { width: 1400, height: 1000 },
      locale: 'en-US',
      timezoneId: 'America/New_York'
    })

    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => false })
    })

    const page = await context.newPage()

    // === Step 1: 打开注册页 ===
    const registerUrl = deviceLogin.verificationUri || `https://view.awsapps.com/start/#/device?user_code=${deviceLogin.userCode}`
    log(`打开注册页: ${registerUrl}`)
    await page.goto(registerUrl, { waitUntil: 'networkidle', timeout: 30000 })
    log('✓ 页面加载完成')

    // === Step 2: 输入邮箱 + Enter 提交 ===
    if (!await fillField(page, 'input[placeholder="username@example.com"]', account.email, log, '输入邮箱')) {
      throw new Error('未找到邮箱输入框')
    }
    await sleep(500)

    if (!await submitWithEnter(page, 'button[data-testid="test-primary-button"]', log, '提交邮箱')) {
      throw new Error('提交邮箱失败')
    }
    await sleep(4000)

    // === Step 3: 判断是注册还是登录 ===
    const nameSelector = 'input[placeholder="Maria José Silva"]'
    const passwordSelector = 'input[placeholder="Enter password"]'
    const verifySelector = 'input[placeholder="6-digit"]'

    const detected = await Promise.race([
      page.locator(nameSelector).first().waitFor({ state: 'visible', timeout: 10000 }).then(() => 'signup'),
      page.locator(passwordSelector).first().waitFor({ state: 'visible', timeout: 10000 }).then(() => 'login'),
      page.locator(verifySelector).first().waitFor({ state: 'visible', timeout: 10000 }).then(() => 'verify'),
    ]).catch(() => 'unknown')

    if (detected === 'login') {
      log('检测到已注册，切换到登录流程...')
      if (!await fillField(page, passwordSelector, awsPassword, log, '输入登录密码')) {
        throw new Error('未找到密码输入框')
      }
      await sleep(500)
      if (!await submitWithEnter(page, 'button[data-testid="test-primary-button"]', log, '提交密码')) {
        throw new Error('提交密码失败')
      }
      await sleep(3000)
    }

    if (detected === 'signup') {
      // === Step 4: 输入姓名 + Enter 提交（关键的 send-otp 步骤）===
      if (!await fillField(page, nameSelector, name, log, '输入姓名')) {
        throw new Error('未找到姓名输入框')
      }
      await sleep(500)

      if (!await submitWithEnter(page, 'button[data-testid="signup-next-button"]', log, '提交姓名 (send-otp)')) {
        throw new Error('提交姓名失败')
      }
      await sleep(5000)

      // === Step 5: 获取验证码 ===
      const codeInputSelectors = ['input[placeholder="6-digit"]', 'input[placeholder="6 位数"]', 'input[type="text"][class*="awsui_input"]']
      let codeSelector: string | null = null
      for (const sel of codeInputSelectors) {
        try {
          await page.locator(sel).first().waitFor({ state: 'visible', timeout: 10000 })
          codeSelector = sel
          break
        } catch { continue }
      }

      if (!codeSelector) {
        throw new Error('验证码输入框未出现（send-otp 可能被拦截）')
      }
      log('✓ 验证码输入框已出现')

      log('通过 Graph API 获取验证码...')
      const code = await pollForVerificationCode(account.msClientId, account.msRefreshToken, log, 120)
      if (!code) {
        throw new Error('无法获取验证码')
      }

      if (!await fillField(page, codeSelector, code, log, `输入验证码 ${code}`)) {
        throw new Error('输入验证码失败')
      }
      await sleep(1000)

      // 处理 Cookie 弹窗
      try {
        const cookieBtn = page.locator('button:has-text("Accept"), button:has-text("accept")').first()
        if (await cookieBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
          await cookieBtn.click({ force: true }).catch(() => {})
          log('处理了 Cookie 弹窗')
          await sleep(1000)
        }
      } catch {}

      // 提交验证码 — focus+Enter
      if (!await submitWithEnter(page, 'button[data-testid="email-verification-verify-button"]', log, '提交验证码 (verify-otp)')) {
        log('verify 按钮未找到，尝试备选按钮...')
        await submitWithEnter(page, 'button[data-testid="test-primary-button"]', log, '提交验证码 (备选)')
      }
      await sleep(5000)

      // === Step 6: 设置密码 ===
      const pwdSelectors = ['input[placeholder="Enter password"]', 'input[placeholder="Create password"]', 'input[type="password"]']
      let pwdFound = false
      for (const sel of pwdSelectors) {
        try {
          await page.locator(sel).first().waitFor({ state: 'visible', timeout: 15000 })
          pwdFound = true

          const pwdInputs = await page.locator(sel).all()
          if (pwdInputs.length >= 2) {
            await pwdInputs[0].fill(awsPassword)
            log('✓ 输入密码')
            await sleep(500)
            await pwdInputs[1].fill(awsPassword)
            log('✓ 输入确认密码')
          } else {
            await pwdInputs[0].fill(awsPassword)
            log('✓ 输入密码')
            await sleep(500)
            const confirmSels = ['input[placeholder="Re-enter password"]', 'input[placeholder="Confirm password"]']
            for (const cs of confirmSels) {
              try {
                const el = page.locator(cs).first()
                if (await el.isVisible({ timeout: 3000 }).catch(() => false)) {
                  await el.fill(awsPassword)
                  log('✓ 输入确认密码')
                  break
                }
              } catch { continue }
            }
          }
          break
        } catch { continue }
      }

      if (!pwdFound) {
        throw new Error('未找到密码输入框')
      }
      await sleep(500)

      // 提交密码 — focus+Enter
      if (!await submitWithEnter(page, 'button[data-testid="test-primary-button"]', log, '提交密码')) {
        await submitWithEnter(page, 'button:has-text("Continue")', log, '提交密码 (备选)')
      }
      await sleep(5000)
    }

    // === Step 7: 等待授权完成 ===
    log('等待授权确认页面...')
    for (let i = 0; i < 30; i++) {
      await sleep(2000)
      const bodyText = await page.textContent('body').catch(() => '')

      // 已经授权成功
      if (bodyText?.includes('successfully') || bodyText?.includes('You can close') || bodyText?.includes('Request approved')) {
        log('✓ 授权已完成')
        break
      }

      // "Allow" 按钮出现
      const allowBtn = page.locator('button:has-text("Allow")').first()
      if (await allowBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
        await submitWithEnter(page, 'button:has-text("Allow")', log, '授权允许')
        await sleep(3000)
        continue
      }

      // "Confirm and continue" 按钮
      const confirmBtn = page.locator('button:has-text("Confirm")').first()
      if (await confirmBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
        await submitWithEnter(page, 'button:has-text("Confirm")', log, '确认并继续')
        await sleep(3000)
        continue
      }

      // 通用 primary 按钮
      const primaryBtn = page.locator('button[data-testid="test-primary-button"]').first()
      if (await primaryBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
        await submitWithEnter(page, 'button[data-testid="test-primary-button"]', log, '确认按钮')
        await sleep(3000)
        continue
      }
    }

    log('✓ 注册流程完成')
    return { success: true, email: account.email, awsPassword }

  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    log(`✗ 失败: ${error}`)
    return { success: false, email: account.email, error }
  } finally {
    if (browser) await browser.close().catch(() => {})
  }
}
