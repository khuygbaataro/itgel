// Messenger-ийн "Эхлэх" товч, мэндчилгээ, тогтмол цэсийг тохируулна: npm run setup-profile
// Нэг удаа (эсвэл өөрчлөх бүрт) ажиллуулна. FB_PAGE_ACCESS_TOKEN хэрэгтэй.
import { config, EVENT } from '../src/config.js';
import { PAYLOADS } from '../src/bot.js';

if (!config.fbPageAccessToken) {
  console.error('FB_PAGE_ACCESS_TOKEN тохируулаагүй байна.');
  process.exit(1);
}

const profile = {
  get_started: { payload: PAYLOADS.GET_STARTED },
  greeting: [
    {
      locale: 'default',
      text: 'Сайн байна уу, {{user_first_name}}! 🎄 "Ганган Өвөл" нэгдсэн цэнгүүн — 2026.12.25, B Event Hall. Үнэ, ширээ захиалгын талаар асуугаарай!',
    },
  ],
  persistent_menu: [
    {
      locale: 'default',
      composer_input_disabled: false,
      call_to_actions: [
        { type: 'web_url', title: '🎟 Ширээ захиалах', url: EVENT.bookingUrl, webview_height_ratio: 'full' },
        { type: 'postback', title: '👤 Оператортой ярих', payload: PAYLOADS.OPERATOR },
        { type: 'postback', title: '🤖 AI туслахтай ярих', payload: PAYLOADS.RESUME_BOT },
      ],
    },
  ],
};

const url = `https://graph.facebook.com/${config.graphApiVersion}/me/messenger_profile?access_token=${encodeURIComponent(config.fbPageAccessToken)}`;
const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(profile) });
console.log(res.status, await res.text());
