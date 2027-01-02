import { randomInt } from 'node:crypto';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as originalMenu from './menu.js';
import { createGames } from './jogos.js';
import { criarPlay } from './play.js';
import { createIntegrations } from './integracoes.js';
import { chamouZumy, criarVoz, estilosVoz } from './voz.js';
import { createGroupSettings, extraAdmin, createCommunity, communityAdmin } from './config-grupo.js';
import { createEconomy, patentForLevel } from './economia-patentes.js';
import { createMediaCommands } from './midia-extra.js';
import { createRentalManager, isRentalOwner, RENTAL_OWNER_JID } from './aluguel.js';
import { createAdmAtivoManager } from './adm-ativo.js';

let menuModule = originalMenu;
try {
  const ext = await import('./menu-extendido.js');
  if (ext && typeof ext.menu === 'function' && Array.isArray(ext.sections)) {
    menuModule = ext;
  }
} catch {}

const {
  botName = 'ZUMY',
  categoryCommands = [],
  menu,
  normalizeCommand = v => String(v || '').trim().toLowerCase(),
  ownerName = 'Dono',
  ownerNumber = '',
  prefix = '!',
  sections = [],
} = menuModule;

const pick = values => values[randomInt(values.length)];
const shuffle = values => {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};
const normalizeJid = id => String(id || '').replace(/:\d+(?=@)/, '').replace(/@c\.us$/, '@s.whatsapp.net');
const userJid = number => number + '@s.whatsapp.net';
const groupJid = id => typeof id === 'string' && id.endsWith('@g.us');
const identity = member => [member?.id, member?.phoneNumber, member?.lid].filter(Boolean).map(normalizeJid);

const FORBIDDEN_JIDS_DEFAULT = new Set([
  '120363410973604610@g.us',
  '120363411471219472@g.us',
  '120363430911394517@g.us',
  '120363413403731977@g.us',
]);

const MARK_THEMES = [
  (title, n) => `📣 *${title}* (${n} membros)\n`,
  (title, n) => `⚡ *Chamado Geral — ${title}* [${n}]\n`,
  (title, n) => `🌌 *Radar do Grupo — ${title}* (${n})\n`,
  (title, n) => `🔥 *Atenção Máxima — ${title}* (${n})\n`,
];
let themeCursor = 0;
let markRound = 0;

const MEMBER_TEMPLATES = [
  (tag, i) => `${i + 1}. ${tag} — bora aparecer no chat!`,
  (tag, i) => `${i + 1}. ${tag} — radar ativado, dá um oi!`,
  (tag, i) => `${i + 1}. ${tag} — chamado direto pra você!`,
  (tag, i) => `${i + 1}. ${tag} — sem sumir da tropa!`,
  (tag, i) => `${i + 1}. ${tag} — cadê você no grupo?`,
  (tag, i) => `${i + 1}. ${tag} — sinal da Zumy chegou!`,
  (tag, i) => `${i + 1}. ${tag} — passa aqui e deixa seu salve!`,
  (tag, i) => `${i + 1}. ${tag} — convocação oficial do grupo!`,
];

function nextMarkHeader(title, count) {
  const fn = MARK_THEMES[themeCursor % MARK_THEMES.length];
  themeCursor += 1;
  return fn(title, count);
}

function buildMemberLines(members, round = markRound) {
  const shift = randomInt(MEMBER_TEMPLATES.length) + round;
  return members.map((id, i) => {
    const tag = '@' + normalizeJid(id).split('@')[0];
    const idx = (i + shift + randomInt(MEMBER_TEMPLATES.length)) % MEMBER_TEMPLATES.length;
    return MEMBER_TEMPLATES[idx](tag, i);
  });
}

function formatMentionMessage(title, customNote, members) {
  markRound += 1;
  const header = nextMarkHeader(title, members.length);
  const note = customNote ? `${customNote}\n` : '';
  const lines = buildMemberLines(members, markRound).join('\n');
  return `${header}${note}\n${lines}`;
}

const RANK_THEMES = {
  rankgay: {
    label: 'Top Gay',
    emojis: ['🏳️‍🌈', '🌈', '✨', '💅'],
    lines: [
      (tag, pct, i) => `${i + 1}. ${tag} — ${pct}% brilho liberado!`,
      (tag, pct, i) => `${i + 1}. ${tag} — ${pct}% no radar arco-íris!`,
      (tag, pct, i) => `${i + 1}. ${tag} — ${pct}% de presença garantida!`,
    ],
  },
  ranklesbica: {
    label: 'Top Lésbica',
    emojis: ['🩷', '🏳️‍⚧️', '🌸', '✨'],
    lines: [
      (tag, pct, i) => `${i + 1}. ${tag} — ${pct}% no topo da lista!`,
      (tag, pct, i) => `${i + 1}. ${tag} — ${pct}% de vibe marcante!`,
      (tag, pct, i) => `${i + 1}. ${tag} — ${pct}% sorteada agora!`,
    ],
  },
};

function randomRank(key) {
  return ({ members, mention, reply }) => {
    const pool = Array.isArray(members) ? members.filter(Boolean) : [];
    if (!pool.length) return reply('Não há membros suficientes para o sorteio.');

    const theme = RANK_THEMES[key] || {
      label: key,
      emojis: ['🎲'],
      lines: [(tag, pct, i) => `${i + 1}. ${tag} — ${pct}%`],
    };

    const picks = shuffle(pool).slice(0, Math.min(5, pool.length));
    const emoji = pick(theme.emojis);
    const offset = randomInt(theme.lines.length);

    const lines = picks.map((id, i) => {
      const tag = '@' + normalizeJid(id).split('@')[0];
      const pct = randomInt(101);
      const formatter = theme.lines[(i + offset) % theme.lines.length];
      return formatter(tag, pct, i);
    });

    return mention(`${emoji} *${theme.label} (aleatório)*\n${lines.join('\n')}`, picks);
  };
}

function isForbiddenLike(error) {
  const status = Number(error?.output?.statusCode ?? error?.data?.code ?? error?.status ?? error?.statusCode);
  if (status === 403) return true;
  const text = [error?.message, error?.motivo, error?.reason, error?.output?.payload?.error].filter(Boolean).join(' ');
  return /forbidden|not-authorized|not_authorized|403/i.test(text);
}

export function identidadePrivada(ids) {
  const identificadores = (ids || []).filter(Boolean).map(normalizeJid);
  const telefone = identificadores.find(id => /^\d{10,15}@s\.whatsapp\.net$/.test(id));
  const lid = identificadores.find(id => /^\d+@lid$/.test(id));
  const linhas = ['🔑 A tua identidade no ZUMY'];
  if (telefone) linhas.push('OWNER_NUMBER=' + telefone.split('@')[0]);
  if (lid) linhas.push('OWNER_LID=' + lid);
  if (!telefone && !lid) linhas.push('Nenhum identificador confirmado neste evento.');
  linhas.push('Se és o responsável pelo bot, usa os valores disponíveis nas variáveis da Discloud. Mantém esta mensagem no privado.');
  return linhas.join('\n');
}

const chatText = message => message?.conversation || message?.extendedTextMessage?.text ||
  message?.imageMessage?.caption || message?.videoMessage?.caption || message?.documentMessage?.caption || '';

function contentOf(message) {
  while (message?.ephemeralMessage?.message || message?.documentWithCaptionMessage?.message) {
    message = message.ephemeralMessage?.message || message.documentWithCaptionMessage.message;
  }
  return message || {};
}

function readSettings(folder) {
  if (!folder) return { get: () => ({}), save: () => Promise.resolve(), ids: () => [] };
  const path = join(folder, 'zumy-grupos.json');
  let data = {};
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let writeQueue = Promise.resolve();
  return {
    get: jid => data[jid] || {},
    ids: () => Object.keys(data),
    save(jid, settings) {
      const next = { ...data, [jid]: settings };
      data = next;
      const tmpPath = path + '.tmp.' + process.pid + '.' + Date.now();
      writeQueue = writeQueue
        .catch(() => {})
        .then(() => {
          try {
            writeFileSync(tmpPath, JSON.stringify(next), { mode: 0o600 });
            renameSync(tmpPath, path);
          } finally {
            try { unlinkSync(tmpPath); } catch {}
          }
        });
      return writeQueue;
    },
  };
}

function createAIRequester({ env, logger, fetchFn }) {
  const instructionDefault =
    'Você é a ZUMY, assistente amigável de grupos de namoro e amizade no WhatsApp. Responda em português brasileiro, curto e natural.';

  async function callGemini(promptText, instruction) {
    const apiKey = (env.GEMINI_API_KEY || '').trim();
    if (!apiKey || !fetchFn) return null;
    const model = (env.GEMINI_MODEL || 'gemini-2.5-flash').trim();
    try {
      const res = await fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: instruction }] },
            contents: [{ role: 'user', parts: [{ text: String(promptText || '').slice(0, 3000) }] }],
            generationConfig: { maxOutputTokens: 600, temperature: 0.7 },
          }),
          signal: AbortSignal.timeout(20000),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        logger?.warn?.({ status: res.status, message: data?.error?.message || 'erro' }, '[ZUMY GEMINI]');
        return null;
      }
      const answer = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
      return answer ? answer.slice(0, 4000) : null;
    } catch (err) {
      logger?.warn?.({ err: err?.message || err }, '[ZUMY GEMINI FETCH]');
      return null;
    }
  }

  async function callGroq(promptText, instruction) {
    const groqKey = (env.GROQ_API_KEY || '').trim();
    if (!groqKey || !fetchFn) return null;
    const model = (env.GROQ_MODEL || 'llama-3.3-70b-versatile').trim();
    try {
      const res = await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groqKey}` },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: instruction },
            { role: 'user', content: String(promptText || '').slice(0, 3000) },
          ],
          max_tokens: 600,
          temperature: 0.7,
        }),
        signal: AbortSignal.timeout(20000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        logger?.warn?.({ status: res.status, message: data?.error?.message || 'erro' }, '[ZUMY GROQ]');
        return null;
      }
      const answer = data?.choices?.[0]?.message?.content?.trim();
      return answer ? answer.slice(0, 4000) : null;
    } catch (err) {
      logger?.warn?.({ err: err?.message || err }, '[ZUMY GROQ FETCH]');
      return null;
    }
  }

  return async function askAI(promptText, instruction = instructionDefault) {
    const text = String(promptText || '').trim();
    if (!text) return null;
    const preferGroq = (env.AI_PROVIDER || '').trim().toLowerCase() === 'groq';
    return preferGroq
      ? (await callGroq(text, instruction)) || (await callGemini(text, instruction))
      : (await callGemini(text, instruction)) || (await callGroq(text, instruction));
  };
}

const flags = {
  antilink: 'Links HTTP/HTTPS, www e convites de participantes comuns são apagados; o bot tenta remover o infrator.',
  antispam: 'Apaga repetições idênticas a partir da quarta mensagem em 10 segundos.',
  antivizu: 'Apaga mídias de visualização única de participantes comuns sem abrir o conteúdo.',
  antigaviao: 'Avisa quando um participante menciona mais de três pessoas na mesma mensagem.',
  detectargado: 'Responde a frases românticas com uma brincadeira.',
  zoeira: 'Permite os comandos de zoeira no grupo.',
  antiporno: 'Bloqueia e remove conteúdos pornográficos automaticamente no grupo.',
  zepv: 'Ativa ou desativa o modo/proteção ZEPV neste grupo.',
};

const ownerCommands = new Set([
  'ativar', 'reiniciar', 'bloquear', 'desbloquear', 'broadcast', 'grupos',
  'modoaluguel', 'liberar', 'liverar', 'adm',
]);
const adminCommands = new Set([
  'b', 'ban', 'kick', 'd', 'promover', 'rebaixar', 'grupo', 'abrirgp', 'fechargp',
  'limpar', 'programar', 'mensagem', 'antifanta', 'reacoes', 'marcar', 'automarcar', 'linkgp', 'add', 'configurar', 'vozzumy', ...Object.keys(flags), ...extraAdmin, ...communityAdmin,
]);

const basic = {
  menu: ({ arg, menuInfo, reply }) => reply(typeof menu === 'function' ? menu(arg, menuInfo) : 'Menu indisponível.'),
  menu560: ({ menuInfo, reply }) => reply(
    typeof menu === 'function'
      ? (Array.isArray(categoryCommands) && categoryCommands.includes('megarankings') ? menu('completo', menuInfo) : menu('', menuInfo))
      : 'Menu indisponível.'
  ),
  ajuda: ({ reply }) => reply('Usa !menu para ver os atalhos. Exemplos: !jogos, !musicas e !administracao.\n!menu completo lista tudo.\nResponde a uma mensagem ou marca alguém quando o comando pedir.'),
  dono: ({ reply, ownerLabel }) => reply('👑 Responsável pelo ZUMY: ' + ownerLabel + '\nPara ver os administradores deste grupo, usa !admins.'),
  ping: ({ reply }) => reply('🏓 Pong! ZUMY online.'),
  hora: ({ reply }) => reply('🕐 ' + new Intl.DateTimeFormat('pt-BR', {
    timeZone: process.env.BOT_TIMEZONE || 'America/Maceio', hour: '2-digit', minute: '2-digit',
  }).format(new Date())),
  status: ({ reply }) => reply('✅ ZUMY conectada e a responder neste grupo.'),
  infobot: ({ reply }) => reply('🤖 ' + botName + ' · Bot para grupos · Prefixo ' + prefix),
};

const rankings = Array.isArray(sections?.[3]?.commands) ? sections[3].commands : [];
const relationships = {
  ship: 'Combinação do casal',
  casal: 'Casal sorteado',
  compatibilidade: 'Compatibilidade',
  apaixonado: 'Índice de paixão',
  crush: 'Índice de crush',
  casamento: 'Casamento de brincadeira',
  divorcio: 'Divórcio de brincadeira',
  beijo: 'Beijo virtual',
  namorar: 'Pedido de namoro de brincadeira',
  quemmeama: 'Admirador secreto sorteado',
  quemmetraiu: 'Suspeito fictício sorteado',
};
const jokes = {
  queme: ['Quem é a pessoa mais pontual do grupo?', 'Quem é mais provável de esquecer o próprio aniversário?'],
  eununca: ['Eu nunca ri numa hora errada.', 'Eu nunca mandei mensagem no grupo errado.'],
  confissao: ['Confissão fictícia: sumi do grupo para terminar a série.', 'Confissão fictícia: ensaiei a resposta e esqueci de mandar.'],
  segredo: ['Segredo fictício: a pipoca acabou antes do filme.', 'Segredo fictício: o café é o verdadeiro administrador.'],
  azar: ['O teu azar do dia: o carregador ficou noutro quarto.', 'O teu azar do dia: o áudio de cinco minutos chegou na hora de dormir.'],
  sorte: ['A tua sorte de hoje: alguém vai oferecer-te a última fatia.', 'A tua sorte de hoje: a fila vai andar quando chegares.'],
  previsao: ['Previsão: vai aparecer uma figurinha para este momento.', 'Previsão: alguém ainda vai perguntar qual era o assunto.'],
  horoscopo: ['Horóscopo de brincadeira: mercúrio pede menos áudios e mais café.', 'Horóscopo de brincadeira: hoje é dia de responder ao grupo.'],
  quemseria: ['Quem seria o primeiro a rir numa reunião séria?', 'Quem seria o guia ideal numa cidade desconhecida?'],
};
const comparisons = { testedeamor: 'Amor', testedebeleza: 'Beleza', testedeloucura: 'Loucura' };

function describeParticipantResult(result, reply) {
  const status = Number(result?.[0]?.status);
  if (status === 200) return reply('Ação concluída.');
  if (status === 403) return reply('O WhatsApp recusou a ação. Para !add, a privacidade da pessoa pode exigir convite.');
  if (status === 409) return reply('O participante já está no grupo.');
  return reply('O WhatsApp não confirmou a ação' + (status ? ' (' + status + ')' : '') + '.');
}

const comandoFalado = command => 'exclamação ' + (command || 'menu');

function groupActions() {
  const participantAction = action => async ({ sock, jid, target, targetMember, settings, update, reply }) => {
    if (!target) return reply('Marca alguém ou responde à mensagem da pessoa.');
    const result = await sock.groupParticipantsUpdate(jid, [target], action);
    if (action !== 'remove' || Number(result?.[0]?.status) !== 200) return describeParticipantResult(result, reply);
    await update({ banHistory: [...(settings.banHistory || []).slice(-49), { id: target, at: Date.now() }] });
    const legenda = (settings.bemvindo2 ? settings.goodbyeText2 || settings.goodbyeText
      : settings.goodbyeText || settings.goodbyeText2) || '{usuario} foi removido do grupo.';
    const nome = targetMember?.name || targetMember?.notify || 'O participante';
    return reply('Participante removido.', { fala: legenda.replaceAll('{usuario}', nome) });
  };
  const setGroup = mode => async ({ sock, jid, arg, reply }) => {
    const input = arg.toLowerCase();
    const selection = mode || ({ abrir: 'a', fechar: 'f' })[input] || input;
    if (!['a', 'f'].includes(selection)) return reply('Usa !grupo a ou !grupo f.');
    try {
      await sock.groupSettingUpdate(jid, selection === 'a' ? 'not_announcement' : 'announcement');
    } catch (error) {
      const status = error?.output?.statusCode ?? error?.data?.code;
      if (Number(status) === 403) {
        return reply('O WhatsApp negou a mudança. Confirma se o número ligado ao ZUMY está como admin neste grupo.');
      }
      throw error;
    }
    return reply(selection === 'a' ? 'Grupo aberto.' : 'Grupo fechado.');
  };
  return {
    b: participantAction('remove'),
    ban: participantAction('remove'),
    kick: participantAction('remove'),
    promover: participantAction('promote'),
    rebaixar: participantAction('demote'),
    d: async ({ sock, jid, quotedKey, reply }) => {
      if (!quotedKey) return reply('Responde à mensagem que queres apagar com !d.');
      await sock.sendMessage(jid, { delete: quotedKey });
    },
    grupo: setGroup(),
    abrirgp: setGroup('a'),
    fechargp: setGroup('f'),
    marcar: ({ arg, members, meta, send }) => {
      if (!members.length) return send({ text: 'Não há membros para marcar.' });
      return send({
        text: formatMentionMessage(meta?.subject || 'Marcação', arg?.trim() || 'Atenção, pessoal!', members),
        mentions: members,
      });
    },
    linkgp: async ({ sock, jid, meta, reply, send }) => {
      let codigo;
      try {
        codigo = await sock.groupInviteCode(jid);
      } catch {
        return reply('Não consegui consultar o convite. Confirma se o ZUMY é administrador do grupo.');
      }
      if (!codigo) return reply('O convite deste grupo está indisponível.');

      const nome = meta?.subject || 'Grupo do WhatsApp';
      const descricao = meta?.desc?.trim() || 'Grupo sem descrição cadastrada.';
      const convite = 'https://chat.whatsapp.com/' + codigo;
      const cabecalho = '👥 *' + nome + '*\n🔗 ' + convite;
      const texto = cabecalho + '\n\n📝 ' + descricao;
      let foto;
      try {
        foto = await sock.profilePictureUrl(jid, 'image', 5000);
      } catch {}
      if (!foto) return reply(texto);
      if (texto.length <= 900) {
        try {
          return await send({ image: { url: foto }, caption: texto });
        } catch {
          return reply(texto);
        }
      }
      try {
        await send({ image: { url: foto }, caption: cabecalho });
      } catch {
        return reply(texto);
      }
      return reply('📝 ' + descricao);
    },
    add: async ({ sock, jid, arg, target, reply }) => {
      const number = arg.replace(/^\+/, '');
      const id = /^\d{10,15}$/.test(number) ? userJid(number) : target;
      if (!id) return reply('Usa !add 55DDDNUMERO, marca ou responde à pessoa.');
      return describeParticipantResult(await sock.groupParticipantsUpdate(jid, [id], 'add'), reply);
    },
  };
}

function ownerActions(restart) {
  const block = action => async ({ arg, targetPhone, sock, reply, ownerJid }) => {
    const number = arg.replace(/^\+/, '');
    const target = /^\d{10,15}$/.test(number) ? userJid(number) : targetPhone;
    if (!target || target === ownerJid || target === normalizeJid(sock.user?.id)) {
      return reply('Informa o telefone completo de outra pessoa com código do país.');
    }
    await sock.updateBlockStatus(target, action);
    return reply(action === 'block' ? 'Contacto bloqueado.' : 'Contacto desbloqueado.');
  };
  return {
    reiniciar: async ({ arg, reply }) => {
      if (!/^(?:bot\s+)?confirmar$/i.test(arg.trim())) return reply('Para reiniciar o ZUMY, envia !reiniciar bot confirmar.');
      if (typeof restart !== 'function') return reply('O servidor ainda não forneceu a função de reinício ao bot.');
      await reply('A reiniciar o ZUMY…', { aguardarVoz: true });
      return restart();
    },
    bloquear: block('block'),
    desbloquear: block('unblock'),
    grupos: async ({ sock, reply }) => {
      const groups = Object.values(await sock.groupFetchAllParticipating());
      if (!groups.length) return reply('O ZUMY não participa em grupos.');
      const list = groups.slice(0, 50).map((group, i) => (i + 1) + '. ' + group.subject);
      return reply('Grupos: ' + groups.length + '\n' + list.join('\n') +
        (groups.length > list.length ? '\nA mostrar os primeiros 50.' : ''));
    },
    broadcast: async ({ arg, sock, reply }) => {
      if (!arg.startsWith('confirmar ') || arg.length > 1010) {
        return reply('Usa !broadcast confirmar A TUA MENSAGEM para enviar um aviso de até 1.000 caracteres a todos os grupos.');
      }
      const groups = Object.keys(await sock.groupFetchAllParticipating()).filter(groupJid);
      let sent = 0;
      for (const jid of groups) {
        try {
          await sock.sendMessage(jid, { text: '📢 Aviso do dono\n' + arg.slice('confirmar '.length) });
          sent++;
        } catch {}
      }
      return reply('Aviso enviado a ' + sent + ' de ' + groups.length + ' grupos.');
    },
  };
}

function parseZoom(phrase = '') {
  const text = phrase.trim().replace(/[?!]+$/, '');
  const normalized = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  const commands = {
    'abre o grupo': 'abrirgp', 'fecha o grupo': 'fechargp',
    'remova esse': 'ban', 'marca todo mundo': 'marcar',
    'forme um casal': 'casal', 'que horas sao': 'hora',
    'quantos membros tem aqui': 'membros',
  };
  if (Object.hasOwn(commands, normalized)) return commands[normalized];
  if (/^baixe musica\s+/i.test(normalized)) return 'play ' + text.split(/\s+/).slice(2).join(' ');
  if (/^enquete:/i.test(normalized)) {
    const options = text.slice(text.indexOf(':') + 1).trim().split(/\s+ou\s+/i);
    return 'enquete Escolhe uma opção | ' + options.join(' | ');
  }
  if (categoryCommands.includes(normalizeCommand(text))) return normalizeCommand(text);
  return 'menu';
}

export function createGroupHandler({ folder, logger = console, downloadMedia, restart, activate, bulkDelete, env = process.env, generateVoice, getOwner, askAI } = {}) {
  const defaultOwner = {
    number: String(env.OWNER_NUMBER || ownerNumber).replace(/\D/g, ''),
    name: env.OWNER_NAME || ownerName,
    lid: env.OWNER_LID || '',
  };
  if (!/^\d{10,15}$/.test(defaultOwner.number)) throw new Error('OWNER_NUMBER deve conter DDI, DDD e número.');
  const config = readSettings(folder);
  const economy = createEconomy(folder, env.BOT_TIMEZONE || 'America/Maceio');
  const rental = createRentalManager({ folder, timeZone: env.BOT_TIMEZONE || 'America/Maceio', logger });
  const admAtivo = createAdmAtivoManager({ folder, timeZone: env.BOT_TIMEZONE || 'America/Maceio', logger });
  const mediaExtra = createMediaCommands({ downloadMedia, logger });

  const scheduleFmt = new Intl.DateTimeFormat('pt-BR', {
    timeZone: env.BOT_TIMEZONE || 'America/Maceio', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  function horaAgenda(at = new Date()) {
    const p = Object.fromEntries(scheduleFmt.formatToParts(at).map(x => [x.type, x.value]));
    return { date: p.year + '-' + p.month + '-' + p.day, time: p.hour + ':' + p.minute };
  }
  const agendaDiaria = {
    async tick(sock, at = new Date()) {
      const { date, time } = horaAgenda(at);
      for (const jid of config.ids()) {
        if (!groupJid(jid)) continue;
        const agenda = config.get(jid).agenda || {};
        for (const action of ['fechamento', 'abertura']) {
          const entry = agenda[action];
          if (entry?.time !== time || entry.last === date) continue;
          try {
            await sock.groupSettingUpdate(jid, action === 'fechamento' ? 'announcement' : 'not_announcement');
            const current = config.get(jid);
            const saved = current.agenda?.[action];
            if (!saved || saved.time !== time) continue;
            await config.save(jid, { ...current, agenda: { ...current.agenda, [action]: { ...saved, last: date } } });
            const text = saved.message || (action === 'fechamento'
              ? '🔒 O grupo foi fechado no horário programado.' : '🔓 O grupo foi aberto no horário programado.');
            await sock.sendMessage(jid, { text });
          } catch (error) {
            const status = Number(error?.output?.statusCode ?? error?.data?.code);
            if (status === 403) {
              const current = config.get(jid);
              const saved = current.agenda?.[action];
              if (saved && saved.time === time) {
                await config.save(jid, { ...current, agenda: { ...current.agenda, [action]: { ...saved, last: date } } });
              }
            }
            logger.warn({ status, code: error.code, jid }, 'Falha na agenda diária do grupo');
          }
        }
      }
    },
    async programar({ arg, settings, update, reply }) {
      const input = /^\s*(abertura|fechamento)\s+(\d{2}:\d{2}|off|0)(?:\s*\|\s*([\s\S]*))?\s*$/i.exec(arg);
      const agenda = settings.agenda || {};
      if (!arg.trim()) {
        return reply('📅 Fechamento: ' + (agenda.fechamento?.time || 'desligado') + '\nAbertura: ' +
          (agenda.abertura?.time || 'desligada') + '\nUsa !programar fechamento 23:00 ou !programar abertura 07:00.');
      }
      if (!input || !/^(?:[01]\d|2[0-3]):[0-5]\d$|^(?:off|0)$/i.test(input[2]) || (input[3] || '').length > 500) {
        return reply('Exemplo: !programar fechamento 23:00 | Boa noite! Para cancelar: !programar fechamento off.');
      }
      const action = input[1].toLowerCase();
      const time = input[2].toLowerCase();
      const previous = agenda[action] || {};
      const other = action === 'abertura' ? 'fechamento' : 'abertura';
      if (time === agenda[other]?.time) return reply('Escolhe horários diferentes para abrir e fechar.');
      const off = ['off', '0'].includes(time);
      await update({ agenda: { ...agenda, [action]: { ...previous, time: off ? '' : time,
        message: input[3]?.trim() || previous.message, last: previous.time === time ? previous.last : undefined } } });
      return reply(off ? 'Agendamento de ' + action + ' cancelado.' :
        'Agendamento diário guardado: ' + action + ' às ' + time + '. O bot precisa de estar ligado e ser admin.');
    },
    async mensagem({ arg, settings, update, reply }) {
      const input = /^(abertura|fechamento)\s+([\s\S]+)$/i.exec(arg.trim());
      if (!input || input[2].length > 500) return reply('Usa !mensagem abertura Bom dia, pessoal! ou !mensagem fechamento Boa noite!');
      const action = input[1].toLowerCase();
      const agenda = settings.agenda || {};
      await update({ agenda: { ...agenda, [action]: { ...agenda[action], message: input[2].trim() } } });
      return reply('Mensagem de ' + action + ' guardada.');
    },
  };
  const recent = new Map();
  let broadcasting = false;
  const lastCommand = new Map();
  const lastAutoMark = new Map();
  const games = createGames();
  const fetchFn = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined;
  const aiRequester = typeof askAI === 'function' ? askAI : createAIRequester({ env, logger, fetchFn });
  const integrations = createIntegrations({ downloadMedia, logger, env, askAI: aiRequester });
  const playYoutube = criarPlay(env, fetchFn, prefix + 'play');
  const responderVoz = criarVoz({
    env, logger, gerar: generateVoice,
    perguntar: async arg => {
      const viaIntegracoes = typeof integrations?.ia === 'function'
        ? await integrations.ia({ arg, reply: resposta => resposta }, 'ia')
        : null;
      return viaIntegracoes || (await aiRequester(arg));
    },
  });

  const declared = new Set(sections.flatMap(section => (section.commands || [])
    .filter(command => !command.startsWith('zoom ')).map(command => command.split(' ')[0])));
  for (const extra of ['modoaluguel', 'aluguel', 'liberar', 'liverar', 'adm', 'level', 'moedas', 'patente', 'ranklevel', 'rankgay', 'ranklesbica']) {
    declared.add(extra);
  }
  const groupSettings = createGroupSettings({ config, integrations, known: declared, logger });
  const community = createCommunity({ config, integrations, env, logger, downloadMedia, responderVoz });
  let nextSweep = 0;

  const security = Object.fromEntries(Object.entries(flags).map(([name, description]) => [
    name,
    async ({ arg, jid, reply, settings }) => {
      const action = ({ '1': 'on', '0': 'off' })[arg.toLowerCase()] || arg.toLowerCase();
      if (action === 'status') return reply('!' + name + ': ' + (settings[name] ? 'on' : 'off') + '\n' + description);
      if (!['on', 'off'].includes(action)) return reply('Usa ' + prefix + name + ' on, off ou status.\n' + description);
      await config.save(jid, { ...settings, [name]: action === 'on' });
      return reply('!' + name + ' ' + action + '\n' + description);
    },
  ]));

  const economyCommands = {
    level: ({ jid, actor, reply }) => {
      const u = economy.ensureUser?.(jid, actor);
      if (!u) return reply('Ainda não há dados de nível para este utilizador.');
      return reply(`📊 *${u.name}*\nNível: ${u.level}\nPatente: ${patentForLevel(u.level)}\nXP: ${u.xp}\nMoedas: 🪙 ${u.coins}`);
    },
    moedas: ({ jid, actor, reply }) => {
      const u = economy.ensureUser?.(jid, actor);
      if (!u) return reply('Ainda não há dados de moedas para este utilizador.');
      return reply(`🪙 *${u.name}* tem *${u.coins}* moedas (sequência diária: ${u.dailyStreak || 0}d).`);
    },
    patente: ({ jid, actor, reply }) => {
      const u = economy.ensureUser?.(jid, actor);
      if (!u) return reply('Ainda não há dados de patente para este utilizador.');
      return reply(`🎖️ *${u.name}* — Patente: *${patentForLevel(u.level)}* (Nível ${u.level}).`);
    },
    ranklevel: ({ jid, reply }) => {
      const top = economy.topUsers?.(jid, 'level', 10) || [];
      if (!top.length) return reply('Ainda não há interações registadas neste grupo.');
      return reply('🏆 *Ranking de Nível & Patentes*\n' + top.map((u, i) => `${i + 1}. ${u.name} — Nv.${u.level} (${u.patent}) · 🪙 ${u.coins}`).join('\n'));
    },
  };

  const rank = Object.fromEntries(rankings.map(name => {
    if (name === 'rankgay' || name === 'ranklesbica') return [name, randomRank(name)];
    if (name === 'ranklevel') return [name, economyCommands.ranklevel];
    if (name === 'level') return [name, economyCommands.level];
    if (name === 'moedas') return [name, economyCommands.moedas];
    if (name === 'patente') return [name, economyCommands.patente];
    return [name, context => community.rank(context, name)];
  }));

  const relation = Object.fromEntries(Object.entries(relationships).map(([name, label]) => [
    name,
    ({ target, actor, members, mention, reply }) => {
      const candidates = members.filter(id => id !== actor);
      const selected = target || (candidates.length ? pick(candidates) : '');
      if (!selected) return reply('Marca alguém para a brincadeira.');
      const score = ['ship', 'compatibilidade', 'apaixonado', 'crush'].includes(name) ? randomInt(101) + '% · ' : '';
      return mention('❤️ ' + label + ' · ' + score + 'brincadeira\n', [actor, selected].filter(Boolean));
    },
  ]));
  const jokeActions = {
    ...Object.fromEntries(Object.entries(jokes).map(([name, lines]) => [name, ({ reply }) => reply('😂 ' + pick(lines))])),
    ...Object.fromEntries(Object.entries(comparisons).map(([name, label]) => [name,
      ({ reply }) => reply('😂 ' + label + ': ' + randomInt(101) + '% · resultado aleatório.')])),
    duelo: ({ actor, target, members, mention, reply }) => {
      const candidates = members.filter(id => id !== actor);
      const rival = target || (candidates.length ? pick(candidates) : '');
      return actor && rival ? mention('⚔️ Vencedor do duelo: ', [pick([actor, rival])]) : reply('Marca um rival para o duelo.');
    },
    batalha: ({ members, mention, reply }) => members.length > 1
      ? mention('🏆 Finalistas da batalha (por ordem de chegada):\n', shuffle(members).slice(0, 3), true)
      : reply('Preciso de pelo menos dois participantes.'),
  };
  const groupActionHandlers = groupActions();
  const handlers = {
    ...basic,
    regras: ({ meta, reply }) => reply(meta?.desc || 'Este grupo não tem regras na descrição.'),
    ...groupActionHandlers, ...security, ...rank, ...economyCommands, ...relation, ...games, ...jokeActions, ...integrations,
    figaudio: mediaExtra.figaudio,
    vervizu: async context => {
      if (typeof mediaExtra.vervizu === 'function') {
        try {
          const out = await mediaExtra.vervizu(context);
          if (out) return out;
        } catch (error) {
          logger.warn({ err: error?.message }, 'Falha no vervizu extra; tentando fallback');
        }
      }
      const media = context.source?.imageMessage || context.source?.videoMessage;
      if (!media || typeof downloadMedia !== 'function') {
        return context.reply('Responde a uma foto ou vídeo de visualização única com !vervizu.');
      }
      try {
        const buffer = await downloadMedia({ key: context.commandKey, message: context.source });
        if (context.source?.imageMessage) {
          return context.send({ image: buffer, caption: media.caption || '🔓 Visualização única revelada.' });
        }
        return context.send({ video: buffer, caption: media.caption || '🔓 Visualização única revelada.' });
      } catch {
        return context.reply('Não consegui revelar essa mídia (chave ausente ou expirada).');
      }
    },
    fig: context => groupSettings.autoSticker?.(context) ?? mediaExtra.figaudio(context),
    s: context => handlers.fig(context),
    sticker: context => handlers.fig(context),
    ...ownerActions(restart),
    configurar: ({ reply, settings, ownerLabel }) => reply(menu('configuracao', { nickname: settings.nickname, ownerLabel })),
    vozzumy: async ({ arg, settings, update, reply }) => {
      const estilo = arg.toLowerCase();
      const opcoes = Object.keys(estilosVoz).join(', ');
      if (!estilo) return reply('Voz da Zumy: ' + (settings.voiceStyle || 'anime') + '. Opções: ' + opcoes + '. Exemplo: !vozzumy doce');
      if (!Object.hasOwn(estilosVoz, estilo)) return reply('Voz inválida. Usa !vozzumy anime, !vozzumy doce, !vozzumy calma ou !vozzumy grave.');
      await update({ voiceStyle: estilo });
      return reply('Voz da Zumy alterada para ' + estilo + '. Escreve “Zumy, tudo bem?” para testar.');
    },
    testarvoz: context => responderVoz.testar(context.voz),
    meuid: async ({ sock, senderIds, actor, reply }) => {
      if (!actor || !/^\d+(?::\d+)?@(lid|s\.whatsapp\.net|c\.us)$/.test(actor)) {
        return reply('Envia !meuid no privado do ZUMY para conferir a tua identidade.');
      }
      try {
        await sock.sendMessage(actor, { text: identidadePrivada(senderIds) });
        return reply('Enviei a tua identidade no privado.');
      } catch {
        return reply('Abre uma conversa privada com o ZUMY e envia !meuid para conferir a tua identidade.');
      }
    },
    ...groupSettings.commands,
    ...community.commands,
    rankgay: randomRank('rankgay'),
    ranklesbica: randomRank('ranklesbica'),
    automarcar: async ({ arg, settings, update, reply }) => {
      const parts = arg.trim().split(/\s+/);
      const mode = (parts[0] || '').toLowerCase();
      if (!['on', 'off', '1', '0', 'status'].includes(mode)) {
        return reply('Usa: !automarcar on [minutos] | !automarcar off | !automarcar status');
      }
      if (mode === 'status') {
        return reply(
          `Automarcar: ${settings.autoMark ? 'ON' : 'OFF'} · Intervalo: ${settings.autoMarkMinutes || 180} min`
        );
      }
      const enabled = mode === 'on' || mode === '1';
      const minutes = Number(parts[1]);
      const nextMinutes = Number.isFinite(minutes) && minutes >= 30
        ? Math.min(1440, minutes)
        : (settings.autoMarkMinutes || 180);
      await update({ autoMark: enabled, autoMarkMinutes: nextMinutes });
      return reply(
        enabled
          ? `✅ Marcação automática ativada a cada ${nextMinutes} min.`
          : '⛔ Marcação automática desativada.'
      );
    },
    adm: async ({ arg, sock, jid, meta, ownerJid, isOwner, senderIds, mentions, reply }) => {
      const parts = String(arg || '').trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] || 'status').toLowerCase();
      const canManage = isOwner || isRentalOwner(senderIds);

      if (sub === 'status') {
        return reply(
          `🛡️ *ADM Ativo:* ${admAtivo.isEnabled() ? 'ON' : 'OFF'}\n` +
          `📨 *Destino encaminhamento:* ${admAtivo.getReportTarget(ownerJid || RENTAL_OWNER_JID)}\n` +
          'Comandos do dono: `!adm on` | `!adm off` | `!adm checar` | `!adm add @user` | `!adm destino <jid>`'
        );
      }
      if (!canManage) return reply('🔒 Apenas o dono responsável pelo bot (11 97015-7071) pode ativar ou gerenciar o *!adm*.');
      if (sub === 'on' || sub === '1') {
        await admAtivo.setEnabled(true);
        return reply('✅ Sistema *ADM Ativo* ligado (modo informativo, sem remoção).');
      }
      if (sub === 'off' || sub === '0') {
        await admAtivo.setEnabled(false);
        return reply('⛔ Sistema *ADM Ativo* desligado.');
      }
      if (sub === 'add') {
        const alvo = mentions[0] || parts[1];
        if (!alvo) return reply('Marque o administrador: `!adm add @usuario`');
        const lista = await admAtivo.addAdmin(alvo);
        return reply(`✅ Admin adicionado à lista monitorada (${lista.length} no total).`);
      }
      if (sub === 'remover' || sub === 'del') {
        const alvo = mentions[0] || parts[1];
        if (!alvo) return reply('Marque o administrador: `!adm remover @usuario`');
        const lista = await admAtivo.removeAdmin(alvo);
        return reply(`🗑️ Admin removido da lista monitorada (${lista.length} restantes).`);
      }
      if (sub === 'destino') {
        const destino = parts[1] || jid;
        await admAtivo.setReportTarget(destino);
        return reply(`📨 Encaminhamento do ADM Ativo definido para: ${destino}`);
      }
      if (sub === 'checar' || sub === 'planilha' || sub === 'lembrete') {
        if (!admAtivo.isEnabled()) return reply('⚠️ O *ADM Ativo* está *OFF*. Ative com `!adm on`.');
        await admAtivo.runGroupCheck({ sock, jid, meta, ownerJid: ownerJid || RENTAL_OWNER_JID, notifyAdmin: true });
        return;
      }
      return reply('Use: `!adm on` | `!adm off` | `!adm status` | `!adm checar` | `!adm add @user` | `!adm destino <jid>`');
    },
    modoaluguel: async ({ arg, isOwner, senderIds, reply }) => {
      const cmd = arg.trim().toLowerCase();
      if (!cmd || cmd === 'status') {
        return reply(`Modo aluguel: *${rental.isEnabled() ? 'ON' : 'OFF'}*\n\n${rental.tabelaPlanosTexto()}`);
      }
      if (!['on', 'off', '1', '0'].includes(cmd)) {
        return reply('Usa !modoaluguel on | off | status');
      }
      if (!isOwner && !isRentalOwner(senderIds)) {
        return reply('Ação exclusiva do dono responsável pelo aluguel (11 97015-7071).');
      }
      const enabled = cmd === 'on' || cmd === '1';
      await rental.setEnabled(enabled);
      return reply(enabled ? '✅ Modo aluguel ativado.' : '⛔ Modo aluguel desativado.');
    },
    liberar: context => handlers.aluguel({
      ...context,
      arg: 'ativar ' + (context.arg || ''),
    }),
    liverar: context => handlers.liberar(context),
    aluguel: async ({ arg, jid, meta, actor, ownerJid, isOwner, senderIds, reply }) => {
      const parts = arg.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] || 'planos').toLowerCase();
      const days = Number(parts.find(p => ['30', '60', '90'].includes(p)));
      const targetJid = parts.find(p => p.endsWith('@g.us')) || jid;
      const subject = targetJid === jid ? meta?.subject : undefined;
      const canActivate = isOwner || isRentalOwner(senderIds);

      if (sub === 'planos') return reply(rental.tabelaPlanosTexto());
      if (sub === 'status') {
        const rec = rental.getGroup(targetJid);
        if (!rec) return reply(`Grupo sem aluguel ativo.\n\n${rental.tabelaPlanosTexto()}`);
        return reply(
          `📌 *Aluguel do Grupo*\nGrupo: ${rec.subject || targetJid}\nPlano: ${rec.planDays || '-'} dias${rec.planPrice ? ` (R$ ${rec.planPrice},00)` : ''}\nStatus: ${rec.status}\nVencimento: ${rental.formatarVencimento(rec.expiresAt)}`
        );
      }
      if (['pix', 'gerarpix', 'renovar', 'renovacao', 'alterar', 'alteracao', 'mudar'].includes(sub)) {
        if (!days) {
          return reply(`Selecione o plano (30, 60 ou 90 dias).\nExemplo: *!aluguel ${sub} 30*\n\n${rental.tabelaPlanosTexto()}`);
        }
        const action =
          ['renovar', 'renovacao'].includes(sub) ? 'renovacao'
          : ['alterar', 'alteracao', 'mudar'].includes(sub) ? 'alteracao'
          : 'novo';
        await rental.requestPix({ jid: targetJid, action, days, subject, requestedBy: actor });
        return reply(rental.gerarMensagemPix({ action, days, subject }));
      }
      if (['cancelar', 'cancelamento'].includes(sub)) {
        if (canActivate && parts.includes('confirmar')) {
          const rec = await rental.setStatus(targetJid, 'cancelled');
          return reply(rec ? '⛔ Aluguel cancelado pelo dono.' : 'Grupo não encontrado.');
        }
        const rec = rental.getGroup(targetJid);
        if (!rec) return reply('Este grupo não possui um aluguel ativo para cancelar.');
        await rental.setStatus(targetJid, 'cancel_requested');
        return reply(
          `⚠️ Solicitação de cancelamento registrada para *${rec.subject || targetJid}*.\n` +
          `Chame o proprietário para confirmar:\n` +
          `👤 *${rental.OWNER_NAME}* (${rental.OWNER_PHONE_DISPLAY})\n` +
          `💬 ${rental.OWNER_WA_LINK}`
        );
      }
      if (!canActivate) return reply('Ação exclusiva do dono responsável pelo aluguel (11 97015-7071).');
      if (sub === 'listar') {
        const all = rental.listGroups();
        if (!all.length) return reply('Nenhum grupo cadastrado no aluguel.');
        return reply('📋 *Grupos no Aluguel*\n' + all.map((g, i) =>
          `${i + 1}. ${g.subject || g.jid} — ${g.planDays || '-'}d (${g.status}) · ${rental.formatarVencimento(g.expiresAt)}`
        ).join('\n'));
      }
      if (sub === 'ativar' || sub === 'confirmar') {
        const chosenDays = days || rental.getGroup(targetJid)?.pendingPlanDays;
        const rec = await rental.activatePlan({
          jid: targetJid,
          days: chosenDays,
          subject,
          ownerJid: ownerJid || RENTAL_OWNER_JID,
          actorIds: senderIds,
        });
        if (rec?.error === 'FORBIDDEN_OWNER') return reply('Ação exclusiva do dono responsável pelo aluguel (11 97015-7071).');
        if (!rec) return reply('Informe o plano (30, 60 ou 90). Ex: !aluguel ativar 30');
        return reply(`✅ Aluguel ativado!\nPlano: ${rec.planDays} dias (R$ ${rec.planPrice},00)\nVencimento: ${rental.formatarVencimento(rec.expiresAt)}`);
      }
      if (sub === 'trocar') {
        const rec = await rental.changePlan({ jid: targetJid, days, subject, ownerJid: ownerJid || RENTAL_OWNER_JID });
        if (!rec) return reply('Informe o novo plano (30, 60 ou 90). Ex: !aluguel trocar 60');
        return reply(`🔄 Plano alterado para *${rec.planDays} dias (R$ ${rec.planPrice},00)*.\nVencimento mantido: ${rental.formatarVencimento(rec.expiresAt)}`);
      }
      if (sub === 'suspender') {
        const rec = await rental.setStatus(targetJid, 'suspended');
        return reply(rec ? '⛔ Aluguel suspenso.' : 'Grupo não encontrado.');
      }
      if (sub === 'remover') {
        const ok = await rental.removeGroup(targetJid);
        return reply(ok ? '🗑️ Registro de aluguel removido.' : 'Grupo não encontrado.');
      }
      return reply(rental.tabelaPlanosTexto());
    },
    play: ({ arg, reply, send }) => playYoutube(arg,
      texto => reply(texto, { narrar: false }),
      midia => send(midia, { narrar: false, citar: false })),
    p: context => handlers.play(context),
    programar: agendaDiaria.programar,
    mensagem: agendaDiaria.mensagem,
    antifanta: async ({ arg, settings, update, reply }) => {
      if (!['0', '1'].includes(arg)) return reply('Antifanta: ' + (settings.antifanta === false ? '0' : '1') + '. Usa !antifanta 1 ou !antifanta 0.');
      await update({ antifanta: arg === '1' });
      return reply(arg === '1'
        ? 'Lembretes de inatividade permitidos. Ativa !sync para registar atividade.'
        : 'Lembretes de inatividade desativados.');
    },
    reacoes: async ({ arg, settings, update, sock, jid, quotedKey, reply }) => {
      if (arg === '1' || arg === '0') {
        await update({ reactCommands: arg === '1' });
        return reply(arg === '1' ? 'Reações aos comandos ativadas.' : 'Reações aos comandos desativadas.');
      }
      if (quotedKey && arg && [...arg].length <= 4) {
        return sock.sendMessage(jid, { react: { text: arg, key: quotedKey } });
      }
      return reply('Reações automáticas: ' + (settings.reactCommands ? '1' : '0') +
        '. Usa !reações 1 ou !reações 0. Para reagir, responde a uma mensagem com !reações 👍.');
    },
    ativar: async ({ arg, reply }) => {
      if (arg && arg.toLowerCase() !== 'bot') return reply('Usa !ativar bot.');
      if (typeof activate !== 'function') return reply('O servidor não disponibilizou a função de ativação.');
      activate();
      return reply('✅ ZUMY ativo. Os comandos disponíveis já podem ser usados.');
    },
    zumy: ({ arg, reply }) => {
      const now = new Date();
      const zone = env.BOT_TIMEZONE || 'America/Maceio';
      const parts = Object.fromEntries(new Intl.DateTimeFormat('pt-BR', {
        timeZone: zone, day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).formatToParts(now).map(part => [part.type, part.value]));
      const hour = Number(parts.hour);
      const greeting = /^bom\s*dia$/i.test(arg) ? 'Bom dia!' :
        hour < 5 ? 'Boa madrugada!' : hour < 12 ? 'Bom dia!' : hour < 18 ? 'Boa tarde!' : 'Boa noite!';
      return reply('💖 ' + greeting + ' Sou a Zumy.\n⌚ ' + parts.hour + ':' + parts.minute +
        '\n📅 ' + parts.day + '/' + parts.month + '/' + parts.year);
    },
    ia: async ({ arg, reply }) => {
      if (!arg?.trim()) return reply(`Usa: *${prefix}ia sua pergunta*`);
      const answer = await aiRequester(arg);
      return reply(answer || 'Não consegui consultar a IA agora. Tenta novamente em instantes.');
    },
  };
  const limparAnterior = handlers.limpar;
  handlers.limpar = async context => {
    const { arg, sock, jid, botAdmin, commandKey, quotedKey, reply } = context;
    if (arg.trim().toLowerCase() !== 'tudo confirmar') {
      if (!arg && limparAnterior) return limparAnterior(context);
      if (!arg && quotedKey) return sock.sendMessage(jid, { delete: quotedKey });
      return reply('Responde a uma mensagem com !limpar ou usa !limpar tudo confirmar para pedir a eliminação das mensagens recentes que o ZUMY registou.');
    }
    if (botAdmin !== true) return reply('O ZUMY precisa de ser administrador do grupo para fazer a limpeza.');
    if (typeof bulkDelete !== 'function') return reply('O servidor ainda não fornece o histórico recente para limpeza.');
    const result = await bulkDelete(sock, jid, commandKey?.id);
    if (result.busy) return reply('Já existe uma limpeza em curso neste grupo.');
    if (!result.sent && !result.failed) return reply('Não há mensagens recentes registadas para limpar neste grupo.');
    return reply('🧹 Pedidos de eliminação enviados: ' + result.sent + ' · falharam: ' + result.failed + '. O WhatsApp aplica as próprias regras de eliminação.');
  };
  for (const name of declared) {
    if (!Object.hasOwn(handlers, name)) {
      logger.warn({ command: name }, 'Comando declarado sem implementação; usando fallback');
      handlers[name] = async ({ reply }) => reply(`O comando !${name} está em manutenção.`);
    }
  }

  async function moderate({ sock, msg, jid, actor, text, content, settings, isAdmin, botAdmin, mentions, reply, update }) {
    if (isAdmin || msg.key.fromMe) return false;
    let reason = groupSettings.mediaReason(settings, content, text);
    const linkProibido = (settings.antilink || settings.antilinkhard) && /(?:https?:\/\/|www\.|\bchat\.whatsapp\.com\/)[^\s]+/i.test(text);
    if (linkProibido && actor && botAdmin === true) {
      try { await sock.sendMessage(jid, { delete: msg.key }); }
      catch (error) { logger.warn({ code: error.code }, 'Falha ao apagar link'); }
      try {
        const result = await sock.groupParticipantsUpdate(jid, [actor], 'remove');
        await sock.sendMessage(jid, { text: Number(result?.[0]?.status) === 200
          ? '🛡️ Participante removido por enviar link proibido.' : '🛡️ WhatsApp não confirmou a remoção por link.' });
      } catch (error) { logger.warn({ code: error.code }, 'Falha ao remover por link'); }
      return true;
    }
    if (settings.antivizu && (content.viewOnceMessage || content.viewOnceMessageV2 || content.viewOnceMessageV2Extension ||
      content.imageMessage?.viewOnce || content.videoMessage?.viewOnce || content.audioMessage?.viewOnce)) reason = 'mídia de visualização única';
    if (actor && settings.antispam && text && !text.startsWith(prefix)) {
      const now = Date.now();
      if (now >= nextSweep) {
        for (const [key, item] of recent) if (now - item.started >= 10000) recent.delete(key);
        nextSweep = now + 10000;
      }
      const key = jid + ':' + actor;
      const previous = recent.get(key);
      const normalized = text.slice(0, 400).toLowerCase();
      const item = previous?.text === normalized && now - previous.started < 10000
        ? previous : { text: normalized, started: now, count: 0 };
      item.count++;
      recent.set(key, item);
      if (item.count >= 4) reason = 'spam repetido';
    }
    if (reason && botAdmin !== false) {
      try {
        await sock.sendMessage(jid, { delete: msg.key });
      } catch (error) {
        if (Number(error?.output?.statusCode ?? error?.data?.code) === 403) return false;
        throw error;
      }
      if (settings.advertenciaauto && actor) {
        await groupSettings.warn({
          settings: config.get(jid), target: actor, sock, jid,
          update,
          reply: text => sock.sendMessage(jid, { text }),
        }, reason);
      } else {
        await sock.sendMessage(jid, { text: '🛡️ Mensagem apagada: ' + reason + '.' });
      }
      return true;
    }
    if (settings.antigaviao && new Set(mentions).size > 3) await reply('🛡️ Evita marcar muita gente sem necessidade.');
    else if (settings.detectargado && /\b(te amo|meu amor|linda demais)\b/i.test(text)) {
      await reply('💘 Radar do romance: alguém está inspirado hoje!');
    }
    return false;
  }

  const outgoing = new Map();
  const pendingReplies = new Set();

  async function handleGroup(sock, msg) {
    const jid = msg.key?.remoteJid;
    if (!groupJid(jid) || !msg.message) return;
    const content = contentOf(msg.message);
    const text = chatText(content).trim();
    const settings = config.get(jid);
    const owner = getOwner?.() || defaultOwner;
    const ownerJid = userJid(owner.number);
    const ownerLabel = String(owner.name || ownerName).replace(/[\r\n*]/g, ' ').trim().slice(0, 60) || ownerName;
    const ownerLid = /^\d+@lid$/.test(owner.lid || '') ? owner.lid : undefined;
    const zoom = /^zoom(?:[\s,:]+([\s\S]+))?$/i.exec(text);
    let request = zoom ? parseZoom(zoom[1]) : text.startsWith(prefix) ? text.slice(prefix.length).trim() : '';
    request = request
      .replace(/^previs[aã]o do tempo(?=\s|$)/i, 'previsaodotempo')
      .replace(/^data e hora(?=\s|$)/i, 'dataehora')
      .replace(/^rank (gay|lesbica|mentiroso)(?=\s|$)/i, 'rank$1')
      .replace(/^attp\s*([234])(?=\s|$)/i, 'attp$1')
      .replace(/^(atividades|inativos)[✅❌]/i, '$1')
      .replace(/^(ban|banfake|tirardalista|tirardalistar|listanegra|listanegram|liberarcastigo|tliberarcastogo)(?=@)/i, '$1 ')
      .replace(/^(autorepro|aurorepro|autorepo|antiporno|zepv)([01])(?=\s|$)/i, '$1 $2');
    const match = /^([^\s]+)(?:\s+([\s\S]*))?$/u.exec(request);
    const usaPrefixo = text.startsWith(prefix);
    const chamadaVoz = !usaPrefixo && !zoom && chamouZumy(text);
    const rawCommand = match ? normalizeCommand(match[1]) : '';
    const aliases = {
      tliberarcastogo: 'liberarcastigo', liberarcastogo: 'liberarcastigo', listanegram: 'listanegra',
      listanranca: 'listabranca', atifanta: 'antifanta', tirardalistar: 'tirardalista', aurorepro: 'autorepro',
      autorepo: 'autorepro', autodowload: 'autodownload', rankdodia: 'rankdia', antipornografia: 'antiporno',
    };
    const command = Object.hasOwn(aliases, rawCommand) ? aliases[rawCommand] : rawCommand;
    const arg = match?.[2]?.trim() || '';
    if (msg.key.fromMe && (outgoing.has(jid + ':' + msg.key.id) || pendingReplies.has(jid + ':' + text))) return;
    let narrou = false;
    const falaAtiva =
      settings.vozComandos === true &&
      (usaPrefixo || Boolean(request)) &&
      !['totag', 'testarvoz', 'play', 'p', 'menu', 'regras'].includes(command);
    const update = changes => config.save(jid, { ...config.get(jid), ...changes });
    const voz = { jid, text, settings, update,
      send: (message, options) => send(message, { ...options, narrar: false }),
      reply: text => send({ text }, { narrar: false }),
    };
    const narrarUmaVoz = texto => {
      if (!falaAtiva || narrou || !texto) return;
      narrou = true;
      return responderVoz?.narrar?.(voz, texto);
    };
    const send = async (message, { citar = true, narrar = true, fala, aguardarVoz = false } = {}) => {
      const outgoingText = message.text?.trim();
      const marker = outgoingText && jid + ':' + outgoingText;
      if (marker) pendingReplies.add(marker);
      try {
        const sent = await sock.sendMessage(jid, message, citar ? { quoted: msg } : undefined);
        if (sent?.key?.id) {
          if (outgoing.size >= 512) outgoing.delete(outgoing.keys().next().value);
          outgoing.set(jid + ':' + sent.key.id, true);
        }
        if (narrar) {
          const texto = message.text || message.caption;
          const tarefaVoz = fala && narrarUmaVoz(fala);
          if (!fala && texto) {
            const limpo = texto.replace(/https?:\/\/\S+/g, 'link na mensagem')
              .replace(/@\d+/g, 'participante').replace(/[^\p{L}\p{N}\p{P}\p{Z}\r\n]/gu, '').trim();
            const menuLongo = texto.includes('┎┅') || limpo.length > 420;
            const tarefa = narrarUmaVoz(menuLongo ? 'A resposta completa de ' + comandoFalado(command) + ' está na mensagem.' : limpo);
            if (aguardarVoz) await tarefa;
          } else if (message.audio) narrarUmaVoz('Áudio enviado.');
          else if (message.video) narrarUmaVoz('Vídeo enviado.');
          else if (message.sticker) narrarUmaVoz('Figurinha enviada.');
          else if (message.image) narrarUmaVoz('Imagem enviada.');
          else if (message.poll) narrarUmaVoz('Enquete criada: ' + message.poll.name);
          if (aguardarVoz && tarefaVoz) await tarefaVoz;
        }
        return sent;
      } finally {
        if (marker) pendingReplies.delete(marker);
      }
    };
    const reply = (text, options) => send({ text }, options);
    if (settings.reactCommands && command && declared.has(command) && command !== 'reacoes' && msg.key.id) {
      void sock.sendMessage(jid, { react: { text: '👀', key: msg.key } }).catch(() => {});
    }
    const menuInfo = { nickname: settings.nickname, user: msg.pushName, ownerLabel };
    if (msg.key.fromMe && !usaPrefixo && !zoom && !chamadaVoz) return;
    const hasAccessRules = settings.soadm || settings.blockedCommands?.length || settings.cooldown;
    if (!hasAccessRules && !settings.communitySync && !settings.antiporno && !Object.keys(settings.castigos || {}).length) {
      if (command === 'menu') return basic.menu({ arg, sock, jid, commandKey: msg.key?.id, menuInfo, reply });
      if (categoryCommands.includes(command)) return reply(menu(command, menuInfo));
      if (Object.hasOwn(basic, command)) return basic[command]({ arg, sock, jid, commandKey: msg.key?.id, menuInfo, reply, ownerLabel });
    }
    const activeSecurity = Object.keys(settings).some(name => name !== 'zoeira' && settings[name] &&
      (Object.hasOwn(flags, name) || name.startsWith('anti') || name === 'maxChars'));
    const automatic = settings.communitySync || settings.autosticker || settings.autodownload || Object.keys(settings.castigos || {}).length || (settings.atodos && /^@all(?:\s|$)/i.test(text));
    const knownCommand = declared.has(command) || categoryCommands.includes(command) || command === 'membros' || Object.hasOwn(basic, command);
    if (!activeSecurity && !automatic && !knownCommand && !usaPrefixo && !chamadaVoz) return;
    const ctx = (content.extendedTextMessage || content.imageMessage || content.videoMessage || content.documentMessage)?.contextInfo;
    const mentions = ctx?.mentionedJid || [];
    const botIds = [sock.user?.id, sock.user?.lid, sock.user?.phoneNumber,
      sock.authState?.creds?.me?.id, sock.authState?.creds?.me?.lid].filter(Boolean).map(normalizeJid);
    const ids = msg.key.fromMe ? botIds : [msg.key.participant, msg.key.participantAlt].filter(Boolean).map(normalizeJid);
    let meta;
    try {
      meta = await sock.groupMetadata(jid);
    } catch (error) {
      logger.warn({ jid, err: error?.message }, 'Falha ao ler metadados do grupo');
      return;
    }
    const participants = meta.participants || [];
    const mapper = sock.signalRepository?.lidMapping;
    async function aliasesFor(identifiers) {
      const aliases = new Set(identifiers);
      if (!mapper) return [...aliases];
      for (const id of identifiers) {
        const resolve = id.endsWith('@lid') ? mapper.getPNForLID : mapper.getLIDForPN;
        if (typeof resolve !== 'function') continue;
        try {
          const alias = normalizeJid(await resolve.call(mapper, id));
          if (alias) aliases.add(alias);
        } catch {}
      }
      return [...aliases];
    }
    const findMember = identifiers => participants.find(member => identity(member).some(id => identifiers.includes(id)));
    const sender = findMember(ids) || (ids.length ? findMember(await aliasesFor(ids)) : undefined);
    const actor = sender?.id || ids[0];
    if (!msg.key.fromMe && actor) {
      try { economy.recordInteraction?.(jid, actor, msg.pushName, knownCommand ? 2 : 1); } catch {}
    }
    let senderIds = [...new Set([...ids, ...identity(sender)])];
    if (command === 'meuid' || (ownerCommands.has(command) && !senderIds.includes(ownerJid))) {
      senderIds = await aliasesFor(senderIds);
    }
    const isOwner = senderIds.includes(ownerJid) || Boolean(ownerLid && senderIds.includes(ownerLid)) || isRentalOwner(senderIds);
    const isGroupOwner = [meta.owner, meta.ownerPn].some(id => id && senderIds.includes(normalizeJid(id)));
    const isAdmin = isOwner || isGroupOwner || ['admin', 'superadmin'].includes(sender?.admin) ||
      sender?.isAdmin === true || sender?.isSuperAdmin === true;
    const bot = msg.key.fromMe ? sender : findMember(botIds) || (botIds.length ? findMember(await aliasesFor(botIds)) : undefined);
    const botAdmin = bot ? ['admin', 'superadmin'].includes(bot.admin) ||
      bot.isAdmin === true || bot.isSuperAdmin === true : undefined;
    if ((settings.antiporno || settings.castigos?.[actor]) &&
        await community.restricted({ sock, msg, jid, actor, content, text, isAdmin, botAdmin, settings })) return;
    if (activeSecurity && await moderate({ sock, msg, jid, actor, text, content, settings, isAdmin, botAdmin, mentions, reply, update })) return;
    const timestamp = Number(msg.messageTimestamp);
    if (settings.communitySync && !msg.key.fromMe && actor && (!timestamp || Date.now() - timestamp * 1000 < 120000) &&
        (text || content.imageMessage || content.videoMessage || content.audioMessage || content.stickerMessage || content.documentMessage)) {
      community.observe(jid, actor, msg.pushName);
    }
    const members = participants.filter(member => member !== bot && member.id).map(member => member.id);
    if (!command && settings.atodos && isAdmin && /^@all(?:\s|$)/i.test(text)) {
      const body = text.slice(4).trim() || 'Atenção, pessoal!';
      return send({
        text: formatMentionMessage(meta?.subject || 'Todos', body, members),
        mentions: members,
      });
    }
    if (chamadaVoz && settings.autorepro !== false) {
      const handled = await responderVoz.conversar(voz);
      if (handled) return handled;
      const directReply = await aiRequester(text);
      if (directReply) return reply(directReply);
      return reply('Não consegui consultar a IA agora. Tenta novamente em instantes.');
    }
    if (!command && !msg.key.fromMe && settings.autodownload && /^https:\/\/\S+$/i.test(text)) {
      const url = URL.canParse(text) ? new URL(text) : null;
      if (url && ((url.origin === 'https://archive.org' && url.pathname.startsWith('/details/')) ||
          (/\.(?:mp3|m4a|mp4)$/i.test(url.pathname) && env.MUSIC_AUDIO_ORIGIN &&
            url.origin === env.MUSIC_AUDIO_ORIGIN.replace(/\/$/, '')))) {
        return integrations.play({ arg: text, reply, send });
      }
    }
    const rentalCheck = rental.checkGroup(jid);
    const isRentalManage = ['modoaluguel', 'aluguel', 'liberar', 'liverar'].includes(command);
    if (!rentalCheck.allowed && !isRentalManage && (knownCommand || chamadaVoz)) {
      const motivo =
        rentalCheck.reason === 'expired'
          ? '⏳ O aluguel deste grupo venceu.'
          : rentalCheck.reason === 'suspended' || rentalCheck.reason === 'cancelled'
            ? '⛔ O aluguel deste grupo está suspenso/cancelado.'
            : '🔒 Este grupo ainda não foi liberado no modo aluguel.';
      return reply(`${motivo}\n\n${rental.tabelaPlanosTexto()}`);
    }
    if (usaPrefixo && !knownCommand) {
      const exemplos = {
        configurar: '!configurar', play: '!play lista', fig: '!fig (responde a uma foto)',
        ia: '!ia Diz olá ao grupo', totag: '!totag Atenção, pessoal!', ban: '!ban @participante',
        msgtemp: '!msgtemp 24h', castigo: '!castigo 24h @participante', rankativos: '!rankativos', perfil: '!perfil 2', vozzumy: '!vozzumy anime', reiniciar: '!reiniciar',
      };
      const candidato = Object.keys(exemplos).find(nome => command.length >= 2 && nome.startsWith(command));
      const nome = match?.[1]?.slice(0, 40);
      return reply('Comando inválido: ' + prefix + (nome || '') + '. Exemplo: ' +
        (exemplos[candidato] || '!menu para ver os comandos. Experimenta !play lista'));
    }
    if (!knownCommand && !settings.autosticker) return;
    if (!isAdmin && knownCommand && (settings.blockedCommands?.includes(command) ||
        (settings.soadm && !settings.allowedCommands?.includes(command)))) {
      return reply('Esse comando está restrito neste grupo.');
    }
    if (knownCommand && !isAdmin && actor && settings.cooldown) {
      const now = Date.now();
      const key = jid + ':' + actor;
      const until = lastCommand.get(key) || 0;
      if (until > now) return reply('Aguarda ' + Math.ceil((until - now) / 1000) + ' s antes de outro comando.');
      if (lastCommand.size >= 1000) {
        for (const [entry, expires] of lastCommand) if (expires <= now) lastCommand.delete(entry);
      }
      lastCommand.set(key, now + settings.cooldown * 1000);
    }
    if (command === 'menu') return basic.menu({ arg, sock, jid, commandKey: msg.key?.id, menuInfo, reply });
    if (categoryCommands.includes(command)) return reply(menu(command, menuInfo));
    if (Object.hasOwn(basic, command)) return basic[command]({ arg, sock, jid, commandKey: msg.key?.id, menuInfo, reply, ownerLabel });
    if (command === 'membros') return reply('O grupo tem ' + participants.length + ' participantes.');
    if (command === 'apelido' && !arg) return reply('Apelido neste grupo: ' + (settings.nickname || botName));
    logger.info({ command, jid }, 'Comando de grupo');
    if (ownerCommands.has(command) && !isOwner) {
      return reply('Comando exclusivo do dono do ZUMY.');
    }
    if (adminCommands.has(command) && !isAdmin) return reply('Comando exclusivo dos administradores.');
    if (botAdmin === false && ['b', 'ban', 'kick', 'abrirgp', 'fechargp', 'grupo'].includes(command)) {
      return reply('Torna o número ligado ao ZUMY administrador deste grupo para executar esse comando.');
    }
    if (settings.zoeira === false && Object.hasOwn(jokeActions, command)) return reply('Zoeiras desativadas neste grupo.');
    const target = mentions[0] || ctx?.participant;
    const targetIds = target ? [normalizeJid(target)] : [];
    const targetMember = findMember(targetIds) || (target ? findMember(await aliasesFor(targetIds)) : undefined);
    const targetPhone = [normalizeJid(target), ...identity(targetMember)].find(id => /^\d+@s\.whatsapp\.net$/.test(id));
    const quotedKey = ctx?.stanzaId && ctx.participant ? {
      remoteJid: jid,
      id: ctx.stanzaId,
      participant: ctx.participant,
      fromMe: [...botIds, ...identity(bot)].includes(normalizeJid(ctx.participant)),
    } : null;
    const quoted = quotedKey && ctx.quotedMessage ? { key: quotedKey, message: ctx.quotedMessage } : null;
    const isMedia = message => Boolean(message.imageMessage || message.videoMessage || message.stickerMessage || message.audioMessage);
    const quotedContent = contentOf(quoted?.message);
    const mediaMessage = isMedia(content) || !isMedia(quotedContent) ? msg : quoted;
    const source = contentOf(mediaMessage.message);
    const context = {
      themeMark: (key, ids, title, sender = send) => community.themeMark(jid, key, ids, title, sender),
      sock, jid, arg, reply, send, meta, actor, senderIds, ownerJid, ownerLabel, menuInfo, isAdmin, botAdmin, commandKey: msg.key, target: targetMember?.id || target, targetMember, targetPhone, settings, quotedKey, source, voz,
      askAI: aiRequester,
      members,
      admins: participants.filter(member => member.admin === 'admin' || member.admin === 'superadmin' ||
        member.isAdmin === true || member.isSuperAdmin === true).map(member => member.id).filter(Boolean),
      update,
      quotedText: chatText(contentOf(quoted?.message)),
      download: download => download(mediaMessage),
      mention: (prefix, ids, numbered = false) => send({
        text: prefix + ids.map((id, i) => (numbered ? (i + 1) + '. ' : '') + '@' + normalizeJid(id).split('@')[0]).join(numbered ? '\n' : ' '),
        mentions: ids,
      }),
    };
    if (!knownCommand) {
      if (settings.autosticker) return groupSettings.autoSticker(context);
      return;
    }
    if (command !== 'broadcast') {
      try {
        const result = await handlers[command](context);
        narrarUmaVoz('Comando ' + comandoFalado(command) + ' concluído.');
        return result;
      } catch (error) {
        const status = error?.output?.statusCode ?? error?.data?.code;
        if (adminCommands.has(command) && Number(status) === 403) {
          return reply('O WhatsApp negou o comando. Confirma se o ZUMY está como admin neste grupo.');
        }
        throw error;
      }
    }
    if (broadcasting) return reply('Já há um aviso a ser enviado.');
    broadcasting = true;
    try {
      return await handlers.broadcast(context);
    } finally {
      broadcasting = false;
    }
  }
  const baseCommunityTick = community.tick;
  const tickBackoff = new Map();
  let communityTickRunning = false;

  async function runRentalReminders(sock, now = Date.now()) {
    if (typeof rental.getGroupsDueForReminder !== 'function') return;
    const dueGroups = rental.getGroupsDueForReminder(now);
    for (const rec of dueGroups) {
      try {
        await sock.sendMessage(rec.jid, { text: rental.gerarMensagemLembrete(rec) });
        if (rental.RENTAL_OWNER_JID) {
          await sock.sendMessage(rental.RENTAL_OWNER_JID, {
            text: `🔔 Lembrete enviado ao grupo ${rec.subject || rec.jid} (${rec.jid}) — vence em ${rental.formatarVencimento(rec.expiresAt)}.`,
          }).catch(() => {});
        }
        await rental.markReminderSent(rec.jid, rec.expiresAt);
      } catch (error) {
        logger.warn({ jid: rec.jid, err: error?.message }, 'Falha ao enviar lembrete de aluguel');
      }
    }
  }

  async function runAutoMark(sock) {
    const now = Date.now();
    for (const jid of config.ids()) {
      if (!groupJid(jid)) continue;
      const state = tickBackoff.get(jid);
      if (state && now < state.until) continue;
      const settings = config.get(jid);
      if (!settings.autoMark) continue;

      const intervalMs = Math.max(30, Number(settings.autoMarkMinutes || 180)) * 60_000;
      const prev = lastAutoMark.get(jid) || 0;
      if (now - prev < intervalMs) continue;

      try {
        const meta = await sock.groupMetadata(jid);
        const botIds = [sock.user?.id, sock.user?.lid, sock.user?.phoneNumber]
          .filter(Boolean)
          .map(normalizeJid);
        const members = (meta.participants || [])
          .map(p => p.id)
          .filter(id => id && !botIds.includes(normalizeJid(id)));
        if (!members.length) continue;

        const body = settings.autoMarkText || 'Passando para manter o grupo ativo!';
        await sock.sendMessage(jid, {
          text: formatMentionMessage(meta.subject || 'Grupo', body, members),
          mentions: members,
        });
        lastAutoMark.set(jid, now);
      } catch (error) {
        if (isForbiddenLike(error)) {
          tickBackoff.set(jid, { fails: 3, until: now + 6 * 60 * 60 * 1000 });
        }
        logger.warn({ jid, err: error?.message }, 'Falha na marcação automática');
      }
    }
  }

  handleGroup.onParticipantsUpdate = (sock, event) => {
    for (const id of event?.participants || []) {
      const normalized = normalizeJid(id);
      if (event?.jid && tickBackoff.has(event.jid) && (event.action === 'add' || event.action === 'promote')) {
        tickBackoff.delete(event.jid);
      }
      void normalized;
    }
    return community.entrance(sock, event, groupSettings.greet);
  };

  handleGroup.tick = async (sock, ...args) => {
    if (communityTickRunning || !sock?.user || typeof baseCommunityTick !== 'function') return;
    communityTickRunning = true;
    try {
      const now = Date.now();
      const activeJids = config.ids().filter(jid => {
        const state = tickBackoff.get(jid);
        return !state || now >= state.until;
      });
      await runRentalReminders(sock, now);
      await runAutoMark(sock);
      return await baseCommunityTick(sock, activeJids.length ? activeJids : undefined, ...args);
    } catch (error) {
      if (isForbiddenLike(error)) {
        const now = Date.now();
        const targets = error?.jid ? [error.jid] : [...FORBIDDEN_JIDS_DEFAULT];
        for (const jid of targets) {
          const prev = tickBackoff.get(jid);
          const fails = (prev?.fails ?? 0) + 1;
          const cooldownMs = fails >= 3 ? 6 * 60 * 60 * 1000 : fails * 10 * 60 * 1000;
          tickBackoff.set(jid, { fails, until: now + cooldownMs });
          logger.warn({ jid, fails, retryAt: new Date(now + cooldownMs).toISOString(), motivo: 'forbidden' }, 'Automático em backoff');
        }
        return;
      }
      logger.warn({ err: error?.message }, 'Falha no tick da comunidade');
      return;
    } finally {
      communityTickRunning = false;
    }
  };

  handleGroup.groupSettings = jid => config.get(jid);
  handleGroup.saveGroupSettings = (jid, values) => config.save(jid, { ...config.get(jid), ...values });
  handleGroup.runAgenda = agendaDiaria.tick;
  return handleGroup;
}
