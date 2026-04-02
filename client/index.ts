import { Context } from '@koishijs/client'
import Page from './page.vue'

export default (ctx: Context) => {
  ctx.page({
    name: '微博登录',
    icon: 'activity:weibo',
    path: '/weibo-login',
    component: Page,
  })
}
