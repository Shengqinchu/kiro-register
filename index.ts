import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { startDeviceLogin, pollDeviceAuth } from './lib/auth.js'
import { registerOne, type AccountInput } from './lib/register.js'

function parseAccountLine(line: string): AccountInput | null {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) return null
  const parts = trimmed.split('----')
  if (parts.length < 4) return null
  return {
    email: parts[0].trim(),
    password: parts[1].trim(),
    msClientId: parts[2].trim(),
    msRefreshToken: parts[3].trim()
  }
}

async function loadAccounts(filePath: string): Promise<AccountInput[]> {
  const raw = await readFile(filePath, 'utf-8')
  return raw.split('\n').map(parseAccountLine).filter((a): a is AccountInput => a !== null)
}

function parseArgs() {
  const args = process.argv.slice(2)
  const get = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
  const has = (name: string) => args.includes(name)

  return {
    file: get('--file') || get('-f') || 'data/accounts.txt',
    count: parseInt(get('--count') || get('-n') || '0', 10),
    concurrency: parseInt(get('--concurrency') || get('-c') || '1', 10),
    delay: parseInt(get('--delay') || get('-d') || '3000', 10),
    proxy: get('--proxy'),
    output: get('--output') || get('-o') || 'data/output',
    region: get('--region') || 'us-east-1',
    help: has('--help') || has('-h')
  }
}

function printHelp() {
  console.log(`
AWS Builder ID 自动注册机

用法:
  npx tsx index.ts --file accounts.txt [选项]

选项:
  -f, --file <path>      Hotmail 账号文件 (默认: data/accounts.txt)
                         格式: 邮箱----密码----clientId----refreshToken
  -n, --count <num>      注册数量，0=全部 (默认: 0)
  -c, --concurrency <n>  并发数 (默认: 1)
  -d, --delay <ms>       每个任务间隔毫秒 (默认: 3000)
  --proxy <url>          代理地址
  -o, --output <dir>     输出目录 (默认: data/output)
  --region <region>      AWS 区域 (默认: us-east-1)
  -h, --help             显示帮助
`)
}

async function main() {
  const opts = parseArgs()
  if (opts.help) { printHelp(); return }

  const filePath = resolve(opts.file)
  let accounts: AccountInput[]
  try {
    accounts = await loadAccounts(filePath)
  } catch (e) {
    console.error(`无法读取账号文件: ${filePath}`)
    console.error(`请创建文件，每行格式: 邮箱----密码----clientId----refreshToken`)
    process.exitCode = 1
    return
  }

  if (accounts.length === 0) {
    console.error('账号文件为空')
    process.exitCode = 1
    return
  }

  const total = opts.count > 0 ? Math.min(opts.count, accounts.length) : accounts.length
  const selected = accounts.slice(0, total)

  console.log(`\n📧 加载了 ${accounts.length} 个账号，本次注册 ${total} 个，并发 ${opts.concurrency}`)
  if (opts.proxy) console.log(`🌐 代理: ${opts.proxy}`)
  console.log()

  const outputDir = resolve(opts.output)
  await mkdir(outputDir, { recursive: true })

  const results: any[] = []
  let ok = 0, fail = 0
  const startTime = Date.now()

  for (let i = 0; i < selected.length; i++) {
    const account = selected[i]
    const taskNum = i + 1

    const log = (msg: string) => {
      console.log(`[${taskNum}/${total}] ${msg}`)
    }

    if (i > 0 && opts.delay > 0) {
      log(`等待 ${opts.delay}ms...`)
      await new Promise(r => setTimeout(r, opts.delay))
    }

    log(`开始注册: ${account.email}`)

    // Step 1: 获取设备码
    log('获取 AWS 设备码...')
    const deviceLogin = await startDeviceLogin(opts.region)
    if (!deviceLogin.success) {
      log(`✗ 获取设备码失败: ${deviceLogin.error}`)
      results.push({ email: account.email, success: false, error: deviceLogin.error })
      fail++
      continue
    }
    log(`✓ userCode: ${deviceLogin.userCode}`)

    // Step 2: 浏览器注册
    const regResult = await registerOne(account, deviceLogin, log, { proxyUrl: opts.proxy })

    if (regResult.success) {
      // Step 3: 轮询获取 token
      log('等待 AWS 确认授权...')
      let kiroToken: any = null
      const endAt = deviceLogin.expiresAt
      let interval = Math.max(1000, deviceLogin.interval * 1000)

      while (Date.now() < endAt) {
        const poll = await pollDeviceAuth({
          region: opts.region,
          clientId: deviceLogin.clientId,
          clientSecret: deviceLogin.clientSecret,
          deviceCode: deviceLogin.deviceCode
        })

        if (!poll.success) { log(`✗ 轮询失败: ${poll.error}`); break }
        if (poll.completed) {
          kiroToken = {
            refreshToken: poll.refreshToken,
            accessToken: poll.accessToken,
            clientId: poll.clientId,
            clientSecret: poll.clientSecret,
            region: poll.region
          }
          break
        }
        if (poll.status === 'slow_down') interval += 5000
        await new Promise(r => setTimeout(r, interval))
      }

      if (kiroToken) {
        log(`✓ 注册成功！refreshToken: ${kiroToken.refreshToken.substring(0, 30)}...`)
        const entry = {
          email: account.email,
          awsPassword: regResult.awsPassword,
          ...kiroToken,
          registeredAt: new Date().toISOString()
        }
        results.push({ ...entry, success: true })

        // 保存单个结果
        const safeName = account.email.replace(/[^a-zA-Z0-9]/g, '_')
        await writeFile(
          resolve(outputDir, `${safeName}.json`),
          JSON.stringify(entry, null, 2), 'utf-8'
        )
        ok++
      } else {
        log('✗ 未获取到 Kiro token（设备码可能过期）')
        results.push({ email: account.email, success: false, error: '未获取到 token' })
        fail++
      }
    } else {
      results.push({ email: account.email, success: false, error: regResult.error })
      fail++
    }

    console.log()
  }

  // 保存汇总
  const elapsed = Math.round((Date.now() - startTime) / 1000)
  await writeFile(resolve(outputDir, 'results.json'), JSON.stringify(results, null, 2), 'utf-8')

  // 保存成功的为 builderid-template 格式（兼容 kiro-auto 切换工具）
  const successEntries = results.filter(r => r.success && r.refreshToken)
  if (successEntries.length > 0) {
    const template = successEntries.map(r => ({
      email: r.email,
      password: r.awsPassword,
      refreshToken: r.refreshToken,
      clientId: r.clientId,
      clientSecret: r.clientSecret
    }))
    await writeFile(resolve(outputDir, 'builderid-template.json'), JSON.stringify(template, null, 2), 'utf-8')
  }

  console.log('═══════════════════════════════════════')
  if (ok > 0 && fail === 0) {
    console.log(`✓ 全部成功！${ok}/${total} 个账号，耗时 ${elapsed}s`)
  } else if (ok > 0) {
    console.log(`△ 部分成功: ${ok} 成功 / ${fail} 失败，耗时 ${elapsed}s`)
  } else {
    console.log(`✗ 全部失败: ${fail}/${total}，耗时 ${elapsed}s`)
  }
  console.log(`📁 结果: ${resolve(outputDir, 'results.json')}`)
  if (successEntries.length > 0) {
    console.log(`📁 模板: ${resolve(outputDir, 'builderid-template.json')}`)
  }

  process.exitCode = fail > 0 ? 1 : 0
}

main().catch(e => {
  console.error(`致命错误: ${e instanceof Error ? e.stack : e}`)
  process.exitCode = 1
})
