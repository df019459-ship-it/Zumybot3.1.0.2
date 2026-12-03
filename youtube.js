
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
  let arquivo;

  try {
    arquivo = await open(
      resolve(pasta, id + '.' + formato),
      'r'
    );

    const info = await arquivo.stat();

    if (!info.isFile()) return { invalido: true };
    if (info.size > limite) return { grande: true };
    if (!info.size) return { invalido: true };

    const buffer = Buffer.alloc(info.size);
    let lidos = 0;

    while (lidos < info.size) {
      const { bytesRead } = await arquivo.read(
        buffer,
        lidos,
        info.size - lidos,
        lidos
      );

      if (!bytesRead) return { invalido: true };

      lidos += bytesRead;
    }

    return { buffer };

  } catch (erro) {
    if (erro.code === 'ENOENT') return {};
    throw erro;

  } finally {
    await arquivo?.close();
  }
}

async function baixar(binario, id, formato, link) {
  const pasta = await mkdtemp(
    resolve(tmpdir(), 'zumy-play-')
  );

  try {
    const formatoArquivo = formato === 'mp3'
      ? [
          '-f', 'bestaudio/best',
          '-x',
          '--audio-format', 'mp3',
          '--audio-quality', '128K'
        ]
      : [
          '-f',
          'bv[height<=720][ext=mp4][vcodec^=avc1]+ba[ext=m4a]/b[height<=720][ext=mp4][vcodec^=avc1]',
          '--merge-output-format', 'mp4'
        ];

    await executar(binario, [
      '--ignore-config',
      '--no-playlist',
      '--no-progress',
      '--js-runtimes', 'node',
      '--socket-timeout', '20',
      '--retries', '2',
      '--fragment-retries', '2',
      '--match-filter', '!is_live & duration <= 720',
      '--max-filesize', '16M',
      '-o', resolve(pasta, id + '.%(ext)s'),
      ...formatoArquivo,
      '--', link
    ], {
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024
    });

    return await arquivoLocal(pasta, id, formato);

  } finally {
    await rm(pasta, {
      recursive: true,
      force: true
    }).catch(() => {
      console.warn('[ZUMY PLAY] Falha na limpeza temporária.');
    });
  }
}

function diagnosticoDownload(erro) {
  const detalhe = String(erro.stderr || '');

  if (erro.code === 'ENOENT') {
    return '⚠️ O yt-dlp não está instalado no servidor.';
  }

  if (erro.code === 'ENOSPC') {
    return '⚠️ O servidor está sem espaço disponível.';
  }

  if (erro.killed || erro.signal) {
    return '⏳ O download excedeu o tempo disponível.';
  }

  if (/ffmpeg.*not found|ffprobe.*not found|ffmpeg is not installed/i.test(detalhe)) {
    return '⚠️ Instale FFmpeg e FFprobe no servidor.';
  }

  if (/sign in|confirm you.re not a bot|login required|HTTP Error (401|403|429)/i.test(detalhe)) {
    return '⚠️ O YouTube bloqueou o acesso automático. Tente novamente mais tarde ou abra o link abaixo.';
  }

  if (/video unavailable|private video/i.test(detalhe)) {
    return '⚠️ Este vídeo está indisponível ou privado.';
  }

  if (/requested format is not available/i.test(detalhe)) {
    return '⚠️ O formato solicitado não está disponível.';
  }

  return '❌ Não consegui preparar essa mídia.';
}

export function criarPlay(
  env = process.env,
  consultar = fetch,
  comando = '!play'
) {
  const chave = env.YOUTUBE_API_KEY?.trim();
  const pasta = env.YOUTUBE_MEDIA_DIR || 'dados/youtube';
  const binario = env.YTDLP_PATH?.trim() || 'yt-dlp';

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
        '│ Como usar:\n' +
        '│ ' + comando + ' nome da música\n' +
        '│ ' + comando + ' mp3 nome\n' +
        '│ ' + comando + ' mp4 nome\n' +
        '│ ' + comando + ' link do YouTube\n' +
        '╰────────────────╯'
      );
    }

    let id = idDoLink(busca);

    if (id && !videoId.test(id)) {
      id = undefined;
    }

    if (!id && /^https?:\/\//i.test(busca)) {
      return enviar(
        '⚠️ Envie um link HTTPS válido do YouTube.'
      );
    }

    if (ocupado) {
      return enviar(
        '⏳ A Zumy está preparando outra mídia. Aguarde.'
      );
    }

    ocupado = true;

    try {
      let titulo;

      if (!id) {
        const linkBusca =
          'https://www.youtube.com/results?search_query=' +
          encodeURIComponent(busca);

        if (!chave) {
          return enviar(
            '⚠️ Configure YOUTUBE_API_KEY no servidor.\n' +
            'Você também pode enviar o link do vídeo.\n\n' +
            linkBusca
          );
        }

        if (Date.now() < proximaBusca) {
          return enviar(
            '⏳ Aguarde alguns segundos antes de pesquisar novamente.'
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
          signal: AbortSignal.timeout(10_000)
        });

        if (!resposta.ok) {
          const dados = await resposta.json().catch(() => ({}));

          console.error(
            '[ZUMY PLAY] API:',
            resposta.status,
            dados.error?.errors?.[0]?.reason
          );

          return enviar(
            '❌ Não consegui pesquisar no YouTube.\n' +
            linkBusca
          );
        }

        const [video] = (await resposta.json()).items ?? [];

        id = video?.id?.videoId;

        if (!id || !videoId.test(id)) {
          return enviar(
            '❌ Nenhum vídeo encontrado.\n' + linkBusca
          );
        }

        titulo = video.snippet?.title;
      }

      const link = 'https://www.youtube.com/watch?v=' + id;
      const nome = id + '.' + formato;

      const respostaLink =
        '🎵 ' + (titulo || 'YouTube') + '\n' +
        '🔗 ' + link;

      let midia;

      try {
        midia = await arquivoLocal(pasta, id, formato);

      } catch (erro) {
        console.error('[ZUMY PLAY] Leitura:', erro.code);

        return enviar(
          '❌ Não consegui ler o arquivo local.\n' + link
        );
      }

      if (midia.grande) {
        return enviar(
          '⚠️ O arquivo excede 16 MB.\n' + link
        );
      }

      if (midia.invalido) {
        return enviar(
          '⚠️ O arquivo local está vazio ou inválido.\n' + link
        );
      }

      await enviar(
        '╭─── 🎵 ZUMY PLAY ───╮\n' +
        '│ 🎶 ' + (titulo || 'Mídia solicitada') + '\n' +
        '│ 📁 Formato: ' + formato.toUpperCase() + '\n' +
        '│ ⏳ Preparando sua mídia...\n' +
        '╰────────────────╯'
      );

      if (!midia.buffer) {
        try {
          midia = await baixar(binario, id, formato, link);

        } catch (erro) {
          console.warn('[ZUMY PLAY] Erro no download:', {
            formato,
            codigo: erro.code,
            mensagem: erro.message,
            stderr: erro.stderr
          });

          return enviar(
            diagnosticoDownload(erro) +
            '\n\n' + respostaLink
          );
        }

        if (midia.grande) {
          return enviar(
            '⚠️ O arquivo excedeu 16 MB.\n' + respostaLink
          );
        }

        if (!midia.buffer) {
          return enviar(
            '❌ Nenhum arquivo foi gerado dentro dos limites permitidos.\n' +
            respostaLink
          );
        }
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
          caption: respostaLink
        });

      } catch (erro) {
        console.error('[ZUMY PLAY] Erro no envio:', {
          arquivo: nome,
          codigo: erro.code,
          mensagem: erro.message
        });

        return enviar(
          '❌ A mídia foi preparada, mas não foi possível enviá-la.\n' +
          respostaLink
        );
      }

    } catch (erro) {
      console.error('[ZUMY PLAY] Erro geral:', erro.message);

      return enviar(
        '❌ Ocorreu um erro no Play da Zumy. Tente novamente.'
      );

    } finally {
      ocupado = false;
    }
  };
}
