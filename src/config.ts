import { Schema } from 'koishi'

export interface SendTarget {
  weiboUID: string
  forward: boolean
  blockwords: string
  keywords: string
  groupID: string
  sendAll: boolean
}

export interface Config {
  account: string
  platform: string
  interval: number
  cookie: string
  targets: SendTarget[]
}

export const Config: Schema<Config> = Schema.object({
  account: Schema.string().description('机器人账号（如 QQ 号）'),
  platform: Schema.string().default('onebot').description('账号平台'),
  interval: Schema.number().default(3).min(1).description('轮询间隔（分钟）'),
  cookie: Schema.string().default('').description('微博 Cookie（留空则自动获取访客 Cookie）'),
  targets: Schema.array(Schema.object({
    weiboUID: Schema.string().description('微博用户 UID'),
    forward: Schema.boolean().default(false).description('是否监听转发微博'),
    blockwords: Schema.string().default('').description('屏蔽词（分号分隔）'),
    keywords: Schema.string().default('').description('关键词（分号分隔，留空则不过滤）'),
    groupID: Schema.string().description('目标群组 ID'),
    sendAll: Schema.boolean().default(false).description('是否 @全体成员'),
  })).description('监听与推送配置'),
})
