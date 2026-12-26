// The site's only counter. One tiny file per event in a private store, and the file's path
// and upload time are the whole record. No IP address, no cookie, no browser details, no ID.
import { randomUUID } from 'node:crypto'
import { put } from '@vercel/blob'

/** Short and plain, so a tag from a link can never carry an email or a path. */
export const slug = (v, max = 40) => String(v ?? '').toLowerCase().replace(/[^a-z0-9.]+/g, '-').slice(0, max).replace(/^[-.]+|[-.]+$/g, '')

const SAME = {
  'twitter': 'x', 'twitter.com': 'x', 'x.com': 'x', 't.co': 'x',
  'reddit.com': 'reddit', 'www.reddit.com': 'reddit',
  'hackernews': 'hn', 'hacker-news': 'hn', 'news.ycombinator.com': 'hn',
  'google.com': 'google', 'www.google.com': 'google',
  'linkedin.com': 'linkedin', 'www.linkedin.com': 'linkedin'
}

/** Where a link says it was posted: src, then utm_source, then ref. */
export function tags(q) {
  const src = [q.get('src'), q.get('utm_source'), q.get('ref')].map(v => slug(v)).find(Boolean) || 'direct'
  return { src: SAME[src] || src, campaign: slug(q.get('utm_campaign')) || '-' }
}

const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|embedly|headless/i
/** Link previews, crawlers and prefetches are not downloads. */
export const isPerson = ({ method, headers }) => method === 'GET' && !BOT.test(headers['user-agent'] || '') && !/prefetch/.test(headers['sec-purpose'] || headers.purpose || '')

/** Saves one event. True if it was saved. It never throws, so counting can't break a download. */
export async function count(kind, ...parts) {
  const where = process.env.VERCEL_ENV === 'production' ? 'prod' : 'preview'
  const day = new Date().toISOString().slice(0, 10)
  try {
    await put([kind, where, day, ...parts, randomUUID()].join('/'), '1', { access: 'private', contentType: 'text/plain', abortSignal: AbortSignal.timeout(2500) })
    return true
  } catch (e) {
    console.error('count failed', kind, e.name)
    return false
  }
}
