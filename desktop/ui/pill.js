const [text, stop] = [document.getElementById('text'), document.getElementById('stop')]
window.app.onActivity((what, label) => {
  text.textContent = what
  stop.textContent = label
})
stop.addEventListener('click', () => window.app.stop())
