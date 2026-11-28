// Facebook-гүйгээр ботыг терминал дээр турших: npm run chat
// .env файлд OPENAI_API_KEY байхад хангалттай.
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { handleMessagingEvent, PAYLOADS } from '../src/bot.js';

if (!process.env.OPENAI_API_KEY) {
  console.error('OPENAI_API_KEY тохируулаагүй байна (.env файлд бичнэ үү).');
  process.exit(1);
}

const PSID = 'local-test-user';
const messenger = {
  async senderAction() {},
  async sendText(_, text, qr) {
    console.log(`\n🤖 ${text}`);
    if (qr) console.log(`   [${qr.map((q) => q.title).join('] [')}]`);
  },
  async sendBookingButtons() { console.log('   🔘 [Ширээ захиалах → линк] [Залгах 8511-1381]'); },
  async sendPhotos(_, set) { console.log(`   🖼  (зураг илгээв: ${set})`); },
};

let n = 0;
const send = (extra) => handleMessagingEvent({ sender: { id: PSID }, recipient: { id: 'page' }, timestamp: Date.now(), ...extra }, { messenger });

console.log('Ганган Өвөл чатбот — локал туршилт. Гарах: /exit, ботыг сэргээх: /resume\n');
await send({ postback: { payload: PAYLOADS.GET_STARTED, title: 'Эхлэх' } });

const rl = readline.createInterface({ input, output });
while (true) {
  const line = (await rl.question('\n👤 ')).trim();
  if (!line) continue;
  if (line === '/exit') break;
  if (line === '/resume') { await send({ postback: { payload: PAYLOADS.RESUME_BOT, title: 'resume' } }); continue; }
  await send({ message: { mid: `local-${++n}`, text: line } });
}
rl.close();
