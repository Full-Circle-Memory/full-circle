// /v?p=index&r=news.ycombinator.com counts one page visit, sent by links.js after the page loads.
// It saves the page, the link's tag or the site you came from, and your country. Nothing else.
import { count, isPerson, slug, tags } from './_count.js'

const PAGES = new Set(['index', 'pricing', 'privacy'])

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-robots-tag', 'noindex')
  if (req.method !== 'POST') return res.status(405).end()
  const q = new URL(req.url, 'http://site').searchParams
  const page = slug(q.get('p'), 20)
  if (!PAGES.has(page)) return res.status(400).end()
  // A link's own tag wins, then the site that sent the visit. Moving between our pages is 'site'.
  let { src, campaign } = tags(q)
  if (q.get('r') === 'site') src = 'site'
  else if (src === 'direct' && q.get('r')) src = tags(new URLSearchParams({ src: q.get('r').replace(/^www\./, '') })).src
  const country = slug(req.headers['x-vercel-ip-country'], 2) || '-'
  const ok = isPerson({ method: 'GET', headers: req.headers }) && await count('view', page, src, campaign, country)
  res.status(ok ? 204 : 202).end()
}
