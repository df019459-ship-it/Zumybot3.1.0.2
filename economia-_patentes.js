import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const RANKS = [
  { minLevel: 1, title: 'Recruta' },
  { minLevel: 3, title: 'Explorador' },
  { minLevel: 6, title: 'Veterano' },
  { minLevel: 10, title: 'Guardião' },
  { minLevel: 15, title: 'Mestre' },
  { minLevel: 22, title: 'Lenda' },
  { minLevel: 30, title: 'Soberano ZUMY' },
];

export function patentForLevel(level) {
  let current = RANKS[0].title;
  for (const r of RANKS) {
    if (level >= r.minLevel) current = r.title;
  }
  return current;
}

export function createEconomy(folder, timeZone = 'America/Maceio') {
  const filePath = folder ? join(folder, 'zumy-economia.json') : null;
  let state = { groups: {} };

  if (filePath) {
    try {
      state = JSON.parse(readFileSync(filePath, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') state = { groups: {} };
    }
  }

  const dayKey = (at = new Date()) =>
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

  function save() {
    if (!filePath) return;
    const tmp = filePath + '.tmp';
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    renameSync(tmp, filePath);
  }

  function ensureUser(jid, actor, pushName) {
    if (!state.groups[jid]) state.groups[jid] = {};
    if (!state.groups[jid][actor]) {
      state.groups[jid][actor] = {
        name: pushName || actor.split('@')[0],
        xp: 0,
        level: 1,
        coins: 50,
        interactions: 0,
        lastDay: '',
        dailyStreak: 0,
      };
    }
    const u = state.groups[jid][actor];
    if (pushName) u.name = pushName;
    return u;
  }

  function recordInteraction(jid, actor, pushName, weight = 1) {
    if (!jid || !actor) return null;
    const u = ensureUser(jid, actor, pushName);
    const today = dayKey();
    let bonusCoins = 0;

    if (u.lastDay !== today) {
      u.lastDay = today;
      u.dailyStreak = (u.dailyStreak || 0) + 1;
      bonusCoins = 25 + Math.min(u.dailyStreak * 5, 75);
      u.xp += 35;
    }

    u.interactions += 1;
    u.xp += 10 * weight;
    u.coins += 5 * weight + bonusCoins;

    const nextLevel = Math.max(1, Math.floor(Math.sqrt(u.xp / 25)) + 1);
    const leveledUp = nextLevel > u.level;
    if (leveledUp) {
      u.level = nextLevel;
      u.coins += nextLevel * 20;
    }

    save();
    return { user: u, leveledUp, bonusCoins, patent: patentForLevel(u.level) };
  }

  function topUsers(jid, by = 'level', limit = 10) {
    const group = state.groups[jid] || {};
    return Object.entries(group)
      .map(([id, u]) => ({ id, ...u, patent: patentForLevel(u.level || 1) }))
      .sort((a, b) => (b[by] || 0) - (a[by] || 0) || (b.xp || 0) - (a.xp || 0))
      .slice(0, limit);
  }

  return { recordInteraction, topUsers, ensureUser, patentForLevel };
}
