// A visit from a post keeps the post's tags on the download link and between pages.
// They live in the address only, nothing is saved in the browser.
const here = new URLSearchParams(location.search)
const kept = new URLSearchParams(['src', 'utm_source', 'utm_campaign', 'ref'].filter(k => here.get(k)).map(k => [k, here.get(k)]))
if (String(kept)) {
  for (const a of document.querySelectorAll('a[href^="index.html"],a[href^="pricing.html"],a[href^="privacy.html"]')) a.search = kept
  if (!kept.has('src') && !kept.has('utm_source') && !kept.has('ref')) kept.set('src', 'site')
  for (const a of document.querySelectorAll('a[href^="/dl"]')) a.search = kept
}
