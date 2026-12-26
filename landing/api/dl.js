// /dl?src=x&utm_campaign=demo-1 counts one download by link, then sends the browser to the newest DMG.
import { count, isPerson, slug, tags } from './_count.js'

const RELEASES = 'https://github.com/Full-Circle-Memory/full-circle/releases'
let found = { url: null, until: 0 }

/** The newest DMG, or the release page if GitHub is slow or the file has another name. */
async function latest() {
  if (Date.now() < found.until) return found.url
  try {
    const ask = url => fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(2500) })
    const tag = /\/tag\/v([\w.-]+)$/.exec((await ask(`${RELEASES}/latest`)).headers.get('location'))?.[1]
    // scripts/release-dmg.sh names the file after the version, and the tag uses the same number.
    const url = `${RELEASES}/download/v${tag}/Full-Circle-${tag}.dmg`
    if (tag && (await ask(url)).status === 302) {
      found = { url, until: Date.now() + 5 * 60_000 }
      return url
    }
  } catch {}
  return `${RELEASES}/latest`
}

export default async function handler(req, res) {
  const { src, campaign } = tags(new URL(req.url, 'http://site').searchParams)
  const country = slug(req.headers['x-vercel-ip-country'], 2) || '-'
  const [url] = await Promise.all([latest(), isPerson(req) && count('dl', src, campaign, country)])
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-robots-tag', 'noindex')
  res.setHeader('location', url)
  res.status(302).end()
}
