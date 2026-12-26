// The switches. Flip one and the next read is let in or blocked.
const apps = {
  calendar: ['Calendar', 'applecalendar'],
  messages: ['Messages', 'imessage'],
  notes: ['Notes', 'apple-notes'],
  mail: ['Mail', 'applemail']
};
const on = new Set(['calendar', 'messages', 'notes']);
const switches = document.querySelector('#switches');
const reads = document.querySelector('#reads');
const icon = id => `<img src="icons/${apps[id][1]}.webp" alt="">`;
const log = [
  ['ChatGPT', 'messages', '9:41 am'],
  ['Claude', 'calendar', '9:32 am'],
  ['Claude', 'mail'],
  ['ChatGPT', 'notes', '9:12 am']
];

switches.innerHTML = Object.keys(apps).map(id =>
  `<button role="switch" data-app="${id}">${icon(id)}<span class="name">${apps[id][0]}</span><span class="sw"></span></button>`
).join('');

function draw() {
  for (const row of switches.children) row.setAttribute('aria-checked', on.has(row.dataset.app));
  reads.innerHTML = log.map(([ai, id, time]) => `<div class="read">${icon(id)}
    <span class="name">${ai} ${time ? 'read' : 'tried to read'} ${apps[id][0]}</span>
    ${time ? `<span class="time">${time}</span>` : '<span class="blocked">Blocked</span>'}
  </div>`).join('');
}

switches.addEventListener('click', event => {
  const id = event.target.closest('button')?.dataset.app;
  if (!id) return;
  const allowed = !on.delete(id);
  if (allowed) on.add(id);
  log.unshift([log[0][0] === 'Claude' ? 'ChatGPT' : 'Claude', id, allowed && 'Just now']);
  log.length = 4;
  draw();
});
draw();
