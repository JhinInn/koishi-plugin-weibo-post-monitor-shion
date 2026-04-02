import axios from 'axios'
import { Logger } from 'koishi'

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.6167.85 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.6045.199 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
]

export interface WeiboUser {
  id: number
  screen_name: string
  profile_image_url?: string
}

export interface WeiboPost {
  mid: string
  created_at: string
  text_raw: string
  text: string
  user: WeiboUser
  pic_ids?: string[]
  pic_infos?: Record<string, { large: { url: string } }>
  page_info?: {
    object_type: string
    media_info?: { h5_url?: string; stream_url_hd?: string }
  }
  retweeted_status?: WeiboPost
}

interface TimelineResponse {
  data: { list: WeiboPost[] }
}

interface ExtendResponse {
  ok: number
  data: { longTextContent?: string }
}

export type CookieSource = 'qrcode' | 'manual' | 'config' | 'visitor' | 'none'

export interface CookieStatus {
  loggedIn: boolean
  nickname?: string
  source: CookieSource
}

export class WeiboClient {
  private cookie = ''
  private userAgent: string
  private isManualCookie: boolean
  private cookieSource: CookieSource = 'none'
  private nickname?: string
  private readonly logger: Logger

  constructor(logger: Logger, manualCookie?: string) {
    this.logger = logger
    this.userAgent = this.randomUA()
    if (manualCookie) {
      this.cookie = manualCookie
      this.isManualCookie = true
      this.cookieSource = 'config'
    } else {
      this.isManualCookie = false
    }
  }

  updateCookie(cookie: string, source: CookieSource, nickname?: string) {
    this.cookie = cookie
    this.cookieSource = source
    this.isManualCookie = source !== 'visitor'
    this.nickname = nickname
    this.logger.info(`Cookie 已更新 (来源: ${source}${nickname ? ', 用户: ' + nickname : ''})`)
  }

  clearCookie() {
    this.cookie = ''
    this.cookieSource = 'none'
    this.isManualCookie = false
    this.nickname = undefined
    this.logger.info('Cookie 已清除，将回退到访客模式')
  }

  getCookieStatus(): CookieStatus {
    return {
      loggedIn: !!this.cookie && this.cookieSource !== 'visitor',
      nickname: this.nickname,
      source: this.cookie ? this.cookieSource : 'none',
    }
  }

  getCookie(): string {
    return this.cookie
  }

  getUserAgent(): string {
    return this.userAgent
  }

  private randomUA(): string {
    return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)]
  }

  private extractXSRFToken(): string | undefined {
    return this.cookie.match(/XSRF-TOKEN=([^;]+)/i)?.[1]
  }

  private generateRequestId(): string {
    const hex = '0123456789abcdef'
    let id = ''
    for (let i = 0; i < 32; i++) id += hex[Math.floor(Math.random() * 16)]
    return id
  }

  private mergeCookies(setCookies: string[]): string {
    return setCookies.map(c => c.split(';')[0]).join('; ')
  }

  async ensureCookie(): Promise<void> {
    if (this.cookie) return
    await this.refreshCookie()
  }

  async refreshCookie(): Promise<void> {
    if (this.isManualCookie) {
      throw new Error('手动 Cookie 模式下无法自动刷新，请检查 Cookie 是否有效')
    }

    this.userAgent = this.randomUA()
    const requestId = this.generateRequestId()

    const commonHeaders = {
      'user-agent': this.userAgent,
      'accept': '*/*',
      'origin': 'https://passport.weibo.com',
      'referer': 'https://passport.weibo.com/visitor/visitor',
    }

    const step1 = await axios.post(
      'https://passport.weibo.com/visitor/genvisitor2',
      `cb=visitor_gray_callback&ver=20250916&request_id=${requestId}&tid=&from=weibo&webdriver=false&return_url=https://weibo.com/`,
      {
        headers: { ...commonHeaders, 'content-type': 'application/x-www-form-urlencoded' },
        responseType: 'text',
      },
    )

    const allSetCookies: string[] = [...(step1.headers['set-cookie'] || [])]
    const jsonMatch = (step1.data as string).match(/visitor_gray_callback\s*\(\s*(\{[\s\S]*\})\s*\)/)
    if (!jsonMatch?.[1]) {
      throw new Error('访客 Cookie 获取失败：无法解析 genvisitor2 响应')
    }

    const visitorId: string = JSON.parse(jsonMatch[1])?.data?.tid
    if (!visitorId) {
      throw new Error('访客 Cookie 获取失败：未获取到 visitor id')
    }

    const step2 = await axios.get(
      `https://passport.weibo.com/visitor/visitor?a=incarnate&t=${encodeURIComponent(visitorId)}`,
      {
        headers: { ...commonHeaders, cookie: this.mergeCookies(allSetCookies) },
        responseType: 'text',
      },
    )

    allSetCookies.push(...(step2.headers['set-cookie'] || []))
    this.cookie = this.mergeCookies(allSetCookies)
    this.logger.info('访客 Cookie 获取成功')
  }

  private buildTimelineHeaders(uid: string): Record<string, string> {
    const headers: Record<string, string> = {
      'accept': 'application/json, text/plain, */*',
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'cache-control': 'no-cache',
      'cookie': this.cookie,
      'referer': `https://www.weibo.com/u/${uid}`,
      'user-agent': this.userAgent,
    }
    const xsrf = this.extractXSRFToken()
    if (xsrf) headers['x-xsrf-token'] = xsrf
    return headers
  }

  async getTimeline(uid: string): Promise<WeiboPost[]> {
    await this.ensureCookie()

    const url = `https://www.weibo.com/ajax/statuses/mymblog?uid=${uid}`

    try {
      const res = await axios.get<TimelineResponse>(url, {
        headers: this.buildTimelineHeaders(uid),
        timeout: 15000,
      })
      return res.data?.data?.list ?? []
    } catch (error: any) {
      if (error.response?.status === 403 && !this.isManualCookie) {
        this.logger.warn(`UID ${uid} 返回 403，刷新 Cookie 后重试`)
        await this.refreshCookie()
        const res = await axios.get<TimelineResponse>(url, {
          headers: this.buildTimelineHeaders(uid),
          timeout: 15000,
        })
        return res.data?.data?.list ?? []
      }
      throw error
    }
  }

  async getLongText(mid: string): Promise<string | null> {
    if (!this.cookie) return null

    const headers: Record<string, string> = {
      'accept': 'application/json, text/plain, */*',
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'cache-control': 'no-cache',
      'referer': `https://m.weibo.cn/status/${mid}`,
      'user-agent': this.userAgent,
      'cookie': this.cookie,
      'x-requested-with': 'XMLHttpRequest',
      'mweibo-pwa': '1',
    }
    const xsrf = this.extractXSRFToken()
    if (xsrf) headers['x-xsrf-token'] = xsrf

    try {
      const res = await axios.get<ExtendResponse>(
        `https://m.weibo.cn/statuses/extend?id=${mid}`,
        { headers, timeout: 10000 },
      )
      if (res.data?.ok === 1 && res.data.data?.longTextContent) {
        return res.data.data.longTextContent
      }
      return null
    } catch {
      return null
    }
  }
}
