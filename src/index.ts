import { Context, Logger } from 'koishi'
import type {} from '@koishijs/plugin-console'
import { resolve } from 'path'
import axios from 'axios'
import { CookieStatus } from './client'

declare module '@koishijs/plugin-console' {
  interface Events {
    'weibo/qrcode'(): Promise<{ qrid: string; imageUrl: string }>
    'weibo/qrcode-poll'(qrid: string): Promise<{ status: string; nickname?: string; message?: string }>
    'weibo/set-cookie'(cookie: string): Promise<{ success: boolean; message: string }>
    'weibo/status'(): CookieStatus
    'weibo/logout'(): { success: boolean }
  }
}
import { Config, SendTarget } from './config'
import { WeiboClient, WeiboPost } from './client'
import { classifyPost, buildMessage, WeiboType } from './message'
import { matchKeywords, hasBlockwords, stripHtmlTags, sleep } from './utils'

export const name = 'weibo-post-monitor'
export { Config }

export const inject = {
  optional: ['console'],
}

export const usage = `
微博监控推送插件：定时拉取指定微博用户的最新帖子并推送到群聊。

- 支持视频、图文、转发等微博类型
- 支持关键词过滤与屏蔽词过滤
- 支持控制台扫码登录或手动填入 Cookie
- 支持自动获取访客 Cookie
`.trim()

const logger = new Logger(name)
const MAX_NEW_POSTS = 5

export function apply(ctx: Context, config: Config) {
  const client = new WeiboClient(logger, config.cookie || undefined)
  const seenPosts = new Map<string, Set<string>>()
  let initialized = false
  let polling = false

  // ========== Console Extension ==========

  ctx.inject(['console'], (ctx) => {
    ctx.console.addEntry({
      dev: resolve(__dirname, '../client/index.ts'),
      prod: resolve(__dirname, '../dist'),
    })

    // --- QR Code: request image ---
    ctx.console.addListener('weibo/qrcode', async () => {
      const timestamp = Date.now()
      const ua = client.getUserAgent()

      const res = await axios.get(
        `https://login.sina.com.cn/sso/qrcode/image?entry=weibo&size=180&callback=STK_${timestamp}`,
        {
          headers: {
            'referer': 'https://weibo.com/',
            'user-agent': ua,
          },
          responseType: 'text',
          timeout: 10000,
        },
      )

      const text: string = res.data
      const qridMatch = text.match(/"qrid"\s*:\s*"([^"]+)"/)
      const imageMatch = text.match(/"image"\s*:\s*"([^"]+)"/)

      if (!qridMatch?.[1] || !imageMatch?.[1]) {
        throw new Error('获取二维码失败：无法解析响应')
      }

      return {
        qrid: qridMatch[1],
        imageUrl: imageMatch[1].replace(/\\\//g, '/'),
      }
    })

    // --- QR Code: poll scan status ---
    ctx.console.addListener('weibo/qrcode-poll', async (qrid: string) => {
      const timestamp = Date.now()
      const ua = client.getUserAgent()

      try {
        const res = await axios.get(
          `https://login.sina.com.cn/sso/qrcode/check?entry=sso&qrid=${encodeURIComponent(qrid)}&callback=STK_${timestamp}`,
          {
            headers: {
              'referer': 'https://weibo.com/',
              'user-agent': ua,
            },
            responseType: 'text',
            timeout: 10000,
          },
        )

        const text: string = res.data
        const retcodeMatch = text.match(/"retcode"\s*:\s*(\d+)/)
        const retcode = retcodeMatch ? parseInt(retcodeMatch[1]) : -1

        // 50114006 = not scanned yet
        if (retcode === 50114006) {
          return { status: 'pending' }
        }

        // 50114007 = scanned, waiting confirm
        if (retcode === 50114007) {
          return { status: 'scanned' }
        }

        // 50114008 = expired
        if (retcode === 50114008) {
          return { status: 'expired' }
        }

        // 20000000 = success, extract alt
        if (retcode === 20000000) {
          const altMatch = text.match(/"alt"\s*:\s*"([^"]+)"/)
          if (!altMatch?.[1]) {
            return { status: 'error', message: '扫码成功但未获取到 alt 参数' }
          }

          const alt = altMatch[1]
          const cookie = await exchangeAltForCookie(alt, ua)
          const nickname = await fetchNickname(cookie, ua)
          client.updateCookie(cookie, 'qrcode', nickname)

          return { status: 'success', nickname }
        }

        return { status: 'error', message: `未知 retcode: ${retcode}` }
      } catch (err: any) {
        logger.error('二维码状态检查失败:', err)
        return { status: 'error', message: err?.message || '检查失败' }
      }
    })

    // --- Manual cookie ---
    ctx.console.addListener('weibo/set-cookie', async (cookie: string) => {
      if (!cookie?.trim()) {
        return { success: false, message: 'Cookie 不能为空' }
      }

      try {
        const nickname = await fetchNickname(cookie.trim(), client.getUserAgent())
        client.updateCookie(cookie.trim(), 'manual', nickname)
        return { success: true, message: `保存成功${nickname ? '，用户: ' + nickname : ''}` }
      } catch (err: any) {
        logger.warn('手动 Cookie 验证失败，仍然保存:', err?.message)
        client.updateCookie(cookie.trim(), 'manual')
        return { success: true, message: '已保存（无法验证有效性）' }
      }
    })

    // --- Status ---
    ctx.console.addListener('weibo/status', () => {
      return client.getCookieStatus()
    })

    // --- Logout ---
    ctx.console.addListener('weibo/logout', () => {
      client.clearCookie()
      return { success: true }
    })
  })

  // ========== Polling Logic ==========

  async function poll() {
    if (polling) return
    polling = true

    try {
      const groups = groupTargetsByUID(config.targets)

      for (const [uid, targets] of groups) {
        try {
          const posts = await client.getTimeline(uid)
          if (!posts.length) continue

          const seen = seenPosts.get(uid) ?? new Set<string>()
          if (!seenPosts.has(uid)) seenPosts.set(uid, seen)

          const newPosts = initialized
            ? posts.filter(p => !seen.has(p.mid))
            : []

          for (const p of posts) seen.add(p.mid)
          if (seen.size > 100) {
            const fresh = new Set(posts.map(p => p.mid))
            seenPosts.set(uid, fresh)
          }

          if (newPosts.length > MAX_NEW_POSTS) {
            logger.warn(`UID ${uid} 有 ${newPosts.length} 条新微博，仅推送最新 ${MAX_NEW_POSTS} 条`)
          }

          const batch = newPosts.slice(0, MAX_NEW_POSTS).reverse()
          for (const post of batch) {
            for (const target of targets) {
              await processAndSend(ctx, client, config, target, post)
            }
          }
        } catch (err) {
          logger.error(`拉取 UID ${uid} 微博失败:`, err)
        }

        if (groups.size > 1) await sleep(2000)
      }

      initialized = true
    } finally {
      polling = false
    }
  }

  const intervalMs = Math.max(config.interval, 1) * 60 * 1000
  ctx.setTimeout(poll, 5000)
  ctx.setInterval(poll, intervalMs)
}

// ========== Helpers ==========

function groupTargetsByUID(targets: SendTarget[]): Map<string, SendTarget[]> {
  const map = new Map<string, SendTarget[]>()
  for (const t of targets) {
    let list = map.get(t.weiboUID)
    if (!list) {
      list = []
      map.set(t.weiboUID, list)
    }
    list.push(t)
  }
  return map
}

async function processAndSend(
  ctx: Context,
  client: WeiboClient,
  config: Config,
  target: SendTarget,
  post: WeiboPost,
) {
  const type = classifyPost(post)

  if (type === WeiboType.Retweet && !target.forward) return

  const rawText = post.text_raw ?? ''
  if (!matchKeywords(rawText, target.keywords)) return
  if (hasBlockwords(rawText, target.blockwords)) return

  let fullText = rawText
  try {
    const longHtml = await client.getLongText(post.mid)
    if (longHtml) fullText = stripHtmlTags(longHtml)
  } catch {
    logger.warn(`获取 mid ${post.mid} 长文失败，使用原始文本`)
  }

  if (fullText !== rawText) {
    if (!matchKeywords(fullText, target.keywords)) return
    if (hasBlockwords(fullText, target.blockwords)) return
  }

  const message = buildMessage(post, type, fullText, target.sendAll)

  try {
    const bot = ctx.bots[`${config.platform}:${config.account}`]
    if (!bot) {
      logger.error(`未找到机器人实例 ${config.platform}:${config.account}`)
      return
    }
    await bot.sendMessage(target.groupID, message)
    logger.info(`已推送 ${post.user?.screen_name} 的微博 (mid: ${post.mid}) 到群 ${target.groupID}`)
  } catch (err) {
    logger.error(`发送消息到群 ${target.groupID} 失败:`, err)
  }
}

/**
 * Use the `alt` parameter from QR scan to exchange for login cookies
 * via the SSO login endpoint + crossDomainUrlList.
 */
async function exchangeAltForCookie(alt: string, ua: string): Promise<string> {
  const timestamp = Date.now()

  const loginRes = await axios.get(
    `https://login.sina.com.cn/sso/login.php?entry=weibo&returntype=TEXT&crossdomain=1&cdult=3&domain=weibo.com&alt=${encodeURIComponent(alt)}&savestate=30&callback=STK_${timestamp}`,
    {
      headers: {
        'referer': 'https://weibo.com/',
        'user-agent': ua,
      },
      responseType: 'text',
      timeout: 15000,
      maxRedirects: 0,
      validateStatus: (s) => s < 400,
    },
  )

  const loginText: string = loginRes.data
  const allCookies: string[] = [...(loginRes.headers['set-cookie'] || [])]

  // Extract crossDomainUrlList and visit each to collect cookies
  const urlListMatch = loginText.match(/"crossDomainUrlList"\s*:\s*(\[[^\]]*\])/)
  if (urlListMatch?.[1]) {
    try {
      const urls: string[] = JSON.parse(urlListMatch[1].replace(/'/g, '"'))
      for (const crossUrl of urls) {
        if (!crossUrl) continue
        try {
          const crossRes = await axios.get(crossUrl, {
            headers: { 'user-agent': ua, 'referer': 'https://weibo.com/' },
            responseType: 'text',
            timeout: 10000,
            maxRedirects: 5,
            validateStatus: (s) => s < 400,
          })
          allCookies.push(...(crossRes.headers['set-cookie'] || []))
        } catch {
          // some crossdomain URLs may fail, that's ok
        }
      }
    } catch {}
  }

  const merged = mergeCookieHeaders(allCookies)
  if (!merged) {
    throw new Error('扫码登录失败：未获取到有效 Cookie')
  }
  return merged
}

function mergeCookieHeaders(setCookies: string[]): string {
  const map = new Map<string, string>()
  for (const raw of setCookies) {
    const pair = raw.split(';')[0]
    const eqIdx = pair.indexOf('=')
    if (eqIdx > 0) {
      map.set(pair.slice(0, eqIdx).trim(), pair.slice(eqIdx + 1).trim())
    }
  }
  return Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join('; ')
}

async function fetchNickname(cookie: string, ua: string): Promise<string | undefined> {
  try {
    const res = await axios.get('https://www.weibo.com/ajax/profile/info', {
      headers: {
        'cookie': cookie,
        'user-agent': ua,
        'referer': 'https://weibo.com/',
      },
      timeout: 10000,
    })
    return res.data?.data?.user?.screen_name
  } catch {
    return undefined
  }
}
