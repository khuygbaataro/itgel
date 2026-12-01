import { config } from '../src/config.js';
import { getStore } from '../src/store.js';

/** Тохиргоо зөв эсэхийг шалгах: https://<project>.vercel.app/api/health (нууц утга харуулахгүй) */
export async function GET() {
  const store = getStore();
  let redis = store.kind === 'redis' ? 'error' : 'NOT CONFIGURED (memory)';
  if (store.kind === 'redis') {
    try { if (await store.ping()) redis = 'ok'; } catch (err) { console.error('[health] redis:', err.message); }
  }
  const status = {
    redis,
    openai: Boolean(config.openaiApiKey),
    model: config.openaiModel,
    facebook: Boolean(config.fbPageAccessToken && config.fbAppSecret && config.fbVerifyToken),
    telegram: Boolean(config.telegramBotToken && config.telegramChatId),
    telegramAdmin: Boolean(config.telegramWebhookSecret),
    publicBaseUrl: Boolean(config.publicBaseUrl),
    itgelApi: Boolean(config.itgelApiKey), // false бол захиалга вэбсайтад биш, менежерт (Telegram) очно
  };
  const ok = redis === 'ok' && status.openai && status.facebook && status.telegram;
  return Response.json({ ok, ...status }, { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
