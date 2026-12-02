import { execFile } from 'node:child_process';
import { mkdtemp, open, rm } from 'node:fs/promises';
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

async function baixar(binario, id, formato, link) {
  const pasta = await mkdtemp(resolve(tmpdir(), 'play-youtube-'));
  try {
    const formatoArquivo = formato === 'mp3'
      ? ['-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '128K']
      : ['-f', 'bv[height<=720][ext=mp4][vcodec^=avc1]+ba[ext=m4a]/b[height<=720][ext=mp4][vcodec^=avc1]', '--merge-output-format', 'mp4'];

    await executar(binario, [
      '--ignore-config', '--no-playlist', '--no-progress', '--js-runtimes', 'node',
      '--socket-timeout', '15', '--retries', '1', '--fragment-retries', '1',
      '--match-filter', '!is_live & duration <= 720', '--max-filesize', '16M',
      '-o', resolve(pasta, id + '.%(ext)s'), ...formatoArquivo, '--', link,
    ], { timeout: 120_000, maxBuffer: 1024 * 1024 });

    return await arquivoLocal(pasta, id, formato);
  } finally {
    await rm(pasta, { recursive: true, force: true }).catch(() => {
      console.warn('Não foi possível limpar a pasta temporária do !play.');
    });
  }
}

function diagnosticoDownload(erro) {
  const detalhe = String(erro.stderr || '');
  if (erro.code === 'ENOENT') return 'O servidor não encontrou o yt-dlp.';
  if (erro.code === 'ENOSPC') return 'O servidor ficou sem espaço temporário.';
  if (erro.killed || erro.signal) return 'A preparação da mídia excedeu o tempo disponível.';
  if (/sign in|confirm you.re not a bot|login required|HTTP Error (401|403|429)/i.test(detalhe)) {
    return 'O YouTube recusou o acesso automático. Abra o vídeo pelo link.';
  }
  if (/ffmpeg.*not found|ffprobe.*not found|ffmpeg is not installed/i.test(detalhe)) {
    return 'Instale FFmpeg e FFprobe para preparar esse formato.';
  }
  return 'Não consegui baixar esse vídeo no formato solicitado.';
}

export function criarPlay(env = process.env, consultar = fetch, comando = '!play') {
  const chave = env.YOUTUBE_API_KEY?.trim();
  const pasta = env.YOUTUBE_MEDIA_DIR || 'dados/youtube';
  const binario = env.YTDLP_PATH?.trim() || 'yt-dlp';
  let ocupado = false;
  let proximaBusca = 0;

  return async function play(args, enviar, enviarMidia) {
    args = String(args ?? '').trim();
    const partes = args.split(/\s+/);
    if (/^(yt|youtube)$/i.test(partes[0])) partes.shift();
    const primeira = partes[0]?.toLowerCase();
    const formato = ['mp3', 'mp4'].includes(primeira) ? partes.shift().toLowerCase() : undefined;
    const busca = partes.join(' ');
    if (!busca || busca.length > 200) return enviar('Use ' + comando + ' mp3 ou mp4, seguido pelo nome ou link do vídeo.');
    let id = idDoLink(busca);
    if (id && !videoId.test(id)) id = undefined;
    if (!id && /^https?:\/\//i.test(busca)) {
      return enviar('Envie um link HTTPS de um vídeo do YouTube.');
    }
    if (ocupado) return enviar('Já estou atendendo outro pedido de mídia. Tente em instantes.');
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
      const respostaLink = titulo ? titulo + '\n' + link : link;
      const extensao = formato || 'mp3';
      const nome = id + '.' + extensao;
      let midia;
      try {
        midia = await arquivoLocal(pasta, id, extensao);
      } catch (erro) {
        console.error('Falha no !play (leitura): %s, arquivo %s', erro.code ?? erro.name, nome);
        return enviar('Não consegui ler ' + nome + '. Confira as permissões e a pasta de mídia do bot.\n' + link);
      }
      if (midia.grande) return enviar('A cópia cadastrada excede o limite de 16 MB do bot.\n' + link);
      if (midia.invalido) return enviar('A cópia ' + nome + ' está vazia ou não é um arquivo válido.\n' + link);
      if (!midia.buffer) {
        try {
          midia = await baixar(binario, id, extensao, link);
        } catch (erro) {
          console.warn('Falha de download no !play (%s): %s', extensao, erro.code ?? erro.name);
          return enviar(diagnosticoDownload(erro) + '\n' + respostaLink);
        }
        if (midia.grande) return enviar('O arquivo excedeu o limite de 16 MB.\n' + respostaLink);
        if (!midia.buffer) return enviar('Nenhum arquivo foi gerado dentro dos limites de 16 MB e 12 minutos.\n' + respostaLink);
      }
      try {
        if (extensao === 'mp3') return await enviarMidia({audio: midia.buffer, mimetype: 'audio/mpeg', ptt: false});
        return await enviarMidia({video: midia.buffer, mimetype: 'video/mp4', caption: respostaLink});
      } catch (erro) {
        console.error('Falha no !play (envio): %s, arquivo %s', erro.code ?? erro.name, nome);
        return enviar('O arquivo foi preparado, mas o bot não conseguiu enviá-lo.\n' + respostaLink);
      }
    } catch (erro) {
      console.error('Falha no !play: %s', erro.code ?? erro.name);
      return enviar('Não consegui concluir a busca do ' + comando + ' agora. Tente novamente em instantes.');
    } finally {
      ocupado = false;
    }
  };
}
