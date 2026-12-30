export function createIntegrations({ downloadMedia, logger = console, env = process.env } = {}) {
  void downloadMedia;

  const apiKey = String(
    env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.GEMINI_KEY || ''
  ).trim();
  const model = String(env.GEMINI_MODEL || 'gemini-2.5-flash').trim();

  async function askGemini(prompt) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`HTTP ${response.status}: ${detail.slice(0, 200)}`);
    }
    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts
      ?.map(part => part?.text || '')
      .join('')
      .trim();
    if (!text) throw new Error('Resposta vazia do Gemini');
    return text;
  }

  async function ia({ arg, reply }) {
    const prompt = String(arg || '').trim();
    if (!prompt) {
      return reply('Usa !ia <pergunta> para falar com a Zumy.');
    }
    if (!apiKey) {
      logger.warn('GEMINI_API_KEY AQ.Ab8RN6JKjTsd3LzhDoS2n_ILU0-JEayx9A0hXQNvjfQKpJdJ0Q');
      return reply('IA temporariamente sem chave configurada neste ambiente. Tenta novamente mais tarde.');
    }
    try {
      const answer = await askGemini(prompt);
      return reply(answer.slice(0, 3500));
    } catch (error) {
      logger.warn({ err: error?.message, model }, 'Falha ao consultar Gemini');
      return reply('Não consegui consultar a IA agora. Tenta novamente em instantes.');
    }
  }

  async function play({ arg, reply }) {
    const query = String(arg || '').trim();
    if (!query) {
      return reply('Usa !play <nome ou link> para procurar uma música.');
    }
    return reply('Módulo de mídia externo indisponível no momento para: ' + query);
  }

  const fallbackCommand = name => async ({ reply }) =>
    reply(`O comando !${name} está em manutenção no módulo de integrações.`);

  return new Proxy(
    { ia, play },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop !== 'string') return undefined;
        return fallbackCommand(prop);
      },
    }
  );
}
