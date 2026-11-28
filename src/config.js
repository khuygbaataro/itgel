const env = process.env;

export const config = {
  openaiApiKey: env.OPENAI_API_KEY,
  openaiModel: env.OPENAI_MODEL || 'gpt-6.1-terra',

  fbAppId: env.FB_APP_ID,
  fbAppSecret: env.FB_APP_SECRET,
  fbPageAccessToken: env.FB_PAGE_ACCESS_TOKEN,
  fbVerifyToken: env.FB_VERIFY_TOKEN,
  graphApiVersion: env.GRAPH_API_VERSION || 'v23.0',

  publicBaseUrl: (env.PUBLIC_BASE_URL || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : '')).replace(/\/$/, ''),

  redisUrl: env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL,
  redisToken: env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN,

  operatorPauseHours: Number(env.OPERATOR_PAUSE_HOURS || 12),
  historyMaxMessages: 20,
  historyTtlDays: 7,
};

export const EVENT = {
  bookingUrl: 'https://www.itgelevent.mn/events/690fdd48-b2e6-42cc-8ea7-877a2b0c7d78#booking',
  mapUrl: 'https://maps.app.goo.gl/89zaoHkV8UF4zUyX7',
  phones: ['8511-1381', '9941-1272'],
  phoneE164: '+97685111381',
};

/** Илгээх зургийн багцууд (public/images доторх файлууд) */
export const PHOTO_SETS = {
  poster: ['poster.jpg'],
  venue: ['venue-1.jpg', 'venue-2.jpg', 'venue-5.jpg'],
  seatmap: ['seatmap.png'],
};
