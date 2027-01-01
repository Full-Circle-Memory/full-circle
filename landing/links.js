// A visit from a post keeps the post's tags on the download link and between pages.
// They live in the address only, nothing is saved in the browser.
const here = new URLSearchParams(location.search)
const kept = new URLSearchParams(['src', 'utm_source', 'utm_campaign', 'ref'].filter(k => here.get(k)).map(k => [k, here.get(k)]))
if (String(kept)) {
  for (const a of document.querySelectorAll('a[href^="index.html"],a[href^="pricing.html"],a[href^="privacy.html"]')) a.search = kept
  if (!kept.has('src') && !kept.has('utm_source') && !kept.has('ref')) kept.set('src', 'site')
  for (const a of document.querySelectorAll('a[href^="/dl"]')) a.search = kept
}

// One visit count per page load: the page, the tag or site that sent you, no cookie and no ID.
// Moving between our own pages counts as 'site'. See the privacy page.
{
  const name = location.pathname.split('/').pop().replace('.html', '')
  const q = new URLSearchParams(['src', 'utm_source', 'utm_campaign', 'ref'].filter(k => here.get(k)).map(k => [k, here.get(k)]))
  q.set('p', ['pricing', 'privacy'].includes(name) ? name : 'index')
  try { if (document.referrer) { const from = new URL(document.referrer).hostname; q.set('r', from === location.hostname ? 'site' : from) } } catch {}
  navigator.sendBeacon?.('/v?' + q)
}
