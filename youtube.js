import { open } from 'node:fs/promises';
import { resolve } from 'node:path';

const videoId = /^[A-Za-z0-9_-]{11}$/;
const limite = 16 * 1024 * 1024;

function idDoLink(valor) {
  try {
    const url = new URL(valor);
    if (url.protocol !== 'https:') return;
    if (url.hostname === 'youtu.be') return url.pathname.split('/')[1];
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(url.hostname)) {
      if (url.pathname === '/watch') return url.searchParams.get('v');
      if (/^\/(shorts|live)\//.test(url.pathname)) return url.pathname.split('/')[2];
    }
  } catch {
    return;
  }
}

async function arquivoLocal(pasta, id, formato) {
  let arquivo;
  try {
    arquivo = await open(resolve(pasta, id + '.' + formato), 'r');
    const info = await arquivo.stat();
    if (!info.isFile()) return {invalido: true};
    const {size} = info;
    if (size > limite) return {grande: true};
    if (!size) return {invalido: true};
    const buffer = Buffer.alloc(size);
    let lidos = 0;
    while (lidos < size) {
      const {bytesRead} = await arquivo.read(buffer, lidos, size - lidos, lidos);
      if (!bytesRead) return {invalido: true};
      lidos += bytesRead;
    }
    return {buffer};
  } catch (erro) {
    if (erro.code === 'ENOENT') return {};
    throw erro;
  } finally {
    await arquivo?.close();
  }
}

export function criarPlay(env = process.env, consultar = fetch) {
  const chave = env.YOUTUBE_API_KEY?.trim();
  const pasta = env.YOUTUBE_MEDIA_DIR || 'dados/youtube';
  let ocupado = false;
  let proximaBusca = 0;

  return async function play(args, enviar, enviarMidia) {
    args = String(args ?? '').trim();
    const [primeira, ...resto] = args.split(/\s+/);
    const formato = ['mp3', 'mp4'].includes(primeira.toLowerCase()) ? primeira.toLowerCase() : undefined;
    const busca = formato ? resto.join(' ') : args;
    if (!busca || busca.length > 200) return enviar('Use !play nome do vídeo, !play mp3 nome do vídeo ou !play mp4 link do vídeo.');
    let id = idDoLink(busca);
    if (id && !videoId.test(id)) id = undefined;
    if (!id && /^https?:\/\//i.test(busca)) {
      return enviar('Envie um link HTTPS de um vídeo do YouTube.');
    }
    if (ocupado) return enviar('Já estou atendendo outro pedido do !play. Tente em instantes.');
    ocupado = true;
    try {
      let titulo;
      if (!id) {
        const linkBusca = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(busca);
        if (!chave) return enviar('Configure YOUTUBE_API_KEY para buscar pelo nome. Também dá para usar o link do vídeo.\n' + linkBusca);
        if (Date.now() < proximaBusca) return enviar('Aguarde alguns segundos ou envie o link do vídeo.\n' + linkBusca);
        proximaBusca = Date.now() + 10_000;
        const url = new URL('https://www.googleapis.com/youtube/v3/search');
        url.search = new URLSearchParams({part: 'snippet', type: 'video', maxResults: '1', q: busca});
        const resposta = await consultar(url, {headers: {'X-Goog-Api-Key': chave}, signal: AbortSignal.timeout(10_000)});
        if (!resposta.ok) {
          const dados = await resposta.json().catch(() => ({}));
          console.error('YouTube: HTTP %s, motivo %s', resposta.status, dados.error?.errors?.[0]?.reason ?? 'indisponível');
          return enviar('O YouTube não concluiu a busca automática.\n' + linkBusca);
        }
        const [video] = (await resposta.json()).items ?? [];
        id = video?.id?.videoId;
        if (!id || !videoId.test(id)) return enviar('Não encontrei um vídeo para esse pedido.\n' + linkBusca);
        titulo = video.snippet?.title;
      }
      const link = 'https://www.youtube.com/watch?v=' + id;
      if (!formato) return enviar(titulo ? titulo + '\n' + link : link);
      const nome = id + '.' + formato;
      let midia;
      try {
        midia = await arquivoLocal(pasta, id, formato);
      } catch (erro) {
        console.error('Falha no !play (leitura): %s, arquivo %s', erro.code ?? erro.name, nome);
        return enviar('Não consegui ler ' + nome + '. Confira as permissões e a pasta de mídia do bot.\n' + link);
      }
      if (midia.grande) return enviar('A cópia cadastrada excede o limite de 16 MB do bot.\n' + link);
      if (midia.invalido) return enviar('A cópia ' + nome + ' está vazia ou não é um arquivo válido.\n' + link);
      if (!midia.buffer) return enviar('Cópia não cadastrada: ' + nome + '.\n' + link);
      try {
        if (formato === 'mp3') return await enviarMidia({audio: midia.buffer, mimetype: 'audio/mpeg'});
        return await enviarMidia({video: midia.buffer, mimetype: 'video/mp4', caption: titulo ? titulo + '\n' + link : link});
      } catch (erro) {
        console.error('Falha no !play (envio): %s, arquivo %s', erro.code ?? erro.name, nome);
        return enviar('Li a cópia cadastrada, mas o WhatsApp não conseguiu enviá-la.\n' + link);
      }
    } catch (erro) {
      console.error('Falha no !play: %s', erro.code ?? erro.name);
      return enviar('Não consegui concluir o !play agora. Tente novamente em instantes.');
    } finally {
      ocupado = false;
    }
  };
}
