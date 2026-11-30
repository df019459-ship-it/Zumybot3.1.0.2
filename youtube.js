import { execFile } from 'node:child_process';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { resolve } from 'node:path';

const executar = promisify(execFile);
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

async function baixarMp3(env, id, link) {
  const pasta = await mkdtemp(resolve(tmpdir(), 'zumy-play-'));
  try {
    const argumentos = [
      '--ignore-config', '--no-playlist', '--js-runtimes', 'node',
      '--extract-audio', '--audio-format', 'mp3', '--audio-quality', '128K',
      '--format', 'bestaudio/best', '--match-filter', '!is_live & duration <= 720',
      '--max-filesize', '24M', '--socket-timeout', '15', '--retries', '1',
      '--output', resolve(pasta, id + '.%(ext)s'),
    ];
    const base64 = env.YOUTUBE_COOKIES_BASE64?.trim();
    if (base64) {
      const maxBytes = 1024 * 1024;
      if (base64.length > 4 * Math.ceil(maxBytes / 3)) {
        throw Object.assign(new Error('Cookies inválidos'), { code: 'COOKIES' });
      }
      const data = Buffer.from(base64, 'base64');
      const content = data.toString('utf8').replace(/^\uFEFF/, '');
      if (data.length > maxBytes || data.toString('base64') !== base64 ||
          !/^# (?:Netscape HTTP Cookie File|HTTP Cookie File)$/.test(content.split(/\r?\n/, 1)[0].trim())) {
        throw Object.assign(new Error('Cookies inválidos'), { code: 'COOKIES' });
      }
      const cookieFile = resolve(pasta, 'cookies.txt');
      await writeFile(cookieFile, content, { mode: 0o600 });
      argumentos.push('--cookies', cookieFile);
    }

    await executar(env.YTDLP_PATH?.trim() || 'yt-dlp', [...argumentos, '--', link], {
      timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
    });
    return await arquivoLocal(pasta, id, 'mp3');
  } finally {
    await rm(pasta, { recursive: true, force: true }).catch(() => {
      console.warn('Não foi possível limpar os arquivos temporários do play.');
    });
  }
}

export function criarPlay(env = process.env, consultar = fetch) {
  const chave = env.YOUTUBE_API_KEY?.trim();
  const pasta = env.YOUTUBE_MEDIA_DIR || 'dados/youtube';
  let ocupado = false;
  let proximaBusca = 0;

  return async function play(args, enviar, enviarMidia) {
    args = String(args || '').trim();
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
      const midia = formato || 'mp3';
      let etapa = 'leitura';
      try {
        let arquivo = await arquivoLocal(pasta, id, midia);
        if (!arquivo.buffer?.length && !arquivo.grande && midia === 'mp3') {
          etapa = 'download';
          arquivo = await baixarMp3(env, id, link);
        }
        if (arquivo.grande) return enviar('O arquivo excede o limite de 16 MB do bot.\n' + link);
        if (!arquivo.buffer?.length) {
          return enviar(midia === 'mp3'
            ? 'O YouTube não entregou um MP3 dentro dos limites de tamanho e duração.\n' + link
            : 'Ainda não há uma cópia MP4 cadastrada para este vídeo.\n' + link);
        }
        etapa = 'envio';
        if (midia === 'mp3') {
          return await enviarMidia({ audio: arquivo.buffer, mimetype: 'audio/mpeg', ptt: false });
        }
        return await enviarMidia({ video: arquivo.buffer, mimetype: 'video/mp4', caption: titulo ? titulo + '\n' + link : link });
      } catch (erro) {
        console.error('Falha no !play (%s): %s', etapa, erro.code ?? erro.name);
        if (etapa === 'envio') {
          return enviar('O arquivo foi preparado, mas o WhatsApp não conseguiu enviá-lo.\n' + link);
        }
        if (erro.code === 'COOKIES') {
          return enviar('Confira YOUTUBE_COOKIES_BASE64 na Discloud.\n' + link);
        }
        if (etapa === 'download' && /sign in|confirm you.re not a bot|login required/i.test(erro.stderr || '')) {
          return enviar('O YouTube recusou o download na Discloud. Uma cópia cadastrada ainda pode ser enviada.\n' + link);
        }
        return enviar('Não consegui preparar o ' + midia.toUpperCase() + ' agora.\n' + link);
      }
    } catch (erro) {
      console.error('Falha no !play (pesquisa): %s', erro.code ?? erro.name);
      return enviar('Não consegui concluir a busca do !play agora. Tente novamente em instantes.');
    } finally {
      ocupado = false;
    }
  };
}
