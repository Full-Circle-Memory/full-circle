// Keep the sample permissions and reads local to each example.
for (const demo of document.querySelectorAll('.control')) {
  const log = demo.querySelector('[aria-live]')
  for (const button of demo.querySelectorAll('[role=switch]')) {
    button.disabled = false
    button.addEventListener('click', () => {
      const enabled = button.getAttribute('aria-checked') !== 'true'
      button.setAttribute('aria-checked', enabled)
      if (demo.classList.contains('permissions')) {
        const app = button.closest('tr')
        const [claude, chatgpt] = [...app.querySelectorAll('button')].map(b => b.getAttribute('aria-checked') === 'true')
        const who = claude ? (chatgpt ? 'Both AIs' : 'Only Claude') : (chatgpt ? 'Only ChatGPT' : 'Neither AI')
        demo.querySelector('[role=status]').textContent = who + ' can read ' + app.querySelector('th').textContent
        return
      }
      const source = button.dataset.source
      const ai = demo.classList.contains('request') || log.firstElementChild.textContent.startsWith('ChatGPT') ? 'Claude' : 'ChatGPT'
      const row = document.createElement('li')
      row.innerHTML = `<img class="icon" src="icons/${ai.toLowerCase()}.webp" alt="">${ai} ${enabled ? 'read' : 'requested'} ${source}<small class="${enabled ? '' : 'blocked'}">${enabled ? 'Allowed' : 'Blocked'}</small>`
      log.lastElementChild.remove()
      log.prepend(row)
    })
  }
}

const unplug = document.querySelector('.unplug')
const disconnect = unplug.querySelector('button')
disconnect.disabled = false
disconnect.addEventListener('click', () => {
  const off = unplug.classList.toggle('disconnected')
  unplug.classList.remove('snap')
  if (!off) { void unplug.offsetWidth; unplug.classList.add('snap') }
  disconnect.textContent = off ? 'Reconnect Claude' : 'Disconnect Claude'
  disconnect.setAttribute('aria-pressed', off)
})

const marquee = document.querySelector('.marquee')
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
function configureRows() {
  marquee.classList.toggle('running', !reduced.matches)
  for (const belt of marquee.children) {
    if (reduced.matches) belt.querySelector('[aria-hidden]')?.remove()
    else {
      const copy = belt.firstElementChild.cloneNode(true)
      copy.setAttribute('aria-hidden','true')
      belt.append(copy)
    }
  }
}
configureRows()
reduced.addEventListener('change',configureRows)
const observer = new IntersectionObserver(entries => {
  for (const {target,isIntersecting} of entries) {
    if (target === marquee) target.classList.toggle('playing', isIntersecting)
    else target.contentWindow?.postMessage({ visible:isIntersecting }, location.origin)
  }
})
observer.observe(marquee)
document.querySelectorAll('.motion iframe').forEach(frame => observer.observe(frame))

function revealAnswer() {
  if (location.hash === '#imports') document.querySelector('#imports').open = true
}
revealAnswer()
document.querySelector('a[href="#imports"]').addEventListener('click', () => {
  document.querySelector('#imports').open = true
})
addEventListener('hashchange',revealAnswer)
