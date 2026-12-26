// The app calls this once, and only if its owner switched it on (server/src/ping.mjs).
// It says one thing: someone on this version connected an AI and a source.
import { count, slug } from './_count.js'

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store')
  if (req.method !== 'POST') return res.status(405).end()
  const q = new URL(req.url, 'http://site').searchParams
  if (!/^\d+\.\d+\.\d+$/.test(q.get('v') || '')) return res.status(400).end()
  res.status(await count('ping', slug(q.get('v'), 20), slug(q.get('src')) || '-') ? 204 : 503).end()
}
