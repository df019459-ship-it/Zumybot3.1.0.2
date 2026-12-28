import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function unwrapViewOnce(msg) {
  let cur = msg?.message || msg;
  for (let i = 0; i < 6 && cur; i++) {
    cur =
      cur.ephemeralMessage?.message ||
      cur.documentWithCaptionMessage?.message ||
      cur.viewOnceMessage?.message ||
      cur.viewOnceMessageV2?.message ||
      cur.viewOnceMessageV2Extension?.message ||
      cur;
  }
  return cur || {};
}

async function runFfmpeg(args) {
  await execFileAsync('ffmpeg', ['-y', ...args], { timeout: 30000 });
}

export function createMediaCommands({ downloadMedia, logger = console }) {
  async function figaudio({ source, download, reply, send }) {
    const inner = unwrapViewOnce(source);
    const hasVideo = Boolean(inner.videoMessage);
    const hasAudio = Boolean(inner.audioMessage);
    if (!hasVideo && !hasAudio) {
      return reply('Responde a um vídeo ou áudio curto com !figaudio.');
    }

    const dir = mkdtempSync(join(tmpdir(), 'zumy-figaudio-'));
    try {
      const buf = await download(downloadMedia);
      const inputExt = hasVideo ? 'mp4' : 'ogg';
      const inPath = join(dir, `in.${inputExt}`);
      const stickerPath = join(dir, 'sticker.webp');
      const audioPath = join(dir, 'audio.ogg');
      writeFileSync(inPath, buf);

      if (hasVideo) {
        await runFfmpeg([
          '-i', inPath, '-t', '6',
          '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,fps=12',
          '-vcodec', 'libwebp', '-loop', '0', '-preset', 'default', '-an', '-vsync', '0',
          stickerPath,
        ]);
        await send({ sticker: readFileSync(stickerPath) });
      }

      await runFfmpeg([
        '-i', inPath, '-t', '15', '-vn',
        '-c:a', 'libopus', '-b:a', '48k', '-ac', '1', '-ar', '48000',
        audioPath,
      ]);
      await send({ audio: readFileSync(audioPath), mimetype: 'audio/ogg; codecs=opus', ptt: true });
    } catch (err) {
      logger.warn({ err }, 'Falha no !figaudio');
      return reply('Não consegui gerar a figurinha com áudio. Verifica se o vídeo ou áudio tem mídia válida.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async function vervizu({ source, download, reply, send }) {
    const inner = unwrapViewOnce(source);
    const img = inner.imageMessage;
    const vid = inner.videoMessage;
    const aud = inner.audioMessage;
    if (!img && !vid && !aud) {
      return reply('Responde a uma foto, vídeo ou áudio de visualização única com !vervizu.');
    }

    try {
      const buf = await download(downloadMedia);
      if (img) {
        return send({ image: buf, caption: img.caption || '🔓 Visualização única revelada.' });
      }
      if (vid) {
        return send({ video: buf, caption: vid.caption || '🔓 Vídeo único revelado.' });
      }
      return send({ audio: buf, mimetype: aud.mimetype || 'audio/ogg; codecs=opus', ptt: Boolean(aud.ptt) });
    } catch (err) {
      logger.warn({ err }, 'Falha no !vervizu');
      return reply('Não consegui baixar a mídia de visualização única. Pede para reenviar se expirou.');
    }
  }

  return { figaudio, vervizu };
}
