// A note from "Give us feedback" in the app (server/src/feedback.mjs): the words, an email only if
// they added one, and the app version. Saved as one private file. No IP address, no ID.
import { randomUUID } from 'node:crypto'
import { put } from '@vercel/blob'

export const config = { api: { bodyParser: { sizeLimit: '16kb' } } }

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store')
  if (req.method !== 'POST') return res.status(405).end()
  const b = typeof req.body === 'string' ? safeJson(req.body) : req.body || {}
  const text = String(b.text ?? '').trim().slice(0, 4000)
  const email = String(b.email ?? '').trim().slice(0, 200)
  const v = String(b.v ?? '')
  if (!text || !/^\d+\.\d+\.\d+$/.test(v)) return res.status(400).end()
  const where = process.env.VERCEL_ENV === 'production' ? 'prod' : 'preview'
  const at = new Date().toISOString()
  try {
    await put(`feedback/${where}/${at.slice(0, 10)}/${randomUUID()}.json`, JSON.stringify({ at, v, text, email }), { access: 'private', contentType: 'application/json', abortSignal: AbortSignal.timeout(5000) })
    res.status(204).end()
  } catch (e) {
    console.error('feedback save failed', e.name)
    res.status(503).end()
  }
}

function safeJson(s) {
  try { return JSON.parse(s) } catch { return {} }
}
