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
    if (!info.isFile()) return {};
    const {size} = info;
    if (size > limite) return {grande: true};
    if (!size) return {};
    const buffer = Buffer.alloc(size);
    const {bytesRead} = await arquivo.read(buffer, 0, size, 0);
    return {buffer: buffer.subarray(0, bytesRead)};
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
    const [primeira, ...resto] = args.split(/\s+/);
    const formato = ['mp3', 'mp4'].includes(primeira.toLowerCase()) ? primeira.toLowerCase() : undefined;
    const busca = formato ? resto.join(' ') : args;
    if (!busca || busca.length > 200) return enviar('Use !play nome do vídeo, !play mp3 nome do vídeo ou !play mp4 link do vídeo.');
    let id = idDoLink(busca);
    if (id && !videoId.test(id)) id = undefined;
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
      const {buffer, grande} = await arquivoLocal(pasta, id, formato);
      if (grande) return enviar('A cópia cadastrada excede o limite de 16 MB do bot.\n' + link);
      if (!buffer?.length) return enviar('Ainda não há uma cópia ' + formato.toUpperCase() + ' cadastrada para este vídeo.\n' + link);
      if (formato === 'mp3') return await enviarMidia({audio: buffer, mimetype: 'audio/mpeg'});
      return await enviarMidia({video: buffer, mimetype: 'video/mp4', caption: titulo ? titulo + '\n' + link : link});
    } catch (erro) {
      console.error('Falha no !play: %s', erro.code ?? erro.name);
      return enviar('Não consegui concluir o !play agora. Tente novamente em instantes.');
    } finally {
      ocupado = false;
    }
  };
}
