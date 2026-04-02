export function stripHtmlTags(html: string): string {
  if (!html) return ''

  let text = html
  text = text.replace(/<br\s*\/?>/gi, '\n')
  text = text.replace(/<img[^>]*>/gi, '')

  let prev = ''
  let iterations = 0
  while (text !== prev && iterations < 10) {
    prev = text
    text = text.replace(/<a[^>]*>([\s\S]*?)<\/a>/gi, '$1')
    iterations++
  }

  text = text.replace(/<[^>]+>/g, '')

  text = text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')

  text = text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return text
}

export function matchKeywords(text: string, keywords: string): boolean {
  if (!keywords) return true
  const list = keywords.split(';').filter(Boolean)
  if (!list.length) return true
  return list.some(kw => text.includes(kw))
}

export function hasBlockwords(text: string, blockwords: string): boolean {
  if (!blockwords) return false
  const list = blockwords.split(';').filter(Boolean)
  if (!list.length) return false
  return list.some(bw => text.includes(bw))
}

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
