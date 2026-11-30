import { execFile } from 'node:child_process';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

const executar = promisify(execFile);
const videoId = /^[A-Za-z0-9_-]{11}$/;
const limite = 16 * 1024 * 1024;

function idDoLink(valor) {
  try {
    const url = new URL(valor);

    if (url.protocol !== 'https:') return;

    if (url.hostname === 'youtu.be') {
      return url.pathname.split('/')[1];
    }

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

    if (!info.isFile() || !info.size) return {};
    if (info.size > limite) return { grande: true };

    const buffer = Buffer.alloc(info.size);
    let total = 0;

    while (total < buffer.length) {
      const { bytesRead } = await arquivo.read(
        buffer, total, buffer.length - total, total
      );
      if (!bytesRead) break;
      total += bytesRead;
    }

    return { buffer: buffer.subarray(0, total) };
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
      '--format', 'bestaudio/best',
      '--match-filter', '!is_live & duration <= 720',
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
      const header = content.split(/\r?\n/, 1)[0].trim();

      if (
        data.length > maxBytes ||
        data.toString('base64') !== base64 ||
        !/^# (?:Netscape HTTP Cookie File|HTTP Cookie File)$/.test(header)
      ) {
        throw Object.assign(new Error('Cookies inválidos'), { code: 'COOKIES' });
      }

      const cookieFile = resolve(pasta, 'cookies.txt');
      await writeFile(cookieFile, content, { mode: 0o600 });
      argumentos.push('--cookies', cookieFile);
    }

    await executar(
      env.YTDLP_PATH?.trim() || 'yt-dlp',
      [...argumentos, '--', link],
      { timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 }
    );

    return await arquivoLocal(pasta, id, 'mp3');
  } finally {
    await rm(pasta, { recursive: true, force: true }).catch(() => {
      console.warn('Não foi possível limpar os arquivos temporários do play.');
    });
  }
}

function diagnosticarFalha(erro, etapa) {
  if (etapa === 'envio') {
    return ['ENVIO', 'O arquivo foi preparado, mas o WhatsApp não conseguiu enviá-lo.'];
  }

  if (erro.code === 'COOKIES') {
    return ['COOKIES', 'Confira YOUTUBE_COOKIES_BASE64 na Discloud.'];
  }

  if (erro.killed || erro.name === 'TimeoutError' || erro.signal === 'SIGKILL') {
    return ['TIMEOUT', 'A operação ultrapassou o tempo limite.'];
  }

  if (erro.code === 'EACCES' || erro.code === 'EPERM') {
    return [erro.code, 'A aplicação não tem permissão para executar a operação.'];
  }

  if (erro.code === 'ENOENT') {
    return ['ENOENT', etapa === 'download'
      ? 'O executável ou um caminho necessário ao download não foi encontrado.'
      : 'Não foi possível localizar o arquivo.'];
  }

  if (etapa === 'download') {
    const detalhe = String(erro.stderr || '');

    if (/sign in|confirm you.re not a bot|login required/i.test(detalhe)) {
      return ['YOUTUBE_LOGIN', 'O YouTube exigiu autenticação para o download.'];
    }

    if (/ffmpeg.*not found|ffprobe.*not found/i.test(detalhe)) {
      return ['FFMPEG', 'FFmpeg ou FFprobe não foi encontrado na Discloud.'];
    }

    if (/http error 403|http error 429|too many requests/i.test(detalhe)) {
      return ['YOUTUBE_ACESSO', 'O YouTube recusou ou limitou o acesso.'];
    }

    if (/requested format.*not available|no video formats/i.test(detalhe)) {
      return ['FORMATO', 'O YouTube não disponibilizou um formato para o download.'];
    }

    if (/javascript|js runtime|challenge|ejs/i.test(detalhe)) {
      return ['JAVASCRIPT', 'O yt-dlp falhou ao processar o JavaScript do YouTube.'];
    }

    const codigo = Number.isInteger(erro.code) ? 'YTDLP-' + erro.code : 'DOWNLOAD';
    return [codigo, 'O yt-dlp não conseguiu preparar o MP3.'];
  }

  return ['LEITURA', 'Não consegui ler o arquivo cadastrado.'];
}

export function criarPlay(env = process.env, consultar = fetch) {
  const chave = env.YOUTUBE_API_KEY?.trim();
  const pasta = env.YOUTUBE_MEDIA_DIR || 'dados/youtube';
  let ocupado = false;
  let proximaBusca = 0;

  return async function play(args, enviar, enviarMidia) {
    args = String(args || '').trim();

    const [primeira, ...resto] = args.split(/\s+/);
    const opcao = primeira.toLowerCase();
    const formato = ['mp3', 'mp4'].includes(opcao) ? opcao : undefined;
    const busca = formato ? resto.join(' ') : args;

    if (!busca || busca.length > 200) {
      return enviar('Use !play nome do vídeo, !play mp3 nome do vídeo ou !play mp4 link do vídeo.');
    }

    let id = idDoLink(busca);
    if (id && !videoId.test(id)) id = undefined;

    if (ocupado) {
      return enviar('Já estou atendendo outro pedido do !play. Tente em instantes.');
    }

    ocupado = true;

    try {
      let titulo;

      if (!id) {
        const linkBusca = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(busca);

        if (!chave) {
          return enviar('Configure YOUTUBE_API_KEY para buscar pelo nome. Também dá para usar o link do vídeo.\n' + linkBusca);
        }

        if (Date.now() < proximaBusca) {
          return enviar('Aguarde alguns segundos ou envie o link do vídeo.\n' + linkBusca);
        }

        proximaBusca = Date.now() + 10_000;

        const url = new URL('https://www.googleapis.com/youtube/v3/search');
        url.search = new URLSearchParams({
          part: 'snippet', type: 'video', maxResults: '1', q: busca,
        });

        const resposta = await consultar(url, {
          headers: { 'X-Goog-Api-Key': chave },
          signal: AbortSignal.timeout(10_000),
        });

        if (!resposta.ok) {
          const dados = await resposta.json().catch(() => ({}));
          console.error(
            'YouTube: HTTP %s, motivo %s',
            resposta.status,
            dados.error?.errors?.[0]?.reason ?? 'indisponível'
          );
          return enviar('O YouTube não concluiu a busca automática (HTTP ' + resposta.status + ').\n' + linkBusca);
        }

        const [video] = (await resposta.json()).items ?? [];
        id = video?.id?.videoId;

        if (!id || !videoId.test(id)) {
          return enviar('Não encontrei um vídeo para esse pedido.\n' + linkBusca);
        }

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

        if (arquivo.grande) {
          return enviar('O arquivo excede o limite de 16 MB do bot.\n' + link);
        }

        if (!arquivo.buffer?.length) {
          return enviar(midia === 'mp3'
            ? 'O YouTube não entregou um MP3 dentro dos limites de tamanho e duração.\n' + link
            : 'Ainda não há uma cópia MP4 cadastrada para este vídeo.\n' + link);
        }

        etapa = 'envio';

        if (midia === 'mp3') {
          return await enviarMidia({
            audio: arquivo.buffer,
            mimetype: 'audio/mpeg',
            ptt: false,
          });
        }

        return await enviarMidia({
          video: arquivo.buffer,
          mimetype: 'video/mp4',
          caption: titulo ? titulo + '\n' + link : link,
        });
      } catch (erro) {
        const [codigo, mensagem] = diagnosticarFalha(erro, etapa);
        console.error('Falha no !play (%s): %s', etapa, codigo);
        return enviar('Falha no !play (' + etapa + '): ' + codigo + '\n' + mensagem + '\n' + link);
      }
    } catch (erro) {
      const codigo = erro.name === 'TimeoutError' ? 'TIMEOUT' : 'PESQUISA';
      console.error('Falha no !play (pesquisa): %s', codigo);
      return enviar('Falha no !play (pesquisa): ' + codigo);
    } finally {
      ocupado = false;
    }
  };
    }
