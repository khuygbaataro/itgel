// Facebook-гүйгээр ботыг терминал дээр турших: npm run chat
// .env файлд OPENAI_API_KEY байхад хангалттай. TELEGRAM_* тохируулаагүй бол мэдэгдлийг терминалд хэвлэнэ.
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { handleMessagingEvent, PAYLOADS } from '../src/bot.js';
import { sendTelegram } from '../src/telegram.js';

if (!process.env.OPENAI_API_KEY) {
  console.error('OPENAI_API_KEY тохируулаагүй байна (.env файлд бичнэ үү).');
  process.exit(1);
}

const PSID = `local-${Date.now()}`;
const messenger = {
  async senderAction() {},
  async sendText(_, text) { console.log(`\n🤖 ${text}`); },
  async sendPhotos(_, set) { console.log(`   🖼  (зураг илгээв: ${set})`); },
  async getUserName() { return 'Локал Тест'; },
};
const notify = process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID
  ? sendTelegram
  : async (text) => { console.log(`\n📨 [Telegram мэдэгдэл]\n${text.replace(/<\/?b>/g, '')}\n`); return true; };

let n = 0;
const send = (extra) => handleMessagingEvent(
  { sender: { id: PSID }, recipient: { id: 'page' }, timestamp: Date.now() + n, ...extra },
  { messenger, notify },
);

console.log('Ганган Өвөл чатбот — локал туршилт. Гарах: /exit, ботыг сэргээх: /resume, ажилтнаар бичих: /admin <текст>\n');
await send({ postback: { payload: PAYLOADS.GET_STARTED, title: 'Эхлэх' } });

const rl = readline.createInterface({ input, output });
while (true) {
  const line = (await rl.question('\n👤 ')).trim();
  if (!line) continue;
  if (line === '/exit') break;
  if (line.startsWith('/admin ')) {
    // Page inbox-оос ажилтан бичсэнийг дуурайна
    console.log(`   👩‍💼 (ажилтан): ${line.slice(7)}`);
    await handleMessagingEvent(
      { sender: { id: 'page' }, recipient: { id: PSID }, timestamp: Date.now(), message: { is_echo: true, mid: `local-admin-${++n}`, app_id: 263902037430900, text: line.slice(7) } },
      { messenger, notify },
    );
    continue;
  }
  if (line === '/resume') { await send({ postback: { payload: PAYLOADS.RESUME_BOT, title: 'resume' } }); continue; }
  await send({ message: { mid: `local-${++n}`, text: line } });
}
rl.close();
