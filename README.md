# Kiro Register

AWS Builder ID 自动注册机 — 使用 Hotmail/Outlook 邮箱批量注册，支持 Microsoft Graph API 自动收验证码。

## 特性

- **全自动注册**：输入邮箱 → 填姓名 → 收验证码 → 设密码 → 获取 Token，全程无需人工干预
- **Graph API 收码**：通过 Microsoft Graph API 自动读取 AWS 验证码邮件
- **TES 绕过**：使用 `focus() + Enter` 替代 `click()` 绕过 AWS Threat Evaluation Service
- **真实 Chrome**：调用系统安装的 Chrome 浏览器，避免 Playwright Chromium 被检测
- **批量支持**：支持批量注册，可配置并发数和间隔时间
- **输出兼容**：输出 `builderid-template.json` 格式，可直接用于 Kiro 账号切换工具

## 环境要求

| 要求 | 版本 | 说明 |
|------|------|------|
| Node.js | >= 18.0.0 | JavaScript 运行时 |
| Chrome | 已安装 | 系统安装的 Google Chrome 浏览器 |
| npm | >= 9.x | 包管理器 |

## 快速开始

```bash
# 克隆项目
git clone <repo-url>
cd kiro-register

# 安装依赖
npm install

# 准备账号文件
cp data/accounts.txt.example data/accounts.txt
# 编辑 data/accounts.txt，每行一个账号

# 开始注册
npm run register
```

## 账号文件格式

`data/accounts.txt`，每行一个账号，`----` 分隔：

```
邮箱----密码----clientId----refreshToken
```

示例：
```
user@outlook.com----MyPassword123----9e5f94bc-e8a4-4e73-b8be-63364c29d753----M.C514_SN1.0.U.-CppWJqq*MKVSRU...
```

> 需要带 Microsoft Graph API `Mail.Read` 权限的 refresh_token

## 命令行参数

```bash
npx tsx index.ts [选项]
```

| 参数 | 简写 | 默认值 | 说明 |
|------|------|--------|------|
| `--file` | `-f` | `data/accounts.txt` | 账号文件路径 |
| `--count` | `-n` | `0`（全部） | 注册数量 |
| `--concurrency` | `-c` | `1` | 并发数 |
| `--delay` | `-d` | `3000` | 每个任务间隔（毫秒） |
| `--proxy` | | 无 | 代理地址 |
| `--output` | `-o` | `data/output` | 输出目录 |
| `--region` | | `us-east-1` | AWS 区域 |

### 使用示例

```bash
# 注册 5 个账号
npx tsx index.ts -n 5

# 使用代理
npx tsx index.ts --proxy http://127.0.0.1:7890

# 指定账号文件和输出目录
npx tsx index.ts -f my-accounts.txt -o results/
```

## 输出文件

注册成功后在 `data/output/` 目录生成：

| 文件 | 说明 |
|------|------|
| `results.json` | 所有结果（含成功和失败） |
| `builderid-template.json` | 成功账号的 Kiro Token（兼容切换工具） |
| `{email}.json` | 每个成功账号的完整凭证 |

### builderid-template.json 格式

```json
[
  {
    "email": "user@outlook.com",
    "password": "MyPassword123Kw1!",
    "refreshToken": "aorAAAAA...",
    "clientId": "X0WMM8...",
    "clientSecret": "eyJraWQi..."
  }
]
```

## 技术实现

### 注册流程

```
1. AWS OIDC Device Code Flow → 获取 userCode + deviceCode
2. Playwright (真实 Chrome) 打开注册页
3. 输入邮箱 → focus+Enter 提交
4. 输入姓名 → focus+Enter 提交 (触发 send-otp)
5. Graph API 轮询邮箱 → 提取 6 位验证码
6. 输入验证码 → focus+Enter 提交
7. 设置密码 → focus+Enter 提交
8. 授权确认 → focus+Enter
9. 轮询 OIDC /token → 获取 refreshToken
```

### TES 绕过原理

AWS 的 Threat Evaluation Service (TES) 会检测 Playwright `element.click()` 产生的 CDP 协议级点击事件，返回 `{"errorCode":"BLOCKED","message":"Request was blocked by TES."}`。

解决方案：使用 `element.focus()` + `page.keyboard.press('Enter')` 替代所有按钮点击。键盘事件不走 CDP 点击协议，TES 不拦截。

### 关键配置

- `channel: 'chrome'`：使用系统 Chrome 而非 Playwright 内置 Chromium
- `navigator.webdriver = false`：移除自动化标记
- `locale: 'en-US'`：避免中文环境触发额外检测
- 密码自动补全：原密码 + `Kw1!` 后缀满足 AWS 密码规则

## 项目结构

```
kiro-register/
├── index.ts              # CLI 入口
├── lib/
│   ├── auth.ts           # AWS OIDC 设备码认证
│   ├── register.ts       # 浏览器自动化注册
│   └── graph-mail.ts     # Graph API 邮件读取
├── data/
│   ├── accounts.txt      # 账号文件（需自行创建）
│   └── output/           # 注册结果输出
├── package.json
├── tsconfig.json
└── README.md
```

## 常见问题

**Q: Chrome 未找到？**

确保系统安装了 Google Chrome 浏览器。Playwright 的 `channel: 'chrome'` 选项会自动查找系统 Chrome。

**Q: Graph API 返回 401？**

账号的 refresh_token 需要包含 `Mail.Read` 权限。部分低权限 token 无法读取邮件。

**Q: 注册时报 "BLOCKED by TES"？**

确保使用的是 `focus+Enter` 而非 `click()`。如果仍被拦截，尝试使用代理。

**Q: 密码不符合 AWS 规则？**

程序自动在原密码后追加 `Kw1!` 满足大小写+数字+特殊字符要求。

## 免责声明

本项目仅供学习研究使用，请遵守 AWS 服务条款和相关法律法规。使用本工具产生的任何后果由使用者自行承担。

## License

MIT
