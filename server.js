const origStderrWrite = process.stderr.write.bind(process.stderr);
const signalNoisePattern = /(MessageCounterError|Key used already or never filled|Failed to decrypt message with any known session|SessionCipher\.(doDecryptWhisperMessage|decryptWithSessions)|queue_job\.js)/;

process.stderr.write = (chunk, encoding, callback) => {
  const text = typeof chunk === 'string' ? chunk : chunk?.toString(encoding || 'utf8') || '';
  if (signalNoisePattern.test(text)) {
    if (typeof callback === 'function') callback();
    return true;
  }
  return origStderrWrite(chunk, encoding, callback);
};

import express from 'express';
import pino from 'pino';
import QRCode from 'qrcode';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestWaWebVersion,
} from '@whiskeysockets/baileys';
import { createGroupHandler, identidadePrivada } from './grupos.js';
import { ownerName, ownerNumber, prefix } from './menu.js';
import { chamouZumy } from './voz.js';

const app = express();
app.use(express.json({ limit: '16kb' }));

const port = Number(process.env.PORT || 3000);
const folder = process.env.SESSION_DIR || './session';
mkdirSync(folder, { recursive: true });

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });
const baileysLogger = logger.child({ module: 'baileys' });
baileysLogger.level = process.env.BAILEYS_LOG_LEVEL || 'silent';

let shuttingDown = false;
let lastRetryNoiseAt = 0;

function extractErrorCandidate(reason) {
  return reason?.err || reason?.cause || reason;
}

function isRetrySessionNoise(reason) {
  const err = extractErrorCandidate(reason);
  const stack = String(err?.stack || reason?.stack || '');
  const code = Number(err?.data ?? err?.output?.statusCode ?? reason?.data ?? reason?.output?.statusCode);
  return code === 400 && (stack.includes('sendRetryRequest') || stack.includes('assertSessions'));
}

process.on('unhandledRejection', (reason) => {
  if (isRetrySessionNoise(reason)) {
    const now = Date.now();
    if (now - lastRetryNoiseAt >= 60_000) {
      lastRetryNoiseAt = now;
      logger.warn({ code: 400 }, 'Falha transitória de retry de sessão Signal (suprimida por 60s)');
    }
    return;
  }
  logger.error({ err: reason }, 'Unhandled rejection no ZUMY');
});

process.on('uncaughtException', (error) => {
  if (isRetrySessionNoise(error)) {
    const now = Date.now();
    if (now - lastRetryNoiseAt >= 60_000) {
      lastRetryNoiseAt = now;
      logger.warn({ code: 400 }, 'Exceção transitória de retry de sessão Signal (suprimida por 60s)');
    }
    return;
  }
  logger.fatal({ err: error }, 'Uncaught exception no ZUMY; a encerrar para reiniciar');
  if (shuttingDown) return;
  shuttingDown = true;
  setTimeout(() => process.exit(1), 500).unref();
});

const ownerPath = join(folder, 'zumy-dono.json');
const defaultOwner = {
  name: process.env.OWNER_NAME || ownerName,
  number: String(process.env.OWNER_NUMBER || ownerNumber).replace(/\D/g, ''),
  lid: process.env.OWNER_LID || '',
};

function validateOwner(value) {
  if (
    typeof value?.name !== 'string' ||
    typeof value.number !== 'string' ||
    (value.lid !== undefined && typeof value.lid !== 'string')
  ) {
    return;
  }
  const owner = {
    name: value.name.replace(/[\r\n*]/g, ' ').trim(),
    number: value.number.trim().replace(/[+ .()-]/g, ''),
    lid: (value.lid || '').trim(),
  };
  if (
    owner.name.length < 1 ||
    owner.name.length > 60 ||
    !/^\d{10,15}$/.test(owner.number) ||
    (owner.lid && !/^\d+@lid$/.test(owner.lid))
  ) {
    return;
  }
  return owner;
}

let ownerSaved;
try {
  const parsedOwner = JSON.parse(readFileSync(ownerPath, 'utf8'));
  ownerSaved = validateOwner(parsedOwner);
  if (!ownerSaved) {
    logger.warn('O cadastro do dono guardado no disco é inválido; a usar o padrão.');
  }
} catch (error) {
  if (error.code !== 'ENOENT') {
    logger.warn({ err: error }, 'Falha ao ler zumy-dono.json; a usar cadastro padrão.');
  }
}

const authPointer = join(folder, 'zumy-auth-active');
function activeAuthFolder() {
  try {
    const name = readFileSync(authPointer, 'utf8').trim();
    if (!/^whatsapp-[a-zA-Z0-9]{6}$/.test(name)) throw new Error('Pasta de sessão inválida.');
    return join(folder, name);
  } catch (error) {
    if (error.code === 'ENOENT') return folder;
    throw error;
  }
}

function prepareNewAuthFolder() {
  const dirPath = mkdtempSync(join(folder, 'whatsapp-'));
  const name = basename(dirPath);
  writeFileSync(authPointer + '.tmp', name, { mode: 0o600 });
  renameSync(authPointer + '.tmp', authPointer);
}

const adminToken = process.env.ADMIN_TOKEN;
let status = 'iniciando';
let sock = null;
let qr = null;
let attempt = 0;
let paused = false;
let reconnectTimer;
let pairingInProgress = false;
let connecting = false;
let connectEpoch = 0;

const discloudPairingInput = process.env.DISCLOUD_PAIR_NUMBER || '';
const discloudPairingNumber = discloudPairingInput.replace(/\D/g, '');
const discloudPairingEnabled = /^55\d{10,11}$/.test(discloudPairingNumber);
let discloudPairingRequested = false;
let discloudPairingReset = false;

if (discloudPairingInput && !discloudPairingEnabled) {
  logger.warn('DISCLOUD_PAIR_NUMBER inválido. Informa 55 + DDD + número da conta do WhatsApp.');
}

function unwrapMediaMessage(msg) {
  let inner = msg?.message;
  while (inner) {
    const next =
      inner.ephemeralMessage?.message ||
      inner.documentWithCaptionMessage?.message ||
      inner.viewOnceMessage?.message ||
      inner.viewOnceMessageV2?.message ||
      inner.viewOnceMessageV2Extension?.message;
    if (!next) break;
    inner = next;
  }
  return inner ? { ...msg, message: inner } : msg;
}

async function callGeminiZumy(promptText, instruction) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;

  const model = (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim();
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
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
      logger.warn({ status: res.status, message: data?.error?.message || 'erro' }, '[ZUMY GEMINI]');
      return null;
    }

    const answer = (data?.candidates?.[0]?.content?.parts || [])
      .map((part) => part.text || '')
      .join('')
      .trim();

    return answer ? answer.slice(0, 4000) : null;
  } catch (err) {
    logger.warn({ err: err?.message || err }, '[ZUMY GEMINI FETCH]');
    return null;
  }
}

async function callGroqZumy(promptText, instruction) {
  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  if (!groqKey) return null;

  const model = (process.env.GROQ_MODEL || 'llama-3.3-70b-versatile').trim();
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${groqKey}`,
      },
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
      logger.warn({ status: res.status, message: data?.error?.message || 'erro' }, '[ZUMY GROQ]');
      return null;
    }

    const answer = data?.choices?.[0]?.message?.content?.trim();
    return answer ? answer.slice(0, 4000) : null;
  } catch (err) {
    logger.warn({ err: err?.message || err }, '[ZUMY GROQ FETCH]');
    return null;
  }
}

async function askZumyAI(
  promptText,
  instruction = 'Você é a Zumy, assistente amigável de grupos de namoro e amizade no WhatsApp. Responda em português brasileiro, curto e natural.'
) {
  const text = String(promptText || '').trim();
  if (!text) return null;

  const preferGroq = (process.env.AI_PROVIDER || '').trim().toLowerCase() === 'groq';
  if (preferGroq) {
    return (await callGroqZumy(text, instruction)) || (await callGeminiZumy(text, instruction));
  }

  return (await callGeminiZumy(text, instruction)) || (await callGroqZumy(text, instruction));
}

const limpeza = new Map();
const limpando = new Set();
const janelaLimpeza = 24 * 60 * 60_000;

function registraParaLimpeza(msg, now) {
  const { remoteJid, id, participant } = msg.key || {};
  const sentAt = Number(msg.messageTimestamp) * 1000;
  if (!remoteJid || !id || !participant || !Number.isFinite(sentAt) || sentAt > now + 10_000 || now - sentAt > janelaLimpeza) {
    return;
  }
  if (
    !msg.message ||
    msg.message.protocolMessage ||
    msg.message.reactionMessage ||
    (msg.message.senderKeyDistributionMessage && Object.keys(msg.message).length === 1)
  ) {
    return;
  }
  let recent = limpeza.get(remoteJid);
  if (!recent) {
    if (limpeza.size >= 150) limpeza.delete(limpeza.keys().next().value);
    recent = new Map();
    limpeza.set(remoteJid, recent);
  }
  if (recent.size >= 100) recent.delete(recent.keys().next().value);
  recent.set(id, { at: sentAt, key: msg.key });
}

async function limparRecentes(socket, jid, comando) {
  if (limpando.has(jid)) return { busy: true };
  const recent = limpeza.get(jid);
  if (!recent) return { sent: 0, failed: 0 };
  const entries = [...recent.entries()].filter(([id, item]) => id !== comando && Date.now() - item.at <= janelaLimpeza);
  let sent = 0;
  let failed = 0;
  limpando.add(jid);
  try {
    for (const [id, item] of entries) {
      if (socket !== sock || status !== 'conectado') {
        failed += entries.length - sent - failed;
        break;
      }
      try {
        await socket.sendMessage(jid, { delete: item.key });
        recent.delete(id);
        sent++;
      } catch {
        failed++;
      }
    }
    return { sent, failed };
  } finally {
    limpando.delete(jid);
  }
}

const handleGroup = createGroupHandler({
  folder,
  logger,
  env: process.env,
  getOwner: () => ownerSaved || defaultOwner,
  askAI: askZumyAI,
  downloadMedia: msg =>
    downloadMediaMessage(unwrapMediaMessage(msg), 'buffer', {}, {
      logger: sock?.logger || baileysLogger,
      reuploadRequest: async (m) => {
        if (typeof sock?.updateMediaMessage === 'function') {
          return sock.updateMediaMessage(m);
        }
        return m;
      },
    }),
  restart: () => {
    if (shuttingDown) return;
    shuttingDown = true;
    setTimeout(() => process.exit(1), 250).unref();
  },
  activate: () => {
    paused = false;
  },
  bulkDelete: limparRecentes,
});

const protect = (req, res, next) => {
  if (!adminToken) {
    return res.status(503).json({ error: 'Configura ADMIN_TOKEN nas variáveis da aplicação na Discloud' });
  }
  if (req.get('authorization') !== `Bearer ${adminToken}`) {
    return res.status(401).json({ error: 'Token incorreto. Usa o ADMIN_TOKEN do serviço ZUMY.' });
  }
  next();
};

app.get('/', (_req, res) =>
  res.type('html').send(
    `<html lang="pt-pt"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ZUMY</title><body style="font:18px system-ui;background:#101a28;color:white;padding:24px"><h1>🤖 ZUMY</h1><p>Estado público: <b>${status}</b></p><p>Usa /health para conferir a ligação. <a href="/parear" style="color:#8af0bb">Abrir painel de autenticação e configuração</a>.</p></body></html>`
  )
);

app.get('/parear', (_req, res) => {
  const nonce = randomBytes(18).toString('base64');
  res.set({
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      "default-src 'none'; script-src 'nonce-" +
      nonce +
      "'; style-src 'nonce-" +
      nonce +
      "'; connect-src 'self'; img-src data:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
    'Referrer-Policy': 'no-referrer',
  });
  res.type('html').send(`<!doctype html>
<html lang="pt-PT">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Emparelhar ZUMY</title>
<style nonce="${nonce}">
  * { box-sizing: border-box; }
  body { font: 16px/1.5 system-ui, sans-serif; margin: 0; padding: 24px; background: #101a28; color: #fff; }
  main { max-width: 32rem; margin: 4vh auto; }
  label, input, button, select, textarea { display: block; width: 100%; }
  input, button, select, textarea { margin: 6px 0 16px; padding: 12px; border-radius: 8px; font: inherit; }
  input, select, textarea { border: 1px solid #91a8be; }
  button { background: #8af0bb; color: #10241d; border: 0; font-weight: 650; }
  button:disabled { opacity: .65; }
  section { border-top: 1px solid #38516b; margin-top: 20px; padding-top: 12px; }
  a { color: #a0deff; }
  #qr { display: block; width: min(100%, 300px); margin: 16px auto; }
  #qr[hidden] { display: none; }
  #code { font: bold 1.5rem ui-monospace, monospace; letter-spacing: .15em; overflow-wrap: anywhere; }
</style>
<main>
  <h1>Painel do ZUMY</h1>
  <p>Usa o token de administração para associar o WhatsApp, registar o dono e sincronizar os grupos.</p>
  <form id="pair" autocomplete="off">
    <label for="number">Número do bot com código do país</label>
    <input id="number" type="tel" inputmode="tel" placeholder="55 + DDD + número" required maxlength="25">
    <label for="token">Token de administração da Discloud (ADMIN_TOKEN)</label>
    <input id="token" type="password" required autocomplete="off">
    <button type="submit">Gerar código</button>
    <button type="button" id="show-qr">Mostrar QR Code</button>
    <button type="button" id="reset">Preparar nova sessão</button>
  </form>
  <p id="result" role="status"></p>
  <p id="code"></p>
  <img id="qr" alt="QR Code de emparelhamento" hidden>
  <p>No WhatsApp do bot, abre <strong>Dispositivos associados → Associar dispositivo → Associar com número de telefone</strong>.</p>
  <a href="/health">Ver estado do bot</a>
  <section>
    <h2>Dono do bot</h2>
    <button type="button" id="settings-load">Carregar registo</button>
    <form id="owner" autocomplete="off">
      <label for="owner-name">Nome do responsável</label>
      <input id="owner-name" required maxlength="60">
      <label for="owner-number">Número do dono com DDI e DDD</label>
      <input id="owner-number" type="tel" required maxlength="25">
      <label for="owner-lid">LID do dono, se disponível pelo !meuid</label>
      <input id="owner-lid" placeholder="Opcional" maxlength="40">
      <button>Guardar dono</button>
    </form>
    <p id="owner-result" role="status"></p>
  </section>
  <section>
    <h2>Configuração dos grupos</h2>
    <button type="button" id="settings-groups">Sincronizar grupos</button>
    <form id="group">
      <label for="group-id">Grupo do WhatsApp</label>
      <select id="group-id" required><option value="">Sincroniza para selecionar</option></select>
      <fieldset id="group-fields" disabled>
        <legend>Configuração do grupo selecionado</legend>
        <label for="group-name">Apelido da Zumy</label>
        <input id="group-name" maxlength="32">
        <label for="group-greet">Modo de boas-vindas e saída</label>
        <select id="group-greet"><option value="off">Desligado</option><option value="one">Legenda 1</option><option value="two">Legenda 2</option></select>
        <label for="group-welcome">Boas-vindas 1</label>
        <textarea id="group-welcome" maxlength="500" placeholder="Bem-vindo, {usuario}!"></textarea>
        <label for="group-goodbye">Saída 1</label>
        <textarea id="group-goodbye" maxlength="500" placeholder="Até logo, {usuario}!"></textarea>
        <label for="group-welcome2">Boas-vindas 2</label>
        <textarea id="group-welcome2" maxlength="500"></textarea>
        <label for="group-goodbye2">Saída 2</label>
        <textarea id="group-goodbye2" maxlength="500"></textarea>
        <button>Guardar grupo</button>
      </fieldset>
    </form>
    <p id="group-result" role="status"></p>
  </section>
</main>
<script nonce="${nonce}">
  const form = document.getElementById('pair');
  const token = document.getElementById('token');
  const number = document.getElementById('number');
  const result = document.getElementById('result');
  const code = document.getElementById('code');
  const qrImage = document.getElementById('qr');
  const buttons = Array.from(form.querySelectorAll('button'));
  async function pair(action) {
    if (buttons[0].disabled) return;
    if (!token.value.trim()) {
      result.textContent = 'Informa o ADMIN_TOKEN da Discloud.';
      token.focus();
      return;
    }
    buttons.forEach(button => button.disabled = true);
    qrImage.hidden = true;
    qrImage.removeAttribute('src');
    code.textContent = '';
    result.textContent = 'Aguarda…';
    const authorization = 'Bearer ' + token.value.trim();
    try {
      const options = { headers: { Authorization: authorization }, cache: 'no-store' };
      if (action !== 'qr-image') {
        options.method = 'POST';
        options.headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify({ number: number.value });
      }
      const response = await fetch('/admin/' + action, options);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível concluir o pedido.');
      if (action === 'qr-image') {
        qrImage.src = data.image;
        qrImage.hidden = false;
        result.textContent = 'Lê o QR Code em Dispositivos associados. Se expirar, toca em Mostrar QR Code novamente.';
      } else if (action === 'pair-reset') {
        result.textContent = 'Nova sessão em preparação. Aguarda alguns segundos e tenta Mostrar QR Code ou Gerar código.';
      } else {
        code.textContent = data.code;
        result.textContent = 'Introduz este código no WhatsApp do bot.';
      }
    } catch (error) {
      result.textContent = error.message === 'Failed to fetch'
        ? 'Falha ao aceder ao serviço. Tenta novamente.'
        : error.message;
    } finally {
      buttons.forEach(button => button.disabled = false);
    }
  }
  form.addEventListener('submit', event => { event.preventDefault(); void pair('pair'); });
  document.getElementById('show-qr').addEventListener('click', () => void pair('qr-image'));
  document.getElementById('reset').addEventListener('click', () => void pair('pair-reset'));
  const el = id => document.getElementById(id);
  async function admin(path, body) {
    if (!token.value.trim()) throw new Error('Informa o ADMIN_TOKEN da Discloud.');
    const headers = { Authorization: 'Bearer ' + token.value.trim() };
    const options = { headers, cache: 'no-store' };
    if (body !== undefined) {
      options.method = 'POST';
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const response = await fetch('/admin/' + path, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Não foi possível concluir.');
    return data;
  }
  async function executar(statusId, action) {
    const aviso = el(statusId);
    aviso.textContent = 'Aguarda…';
    try { aviso.textContent = await action(); }
    catch (error) { aviso.textContent = error.message; }
  }
  el('settings-load').addEventListener('click', () => void executar('owner-result', async () => {
    const dono = await admin('owner');
    el('owner-name').value = dono.name;
    el('owner-number').value = dono.number;
    el('owner-lid').value = dono.lid || '';
    return 'Registo carregado.';
  }));
  el('owner').addEventListener('submit', event => {
    event.preventDefault();
    void executar('owner-result', async () => {
      await admin('owner', { name: el('owner-name').value, number: el('owner-number').value, lid: el('owner-lid').value });
      return 'Dono guardado. Testa !dono e !reiniciar no grupo.';
    });
  });
  const fields = {
    nickname: 'group-name', welcomeText: 'group-welcome', goodbyeText: 'group-goodbye',
    welcomeText2: 'group-welcome2', goodbyeText2: 'group-goodbye2', mode: 'group-greet'
  };
  let groupSelection = 0;
  el('settings-groups').addEventListener('click', () => void executar('group-result', async () => {
    const { groups } = await admin('groups');
    groupSelection++;
    el('group-fields').disabled = true;
    const first = document.createElement('option');
    first.value = '';
    first.textContent = 'Seleciona um grupo';
    el('group-id').replaceChildren(first);
    for (const group of groups) {
      const option = document.createElement('option');
      option.value = group.id;
      option.textContent = group.name;
      el('group-id').append(option);
    }
    return groups.length ? 'Grupos sincronizados. Seleciona um grupo.' : 'O bot não participa em grupos.';
  }));
  el('group-id').addEventListener('change', () => {
    const selection = ++groupSelection;
    const jid = el('group-id').value;
    el('group-fields').disabled = true;
    if (!jid) return;
    void executar('group-result', async () => {
      const values = await admin('group?jid=' + encodeURIComponent(jid));
      if (selection !== groupSelection) return '';
      for (const [key, id] of Object.entries(fields)) el(id).value = values[key] || '';
      el('group-fields').disabled = false;
      return 'Configuração carregada.';
    });
  });
  el('group').addEventListener('submit', event => {
    event.preventDefault();
    const jid = el('group-id').value;
    const values = Object.fromEntries(Object.entries(fields).map(([key, id]) => [key, el(id).value]));
    void executar('group-result', async () => {
      await admin('group', { jid, ...values });
      return 'Configuração do grupo guardada. O bot já pode usá-la.';
    });
  });
</script>
</html>`);
});

app.get('/health', (_req, res) =>
  res.json({ ok: true, status, funcoes: paused ? 'pausadas' : 'ativas', prefixo: prefix, revisao: 'agenda-v14' })
);

app.get('/admin/owner', protect, (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(ownerSaved || defaultOwner);
});

app.post('/admin/owner', protect, (req, res) => {
  res.set('Cache-Control', 'no-store');
  const candidate = validateOwner(req.body);
  if (!candidate) {
    return res
      .status(400)
      .json({ error: 'Usa um nome até 60 caracteres, número com DDI e DDD e, se indicado, LID no formato 12345@lid.' });
  }
  const previous = ownerSaved || defaultOwner;
  if (candidate.number !== previous.number && candidate.lid && candidate.lid === previous.lid) {
    return res
      .status(400)
      .json({ error: 'Ao alterar o número do dono, indica o LID da nova conta ou deixa o campo vazio.' });
  }
  try {
    writeFileSync(ownerPath + '.tmp', JSON.stringify(candidate), { mode: 0o600 });
    renameSync(ownerPath + '.tmp', ownerPath);
    ownerSaved = candidate;
    return res.json({ saved: true });
  } catch (error) {
    logger.error({ code: error.code }, 'Falha ao guardar dono');
    return res.status(500).json({ error: 'Não consegui gravar o dono. Confirma SESSION_DIR na Discloud.' });
  }
});

const groupFields = { nickname: 32, welcomeText: 500, goodbyeText: 500, welcomeText2: 500, goodbyeText2: 500 };
const groupId = /^\d+(?:-\d+)?@g\.us$/;

async function connectedGroups(res, operation) {
  res.set('Cache-Control', 'no-store');
  const current = sock;
  if (status !== 'conectado' || !current) {
    return res.status(409).json({ error: 'Liga o WhatsApp para sincronizar os grupos.' });
  }
  try {
    const groups = await current.groupFetchAllParticipating();
    if (current !== sock || status !== 'conectado') {
      return res.status(409).json({ error: 'A ligação mudou. Sincroniza novamente.' });
    }
    return operation(groups);
  } catch (error) {
    logger.warn({ code: error.code }, 'Falha no painel de grupos');
    return res.status(502).json({ error: 'Não consegui sincronizar os grupos. Confirma a ligação e os registos da Discloud.' });
  }
}

function groupSettings(jid) {
  const saved = handleGroup.groupSettings(jid);
  return {
    ...Object.fromEntries(Object.keys(groupFields).map(key => [key, saved[key] || ''])),
    mode: saved.bemvindo2 ? 'two' : saved.bemvindo ? 'one' : 'off',
  };
}

app.get('/admin/groups', protect, (_req, res) =>
  connectedGroups(res, groups =>
    res.json({
      groups: Object.values(groups)
        .filter(group => groupId.test(group.id || ''))
        .map(group => ({ id: group.id, name: group.subject || group.id })),
    })
  )
);

app.get('/admin/group', protect, (req, res) =>
  connectedGroups(res, groups => {
    const jid = req.query.jid;
    if (typeof jid !== 'string' || !groupId.test(jid) || !Object.hasOwn(groups, jid)) {
      return res.status(404).json({ error: 'O WhatsApp ligado não participa nesse grupo.' });
    }
    return res.json(groupSettings(jid));
  })
);

app.post('/admin/group', protect, (req, res) =>
  connectedGroups(res, groups => {
    const { jid, mode } = req.body || {};
    if (typeof jid !== 'string' || !groupId.test(jid) || !Object.hasOwn(groups, jid)) {
      return res.status(404).json({ error: 'O WhatsApp ligado não participa nesse grupo.' });
    }
    const fields = Object.entries(groupFields);
    if (
      !['off', 'one', 'two'].includes(mode) ||
      fields.some(([key, length]) => typeof req.body[key] !== 'string' || req.body[key].length > length)
    ) {
      return res.status(400).json({ error: 'Revê os campos. Apelido: até 32 caracteres. Legendas: até 500.' });
    }
    const changes = Object.fromEntries(fields.map(([key]) => [key, req.body[key].trim()]));
    try {
      handleGroup.saveGroupSettings(jid, { ...changes, bemvindo: mode === 'one', bemvindo2: mode === 'two' });
      return res.json(groupSettings(jid));
    } catch (error) {
      logger.error({ code: error.code }, 'Falha ao guardar configuração do grupo');
      return res.status(500).json({ error: 'Não consegui gravar o grupo. Confirma SESSION_DIR na Discloud.' });
    }
  })
);

app.get('/admin/status', protect, (_req, res) => res.json({ status, paused, qrDisponivel: !!qr }));
app.post('/admin/pause', protect, (req, res) => {
  if (typeof req.body?.paused !== 'boolean') return res.status(400).json({ error: 'Indica paused como true ou false' });
  paused = req.body.paused;
  res.json({ paused });
});
app.get('/admin/qr', protect, (_req, res) => res.json({ qr: qr || null }));

function pairingProblem() {
  if (status === 'conectado') return 'O ZUMY já está ligado ao WhatsApp.';
  if (status === 'sessao_expirada' || status === 'conexao_substituida') {
    return 'A sessão está encerrada. Toca em Preparar nova sessão.';
  }
  if (!sock || !qr || status !== 'aguardando_pareamento') {
    return 'O WhatsApp ainda está a preparar o emparelhamento. Aguarda alguns segundos.';
  }
}

app.get('/admin/qr-image', protect, async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const problema = pairingProblem();
  if (problema) return res.status(409).json({ error: problema });
  try {
    const image = await QRCode.toDataURL(qr, { width: 300, margin: 3 });
    return res.json({ image });
  } catch {
    return res.status(500).json({ error: 'Não foi possível desenhar o QR Code. Tenta Gerar código.' });
  }
});

app.post('/admin/pair', protect, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const number = String(req.body?.number || '').replace(/\D/g, '');
  if (!/^55\d{10,11}$/.test(number)) return res.status(400).json({ error: 'Informa 55 + DDD + número do bot.' });
  const problema = pairingProblem();
  if (problema) return res.status(409).json({ error: problema });
  if (pairingInProgress) return res.status(409).json({ error: 'Já existe um pedido de código em curso.' });
  pairingInProgress = true;
  const current = sock;
  try {
    const code = await current.requestPairingCode(number);
    if (sock !== current && status !== 'conectado') {
      return res.status(409).json({ error: 'A ligação mudou durante o pedido. Aguarda e tenta novamente.' });
    }
    return res.json({ code });
  } catch (error) {
    const code = error.output?.statusCode || error.code;
    logger.warn({ code, name: error.name }, 'Falha ao gerar código de emparelhamento');
    const hint = code ? ' Código do erro: ' + code + '.' : '';
    return res.status(502).json({ error: 'O WhatsApp não gerou o código. Tenta Mostrar QR Code.' + hint });
  } finally {
    pairingInProgress = false;
  }
});

app.post('/admin/pair-reset', protect, (_req, res) => {
  res.set('Cache-Control', 'no-store');
  if (status === 'conectado') {
    return res.status(409).json({ error: 'O WhatsApp já está ligado. A sessão ativa foi preservada.' });
  }
  if (pairingInProgress || !['sessao_expirada', 'conexao_substituida', 'aguardando_pareamento'].includes(status)) {
    return res.status(409).json({ error: 'Aguarda que a tentativa atual termine antes de preparar uma nova sessão.' });
  }
  try {
    prepareNewAuthFolder();
    connectEpoch++;
    connecting = false;
    const current = sock;
    sock = null;
    qr = null;
    status = 'preparando_pareamento';
    attempt = 0;
    discloudPairingRequested = false;
    discloudPairingReset = false;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    scheduleReconnect();
    try {
      current?.end(new Error('Nova sessão solicitada'));
    } catch (error) {
      logger.warn({ name: error.name }, 'Falha ao fechar socket anterior');
    }
    return res.status(202).json({ status });
  } catch (error) {
    logger.error({ name: error.name, code: error.code }, 'Falha ao preparar nova sessão');
    return res.status(500).json({ error: 'Não foi possível preparar a sessão. Confirma SESSION_DIR e os registos da Discloud.' });
  }
});

const server = app.listen(port, '0.0.0.0', () => logger.info({ port }, 'ZUMY HTTP iniciado'));

function scheduleReconnect() {
  if (shuttingDown || reconnectTimer) return;
  const exp = Math.min(attempt, 4);
  attempt = Math.min(attempt + 1, 6);
  const delay = Math.min(30000, 2000 * 2 ** exp);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    if (!shuttingDown && !connecting && !sock && status !== 'conectado') void startConnection();
  }, delay);
}

async function startConnection() {
  if (shuttingDown || connecting) return;
  connecting = true;
  try {
    await connect();
  } catch (error) {
    if (!shuttingDown) {
      status = 'aguardando_reconexao';
      logger.error({ err: error }, 'Falha ao iniciar ligação WhatsApp');
      scheduleReconnect();
    }
  } finally {
    connecting = false;
  }
}

async function requestDiscloudPairing(current, epoch) {
  if (!discloudPairingEnabled || discloudPairingRequested || pairingInProgress) return;
  discloudPairingRequested = true;
  pairingInProgress = true;
  try {
    const code = await current.requestPairingCode(discloudPairingNumber);
    if (epoch === connectEpoch && current === sock && status === 'aguardando_pareamento') {
      logger.warn({ codigoPareamento: code }, 'Usa este código temporário em Dispositivos associados no WhatsApp');
    }
  } catch (error) {
    logger.warn(
      { code: error.output?.statusCode || error.code },
      'Falha ao gerar código. Reinicia a aplicação para tentar novamente.'
    );
  } finally {
    pairingInProgress = false;
  }
}

async function connect() {
  const epoch = ++connectEpoch;
  status = 'conectando';
  const { state, saveCreds } = await useMultiFileAuthState(activeAuthFolder());
  if (epoch !== connectEpoch || shuttingDown) return;

  let version;
  try {
    const result = await fetchLatestWaWebVersion?.({ timeout: 8000 });
    if (
      result?.isLatest &&
      Array.isArray(result.version) &&
      result.version.length === 3 &&
      result.version.every(Number.isSafeInteger)
    ) {
      version = result.version;
    }
  } catch {
    logger.warn('Não foi possível consultar a versão atual do WhatsApp Web');
  }
  if (epoch !== connectEpoch || shuttingDown) return;

  logger.info({ version: version?.join('.') ?? 'padrão do Baileys' }, 'Versão WhatsApp Web da ZUMY');

  const current = makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    logger: baileysLogger,
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });
  if (epoch !== connectEpoch || shuttingDown) {
    try {
      current.end(new Error('Ligação obsoleta'));
    } catch {}
    return;
  }
  sock = current;

  const connectWatchdog = setTimeout(() => {
    if (epoch !== connectEpoch || current !== sock || status !== 'conectando' || shuttingDown) return;
    logger.warn('A ligação demorou mais de 75 segundos; a tentar novamente com a sessão guardada');
    sock = null;
    qr = null;
    status = 'aguardando_reconexao';
    scheduleReconnect();
    try {
      current.end(new Error('Tempo limite para ligação'));
    } catch (error) {
      logger.warn({ name: error.name }, 'Falha ao fechar ligação bloqueada');
    }
  }, 75000);
  connectWatchdog.unref();

  const processed = new Map();
  let connectedAt = 0;

  current.ev.on('creds.update', () => {
    Promise.resolve(saveCreds()).catch(error => logger.error({ err: error }, 'Falha ao guardar sessão WhatsApp'));
  });

  current.ev.on('connection.update', ({ connection, lastDisconnect, qr: nextQr }) => {
    if (epoch !== connectEpoch || current !== sock) return;
    if (nextQr || connection === 'open' || connection === 'close') clearTimeout(connectWatchdog);
    if (nextQr) {
      status = 'aguardando_pareamento';
      qr = nextQr;
      logger.info('QR de emparelhamento disponível');
      void requestDiscloudPairing(current, epoch);
    }
    if (connection === 'open') {
      connectedAt = Date.now();
      status = 'conectado';
      qr = null;
      attempt = 0;
      logger.info('ZUMY WhatsApp ligado');
    }
    if (connection === 'close') {
      sock = null;
      qr = null;
      const code = lastDisconnect?.error?.output?.statusCode;
      logger.warn({ code }, 'Ligação WhatsApp encerrada');
      if (shuttingDown) return;
      if (code === DisconnectReason.loggedOut) {
        status = 'sessao_expirada';
        if (discloudPairingEnabled && !discloudPairingRequested && !discloudPairingReset) {
          discloudPairingReset = true;
          try {
            prepareNewAuthFolder();
            status = 'preparando_pareamento';
            attempt = 0;
            scheduleReconnect();
          } catch (error) {
            logger.error({ code: error.code }, 'Não foi possível criar uma sessão nova. Confirma SESSION_DIR.');
          }
          return;
        }
        logger.warn('Sessão WhatsApp encerrada. Configura DISCLOUD_PAIR_NUMBER na Discloud e reinicia para emparelhar.');
        return;
      }
      if (code === DisconnectReason.connectionReplaced) {
        status = 'conexao_substituida';
        logger.warn('Ligação substituída. Confirma se a sessão está aberta noutra instância.');
        return;
      }
      status = 'aguardando_reconexao';
      scheduleReconnect();
    }
  });

  current.ev.on('group-participants.update', event => {
    if (paused || epoch !== connectEpoch || current !== sock) return;
    handleGroup
      .onParticipantsUpdate(current, event)
      .catch(error => logger.warn({ err: error }, 'Falha na mensagem de boas-vindas'));
  });

  function commandText(message) {
    while (message?.ephemeralMessage?.message || message?.documentWithCaptionMessage?.message) {
      message = message.ephemeralMessage?.message || message.documentWithCaptionMessage.message;
    }
    return (
      message?.conversation ||
      message?.extendedTextMessage?.text ||
      message?.imageMessage?.caption ||
      message?.videoMessage?.caption ||
      message?.documentMessage?.caption ||
      ''
    ).trim();
  }

  current.ev.on('messages.upsert', async ({ messages, type }) => {
    if (epoch !== connectEpoch || current !== sock || !['notify', 'append'].includes(type)) return;
    const now = Date.now();
    for (const [key, receivedAt] of processed) {
      if (now - receivedAt <= 120_000) break;
      processed.delete(key);
    }
    for (const msg of messages || []) {
      if (epoch !== connectEpoch || current !== sock) break;
      const { remoteJid, remoteJidAlt, id, fromMe } = msg?.key || {};
      if (!msg?.message || !remoteJid) continue;
      const text = commandText(msg.message);
      const group = remoteJid.endsWith('@g.us');
      const identityRequest =
        !group &&
        type === 'notify' &&
        !fromMe &&
        /^\d+(?::\d+)?@(lid|s\.whatsapp\.net|c\.us)$/.test(remoteJid) &&
        text.toLowerCase() === prefix + 'meuid';
      const pingDirect =
        !group &&
        type === 'notify' &&
        !fromMe &&
        text.toLowerCase() === prefix + 'ping';
      if (!group && !identityRequest && !pingDirect) continue;
      const control = group && new RegExp('^' + prefix + 'ativar(?:\\s+bot)?$', 'i').test(text);
      if (paused && !control) continue;
      const isCommand = text.startsWith(prefix) || /^zoom(?:$|[\s,:])/i.test(text);
      const hasTrigger = isCommand || chamouZumy(text);
      const sentAt = Number(msg.messageTimestamp) * 1000;
      if (type === 'append') {
        if (!Number.isFinite(sentAt) || now - sentAt > 30_000) continue;
      }
      if (fromMe && hasTrigger) {
        if (
          !connectedAt ||
          !Number.isFinite(sentAt) ||
          sentAt < connectedAt - 5_000 ||
          sentAt > now + 30_000
        ) {
          continue;
        }
      }
      const key = id && remoteJid + ':' + id;
      if (key && processed.has(key)) continue;
      if (key) {
        if (processed.size >= 2048) processed.delete(processed.keys().next().value);
        processed.set(key, now);
      }
      if (group && type === 'notify' && !fromMe) registraParaLimpeza(msg, now);
      if (isCommand) logger.info({ type, fromMe: Boolean(fromMe) }, 'Comando recebido do WhatsApp');
      try {
        if (identityRequest) {
          await current.sendMessage(remoteJid, { text: identidadePrivada([remoteJid, remoteJidAlt]) });
        } else if (pingDirect) {
          await current.sendMessage(remoteJid, { text: 'pong' }, { quoted: msg });
        } else {
          await handleGroup(current, msg);
        }
      } catch (error) {
        logger.error({ err: error }, 'Erro ao processar mensagem de grupo');
        if (isCommand) {
          await current
            .sendMessage(remoteJid, { text: 'Não consegui concluir o comando agora.' }, { quoted: msg })
            .catch(err => logger.warn({ err }, 'Falha ao informar erro do comando'));
        }
      }
    }
  });
}

let communityRunning = false;
let communityBackoffUntil = 0;
let communityFailStreak = 0;
const communityTimer = setInterval(async () => {
  if (shuttingDown || communityRunning || paused || status !== 'conectado' || !sock?.user) return;
  if (Date.now() < communityBackoffUntil) return;
  communityRunning = true;
  try {
    await handleGroup.tick(sock);
    communityBackoffUntil = 0;
    communityFailStreak = 0;
  } catch (error) {
    communityFailStreak = Math.min(communityFailStreak + 1, 4);
    const cooldownMs = Math.min(60 * 60_000, 5 * 60_000 * 2 ** (communityFailStreak - 1));
    communityBackoffUntil = Date.now() + cooldownMs;
    logger.warn(
      {
        name: error.name,
        code: error.code,
        streak: communityFailStreak,
        cooldownMin: Math.round(cooldownMs / 60_000),
        motivo: String(error.message || '').slice(0, 250),
      },
      'Falha ao rodar os automáticos; pausa temporária progressiva'
    );
  } finally {
    communityRunning = false;
  }
}, 60_000);
communityTimer.unref();

let agendaRunning = false;
const agendaTimer = setInterval(async () => {
  if (shuttingDown || agendaRunning || paused || status !== 'conectado' || !sock?.user) return;
  agendaRunning = true;
  try {
    await handleGroup.runAgenda(sock);
  } catch (error) {
    logger.warn({ name: error.name }, 'Falha ao verificar a agenda dos grupos');
  } finally {
    agendaRunning = false;
  }
}, 20000);
agendaTimer.unref();

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Encerrando ZUMY com segurança');
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  clearInterval(communityTimer);
  clearInterval(agendaTimer);
  try {
    sock?.end(new Error(`Encerrado por ${signal}`));
  } catch {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

void startConnection();
