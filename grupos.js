const MARK_THEMES = [
  (title, n) => `📣 *${title}* (${n} membros)\n`,
  (title, n) => `⚡ *Chamado Geral — ${title}* [${n}]\n`,
  (title, n) => `🌌 *Radar do Grupo — ${title}* (${n})\n`,
  (title, n) => `🔥 *Atenção Máxima — ${title}* (${n})\n`,
];
let themeCursor = 0;

function nextMarkHeader(title, count) {
  const fn = MARK_THEMES[themeCursor % MARK_THEMES.length];
  themeCursor += 1;
  return fn(title, count);
}

function randomMembers(members, count = 5) {
  const pool = [...members];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, Math.min(count, pool.length));
}
