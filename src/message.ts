import { h } from 'koishi'
import { WeiboPost } from './client'

export enum WeiboType {
  Video = 'video',
  Retweet = 'retweet',
  Image = 'image',
  Text = 'text',
}

export function classifyPost(post: WeiboPost): WeiboType {
  if (post.retweeted_status) return WeiboType.Retweet
  if (post.pic_ids?.length) return WeiboType.Image
  if (post.page_info?.object_type === 'video') return WeiboType.Video
  return WeiboType.Text
}

export function buildMessage(
  post: WeiboPost,
  type: WeiboType,
  fullText: string,
  sendAll: boolean,
): string {
  const name = post.user?.screen_name ?? '未知用户'
  const link = `https://m.weibo.cn/status/${post.mid}`
  const parts: string[] = []

  if (sendAll) {
    parts.push(String(h('at', { type: 'all' })))
  }

  switch (type) {
    case WeiboType.Video: {
      const videoUrl = post.page_info?.media_info?.h5_url ?? ''
      parts.push(`${name} 发布了视频微博：`)
      parts.push(fullText)
      if (videoUrl) parts.push(`视频链接：${videoUrl}`)
      break
    }

    case WeiboType.Retweet: {
      const retweetedName = post.retweeted_status!.user?.screen_name ?? '未知用户'
      parts.push(`${name} 转发了 ${retweetedName} 的微博：`)
      parts.push(fullText)
      break
    }

    case WeiboType.Image: {
      parts.push(`${name} 发布了微博：`)
      parts.push(fullText)
      const picIds = post.pic_ids ?? []
      const picInfos = post.pic_infos ?? {}
      for (const pid of picIds) {
        const url = picInfos[pid]?.large?.url
        if (url) parts.push(String(h.image(url)))
      }
      break
    }

    default: {
      parts.push(`${name} 发布了微博：`)
      parts.push(fullText)
      break
    }
  }

  parts.push(`微博链接：${link}`)
  return parts.join('\n')
}
