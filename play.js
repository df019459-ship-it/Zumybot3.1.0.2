import { execFile } from 'node:child_process';
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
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

    if (url.hostname === 'youtu.be') {
      return url.pathname.split('/')[1];
    }

    if ([
      'youtube.com',
      'www.youtube.com',
      'm.youtube.com',
      'music.youtube.com'
    ].includes(url.hostname)) {
      if (url.pathname === '/watch') {
        return url.searchParams.get('v');
      }

      if (/^\/(shorts|live)\//.test(url.pathname)) {
        return url.pathname.split('/')[2];
      }
    }
  } catch {
    return;
  }
}

async function arquivoLocal(pasta, id, formato) {
  const caminho = resolve(pasta, `${id}.${formato}`);

  try {
    const info = await stat(caminho);

    if (!info.isFile() || !info.size) {
      return { invalido: true };
    }

    if (info.size > limite) {
      return { grande: true };
    }

    return {
      buffer: await readFile(caminho)
    };

  } catch (erro) {
    if (erro.code === 'ENOENT') return {};
    throw erro;
  }
}

async function baixar(binario, id, formato, link, cookies) {
  if (cookies) {
    const info = await stat(cookies).catch(() => null);
    if (!info?.isFile() || !info.size) throw Object.assign(new Error("Arquivo de autenticação inválido"), { code: "COOKIES_INVALID" });
  }
  const pasta = await mkdtemp(
    resolve(tmpdir(), 'zumy-play-')
  );

  try {
    const opcoes = formato === 'mp3'
      ? [
          '-f', 'bestaudio/best',
          '-x',
          '--audio-format', 'mp3',
          '--audio-quality', '128K'
        ]
      : [
          '-f',
          'bv[height<=480][ext=mp4][vcodec^=avc1]+ba[ext=m4a]/b[height<=480][ext=mp4][vcodec^=avc1]',
          '--merge-output-format', 'mp4'
        ];

    await executar(binario, [
      '--ignore-config',
      ...(cookies ? ['--cookies', cookies] : []),
      '--no-playlist',
      '--no-progress',
      '--js-runtimes', 'node',
      '--socket-timeout', '25',
      '--retries', '2',
      '--fragment-retries', '2',
      '--match-filter', '!is_live & duration <= 720',
      '--max-filesize', '16M',
      '-o', resolve(pasta, `${id}.%(ext)s`),
      ...opcoes,
      '--', link
    ], {
      timeout: 180_000,
      maxBuffer: 4 * 1024 * 1024
    });

    return await arquivoLocal(pasta, id, formato);

  } finally {
    await rm(pasta, {
      recursive: true,
      force: true
    }).catch(() => {
      console.warn('[ZUMY PLAY] Falha na limpeza.');
    });
  }
}

function diagnosticoDownload(erro) {
  const detalhe = String(erro.stderr || erro.message || '');
  if (erro.code === 'COOKIES_INVALID') return '⚠️ Arquivo de autenticação não encontrado ou inválido.';

  if (erro.code === 'ENOENT') {
    return '⚠️ O yt-dlp não está instalado.';
  }

  if (erro.code === 'ENOSPC') {
    return '⚠️ Servidor sem espaço disponível.';
  }

  if (erro.killed || erro.signal) {
    return '⏳ Tempo de download excedido.';
  }

  if (/ffmpeg.*not found|ffprobe.*not found|ffmpeg is not installed/i.test(detalhe)) {
    return '⚠️ FFmpeg ou FFprobe indisponível.';
  }

  if (/sign in|confirm you.re not a bot|login required|HTTP Error (401|403|429)/i.test(detalhe)) {
    return '⚠️ O YouTube recusou o acesso automático. A mídia não pôde ser baixada.';
  }

  if (/video unavailable|private video/i.test(detalhe)) {
    return '⚠️ Vídeo indisponível ou privado.';
  }

  if (/requested format is not available/i.test(detalhe)) {
    return '⚠️ Formato solicitado indisponível.';
  }

  return '❌ Não consegui preparar essa mídia.';
}

function limparTitulo(titulo) {
  return String(titulo || 'YouTube')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[\r\n]/g, ' ')
    .slice(0, 200);
}

export function criarPlay(
  env = process.env,
  consultar = fetch,
  comando = '!play'
) {
  const chave = env.YOUTUBE_API_KEY?.trim();

  const pasta =
    env.YOUTUBE_MEDIA_DIR || 'dados/youtube';

  const binario =
    env.YTDLP_PATH?.trim() || 'yt-dlp';

  const cookies = env.YOUTUBE_COOKIES_PATH?.trim() ? resolve(env.YOUTUBE_COOKIES_PATH.trim()) : null;

  let ocupado = false;
  let proximaBusca = 0;

  return async function play(args, enviar, enviarMidia) {
    args = String(args ?? '').trim();

    const partes = args.split(/\s+/);

    if (/^(yt|youtube)$/i.test(partes[0])) {
      partes.shift();
    }

    const primeira = partes[0]?.toLowerCase();

    const formato = ['mp3', 'mp4'].includes(primeira)
      ? partes.shift().toLowerCase()
      : 'mp3';

    const busca = partes.join(' ');

    if (!busca || busca.length > 200) {
      return enviar(
        '╭─── 🎵 ZUMY PLAY ───╮\n' +
        '│ 🎧 ' + comando + ' nome da música\n' +
        '│ 🎵 ' + comando + ' mp3 nome\n' +
        '│ 🎬 ' + comando + ' mp4 nome\n' +
        '│ 🔎 Pesquise pelo nome!\n' +
        '╰──────────────────╯'
      );
    }

    let id = idDoLink(busca);

    if (id && !videoId.test(id)) {
      id = undefined;
    }

    if (!id && /^https?:\/\//i.test(busca)) {
      return enviar('⚠️ Link do YouTube inválido.');
    }

    if (ocupado) {
      return enviar(
        '⏳ A Zumy está preparando outra mídia. Aguarde.'
      );
    }

    ocupado = true;

    try {
      let titulo = 'YouTube';
      let canal = 'YouTube';
      let capa;

      if (!id) {
        if (!chave) {
          return enviar(
            '⚠️ Configure YOUTUBE_API_KEY na Discloud.'
          );
        }

        if (Date.now() < proximaBusca) {
          return enviar(
            '⏳ Aguarde alguns segundos para pesquisar novamente.'
          );
        }

        proximaBusca = Date.now() + 10_000;

        const url = new URL(
          'https://www.googleapis.com/youtube/v3/search'
        );

        url.search = new URLSearchParams({
          part: 'snippet',
          type: 'video',
          maxResults: '1',
          q: busca
        });

        const resposta = await consultar(url, {
          headers: {
            'X-Goog-Api-Key': chave
          },
          signal: AbortSignal.timeout(15_000)
        });

        if (!resposta.ok) {
          console.error(
            '[ZUMY PLAY] Erro API:',
            resposta.status
          );

          return enviar(
            '❌ Não consegui pesquisar no YouTube.'
          );
        }

        const [video] =
          (await resposta.json()).items ?? [];

        id = video?.id?.videoId;

        if (!id || !videoId.test(id)) {
          return enviar(
            '❌ Nenhum resultado encontrado.'
          );
        }

        titulo = limparTitulo(video.snippet?.title);

        canal = limparTitulo(
          video.snippet?.channelTitle
        );

        capa =
          video.snippet?.thumbnails?.high?.url ||
          video.snippet?.thumbnails?.medium?.url;
      } else if (chave) {
        // Busca informações quando o usuário envia um link.
        try {
          const url = new URL(
            'https://www.googleapis.com/youtube/v3/videos'
          );

          url.search = new URLSearchParams({
            part: 'snippet',
            id
          });

          const resposta = await consultar(url, {
            headers: {
              'X-Goog-Api-Key': chave
            },
            signal: AbortSignal.timeout(10_000)
          });

          if (resposta.ok) {
            const [video] =
              (await resposta.json()).items ?? [];

            titulo = limparTitulo(video?.snippet?.title);
            canal = limparTitulo(video?.snippet?.channelTitle);

            capa =
              video?.snippet?.thumbnails?.high?.url ||
              video?.snippet?.thumbnails?.medium?.url;
          }
        } catch {
          console.warn('[ZUMY PLAY] Metadados indisponíveis.');
        }
      }

      const link =
        'https://www.youtube.com/watch?v=' + id;

      capa ||= `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

      const legenda =
        '╭──── 🎵 ZUMY PLAY ────╮\n' +
        '│\n' +
        '│ 🎶 Música: ' + titulo + '\n' +
        '│ 👤 Canal: ' + canal + '\n' +
        '│ 📁 Formato: ' + formato.toUpperCase() + '\n' +
        '│ 🔴 Fonte: YouTube\n' +
        '│ ⏳ Preparando mídia...\n' +
        '│\n' +
        '╰───────────────────╯';

      // Envia a capa antes da mídia.
      try {
        const respostaCapa = await consultar(capa, { signal: AbortSignal.timeout(10000) });
        if (!respostaCapa.ok) throw new Error('HTTP ' + respostaCapa.status);
        const imagem = Buffer.from(await respostaCapa.arrayBuffer());
        if (imagem.length > 2 * 1024 * 1024 || imagem.length < 4 || imagem[0] !== 255 || imagem[1] !== 216 || imagem[2] !== 255) {
          throw new Error('Capa não é JPEG válido ou excede 2 MB');
        }
        await enviarMidia({
          image: imagem,
          caption: legenda
        });
      } catch (erro) {
        console.warn(
          '[ZUMY PLAY] Erro na capa:',
          erro.message
        );

        await enviar(legenda);
      }

      let midia = await arquivoLocal(
        pasta,
        id,
        formato
      );

      if (midia.grande) {
        return enviar('⚠️ Arquivo maior que 16 MB.');
      }

      if (midia.invalido) {
        return enviar('⚠️ Arquivo local inválido.');
      }

      if (!midia.buffer) {
        try {
          midia = await baixar(binario, id, formato, link, cookies);
        } catch (erro) {
          console.error('[ZUMY PLAY] Erro no download:', {
            formato, nome: erro.name, codigo: erro.code,
            motivo: diagnosticoDownload(erro), sinal: erro.signal
          });
          return enviar(diagnosticoDownload(erro));
        }
      }

      if (midia.grande) {
        return enviar(
          '⚠️ A mídia ultrapassou o limite de 16 MB.'
        );
      }

      if (!midia.buffer) {
        return enviar(
          '❌ Nenhum arquivo foi gerado dentro dos limites permitidos.'
        );
      }

      try {
        if (formato === 'mp3') {
          return await enviarMidia({
            audio: midia.buffer,
            mimetype: 'audio/mpeg',
            ptt: false
          });
        }

        return await enviarMidia({
          video: midia.buffer,
          mimetype: 'video/mp4',
          caption:
            '🎬 ' + titulo + '\n\n' +
            '🤖 Enviado pela ZUMY BOT'
        });

      } catch (erro) {
        console.error(
          '[ZUMY PLAY] Erro no envio:',
          erro.message
        );

        return enviar(
          '❌ A mídia foi preparada, mas não foi possível enviá-la.'
        );
      }

    } catch (erro) {
      console.error(
        '[ZUMY PLAY] Erro geral:',
        erro.message
      );

      return enviar(
        '❌ Ocorreu um erro no Play da Zumy.'
      );

    } finally {
      ocupado = false;
    }
  };
}
