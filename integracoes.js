export function createIntegrations({ downloadMedia, logger = console, env = process.env } = {}) {
  void downloadMedia;
  void env;

  async function ia({ arg, reply }) {
    const prompt = String(arg || '').trim();
    if (!prompt) {
      return reply('Usa !ia <pergunta> para falar com a Zumy.');
    }
    logger.info({ promptLen: prompt.length }, 'Fallback de IA em integracoes.js');
    return reply('IA temporariamente sem chave configurada neste ambiente. Tenta novamente mais tarde.');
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
