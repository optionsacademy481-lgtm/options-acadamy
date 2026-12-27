'use strict';
const messagesEl = document.getElementById('messages');
const inputEl = document.getElementById('input');
const sendBtn = document.getElementById('send');

function nowTime() {
  return new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
}
function addBubble(text, dir, isErr) {
  const row = document.createElement('div');
  row.className = 'row ' + dir;
  const bubble = document.createElement('div');
  bubble.className = 'bubble' + (isErr ? ' err' : '');
  bubble.textContent = text;
  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = nowTime();
  bubble.appendChild(time);
  row.appendChild(bubble);
  messagesEl.appendChild(row);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return bubble;
}
function autoGrow() {
  inputEl.style.height = 'auto';
  inputEl.style.height = Math.min(inputEl.scrollHeight, 130) + 'px';
}
async function send() {
  const text = inputEl.value.trim();
  if (!text) return;
  inputEl.value = '';
  autoGrow();
  addBubble(text, 'out');
  sendBtn.disabled = true;
  try {
    const res = await fetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) throw new Error('send failed');
    addBubble('התקבל, תודה. Muse יתקן וידווח לאורי.', 'in');
  } catch {
    addBubble('לא נשלח, נסה שוב עוד רגע.', 'in', true);
    inputEl.value = text;
    autoGrow();
  } finally {
    sendBtn.disabled = false;
    inputEl.focus();
  }
}
sendBtn.addEventListener('click', send);
inputEl.addEventListener('input', autoGrow);
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
});
inputEl.focus();
