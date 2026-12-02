# Play do YouTube para bots Node.js

O mesmo módulo está em `youtube.mjs` para qualquer projeto Node.js e em
`youtube.js` para substituir o arquivo do ZUMY, que usa ES Modules.
Escolha a extensão adequada ao seu projeto.

## Instalação

- Node.js 20 ou superior.
- Instale `yt-dlp`, FFmpeg e FFprobe no servidor. Eles precisam estar no PATH.
- Se o executável estiver fora do PATH, configure `YTDLP_PATH` com seu caminho.
- Para busca por nome, configure `YOUTUBE_API_KEY` com a chave da YouTube Data API v3.
  Links diretos dispensam essa chave.
- Opcionalmente, use `YOUTUBE_MEDIA_DIR` para apontar para uma pasta de mídia própria.
  O padrão é `dados/youtube`, relativo ao diretório de execução.
  Uma cópia local `ID_DO_VIDEO.mp3` ou `ID_DO_VIDEO.mp4` tem preferência.

Use apenas com conteúdo que você tem autorização para baixar e distribuir.
Quando o YouTube recusa o acesso automatizado, o bot responde com o link
e encerra aquela tentativa. O módulo não pede cookies nem credenciais.
Cada instância processa um pedido por vez. O download tem prazo de 120
segundos, aceita vídeos de até 12 minutos e a mídia enviada é limitada a 16 MB.

## ZUMY WhatsApp

Substitua o conteúdo inteiro do `youtube.js` na Discloud, salve e reinicie.
A versão de `grupos.js` discutida encaminha links e buscas com prefixo
`yt` para esse módulo. Teste no grupo:

- `!play mp3 https://www.youtube.com/watch?v=ZIiQ1jMqhVM`
- `!play mp4 https://www.youtube.com/watch?v=ZIiQ1jMqhVM`
- `!play yt mp3 Luan Santana ilha`
- `!play yt mp4 Luan Santana ilha`

## Outros bots

Instancie uma vez e passe apenas os argumentos após o nome do comando.
Sem especificar um formato, o padrão é MP3.

```js
import { criarPlay } from './youtube.mjs';

const play = criarPlay();

// A função é chamada pelo despachante de comandos do seu bot.
export function executarPlay(argumentos, responderTexto, responderMidia) {
  return play(argumentos, responderTexto, responderMidia);
}
```

O callback de texto recebe uma string. O callback de mídia recebe um objeto
com `audio` ou `video` contendo um Buffer, mais `mimetype`. Vídeo inclui
`caption` e áudio inclui `ptt: false`. Esses objetos funcionam diretamente
no Baileys. Para outro SDK, adapte o Buffer ao método de envio de arquivos.

Exemplo de adaptação para Telegraf no Telegram:

```js
import { criarPlay } from './youtube.mjs';

const play = criarPlay();

bot.command('play', ctx => play(
  ctx.message.text.replace(/^\/play(?:@\w+)?\s*/i, ''),
  text => ctx.reply(text),
  media => media.audio
    ? ctx.replyWithAudio({ source: media.audio, filename: 'audio.mp3' })
    : ctx.replyWithVideo({ source: media.video, filename: 'video.mp4' }, {
        caption: media.caption,
      })
));
```
