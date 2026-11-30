import { config } from './config.js';

/**
 * Telegram руу мессеж илгээнэ. Түр алдаа (429, 5xx, сүлжээ) гарвал 3 хүртэл оролдоно.
 * @returns {Promise<boolean>} амжилттай илгээсэн эсэх
 */
export async function sendTelegram(text, { chatId = config.telegramChatId, token = config.telegramBotToken, attempts = 3 } = {}) {
  if (!token || !chatId) {
    console.error('[telegram] TELEGRAM_BOT_TOKEN эсвэл TELEGRAM_CHAT_ID тохируулаагүй');
    return false;
  }
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return true;
      const body = await res.text();
      console.error(`[telegram] ${res.status} (оролдлого ${i}): ${body}`);
      if (res.status !== 429 && res.status < 500) return false; // буруу token/chat — дахин оролдох утгагүй
      const retryAfter = Number(JSON.parse(body || '{}')?.parameters?.retry_after || 0);
      await sleep(retryAfter ? Math.min(retryAfter, 5) * 1000 : 500 * i);
    } catch (err) {
      console.error(`[telegram] сүлжээний алдаа (оролдлого ${i}):`, err.message);
      await sleep(500 * i);
    }
  }
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
