const env = process.env;

/** Тоон тохиргоо: буруу эсвэл хоосон бол анхны утгыг авна */
const positive = (v, d) => (Number(v) > 0 ? Number(v) : d);

const EVENT_ID = '690fdd48-b2e6-42cc-8ea7-877a2b0c7d78';
const EVENT_PAGE_URL = `https://www.itgelevent.mn/events/${EVENT_ID}`;

export const config = {
  openaiApiKey: env.OPENAI_API_KEY,
  openaiModel: env.OPENAI_MODEL || 'gpt-6.1-terra',

  fbAppId: env.FB_APP_ID,
  fbAppSecret: env.FB_APP_SECRET,
  fbPageAccessToken: env.FB_PAGE_ACCESS_TOKEN,
  fbVerifyToken: env.FB_VERIFY_TOKEN,
  graphApiVersion: env.GRAPH_API_VERSION || 'v23.0',

  telegramBotToken: env.TELEGRAM_BOT_TOKEN,
  telegramChatId: env.TELEGRAM_CHAT_ID,
  telegramWebhookSecret: env.TELEGRAM_WEBHOOK_SECRET,

  publicBaseUrl: (env.PUBLIC_BASE_URL || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : '')).replace(/\/$/, ''),
  /** Зургийн URL-д залгана — Facebook хуучин зургийг cache-лэхээс сэргийлнэ */
  assetVersion: (env.VERCEL_GIT_COMMIT_SHA || 'dev').slice(0, 7),

  redisUrl: env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL,
  redisToken: env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN,

  /** Хэрэглэгч "менежертэй ярих" гэвэл ажилтан бичих хүртэл бот хэдэн цаг хүлээх вэ */
  operatorPauseHours: positive(env.OPERATOR_PAUSE_HOURS, 12),
  /** Page-ийн ажилтан чатад бичсэнээс хойш бот хэдэн минут чимээгүй байх вэ (ажилтан бичих бүрт дахин тоологдоно) */
  agentPauseMinutes: positive(env.AGENT_PAUSE_MINUTES, 10),
  historyMaxMessages: 30,
  historyTtlDays: 7,
  /** Нэг хэрэглэгч 24 цагт хэдэн захиалгын хүсэлт илгээж болох вэ (spam-аас хамгаална) */
  maxBookingsPerDay: 5,

  /**
   * ITGEL чатбот API: ширээний төлөв ба захиалга вэбсайтын системд шууд бүртгэгдэнэ.
   * Түлхүүрийг ITGEL өгнө — зөвхөн env-д (Vercel → Settings → Environment Variables), git-д бүү оруул.
   * Түлхүүргүй бол бот вэбсайтын нийтийн хуудаснаас төлөв уншиж, захиалгыг менежерт (Telegram) дамжуулна.
   */
  itgelApiKey: env.ITGEL_API_KEY || '',
  itgelApiBase: (env.ITGEL_API_BASE || 'https://www.itgelevent.mn/api/chatbot').replace(/\/$/, ''),
  itgelEventId: env.ITGEL_EVENT_ID || EVENT_ID,

  /**
   * Вэбсайтын эвентийн хуудас (түлхүүргүй үед, эсвэл API унавал): ширээний бүтцийг эндээс, захиалгыг <origin>/api/table-bookings?event=<id>-аас уншина.
   * AVAILABILITY_URL=off бол сайтаас огт уншихгүй, зөвхөн /full жагсаалтаар ажиллана (тестэд).
   */
  availabilityUrl: env.AVAILABILITY_URL === 'off' ? '' : (env.AVAILABILITY_URL || EVENT_PAGE_URL),
  /** Ширээний төлвийг хэдэн секунд санах вэ */
  availabilityCacheSec: positive(env.AVAILABILITY_CACHE_SEC, 30),
};

export const EVENT = {
  bookingUrl: `${EVENT_PAGE_URL}#booking`,
  mapUrl: 'https://maps.app.goo.gl/89zaoHkV8UF4zUyX7',
  phones: ['8511-1381', '9941-1272'],
  /** Чатаар захиалга авахаа зогсоох цаг: 2026.12.25 18:00 (Улаанбаатар) = 10:00 UTC */
  bookingClosesAt: Date.UTC(2026, 11, 25, 10, 0),
};

/** Ширээ, бүс, үнийн дүрэм */
export const TABLES = {
  count: 40,
  zones: {
    A: { from: 1, to: 20, price: 440000 },
    B: { from: 21, to: 40, price: 400000 },
  },
  minPeople: 2,
  maxPerTable: 12,
  /** Олон ширээ нэг захиалгаар: 13–24 → 2, 25–36 → 3, 37–48 → 4 (нэг бүсийн, огт захиалгагүй ширээ) */
  maxTables: 4,
  /** Redis-д жагсаалт үүсээгүй үеийн дүүрсэн ширээнүүд (2026.11.30-ны ширээний зургаар) */
  defaultFullTables: [7, 8, 9, 16, 22, 23, 24],
};

/** Илгээх зургийн багцууд (public/images доторх файлууд) */
export const PHOTO_SETS = {
  poster: ['poster.jpg'],
  venue: ['venue-1.jpg', 'venue-2.jpg', 'venue-5.jpg'],
  seatmap: ['seatmap.png'],
};
