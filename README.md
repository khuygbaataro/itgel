# Ганган Өвөл — Messenger AI чатбот

Итгэл Entertainment-ийн Facebook page-д "Ганган Өвөл" нэгдсэн цэнгүүний (2026.12.25, B Event Hall) талаар асуусан хүмүүст AI хариулж, ширээ захиалах линк рүү хөтөлнө.

```
Messenger → Facebook Webhook → Vercel (api/webhook.js) → OpenAI (data/event.md мэдээллийн сантай) → Send API → Messenger
```

## Бүтэц

| Файл | Үүрэг |
|---|---|
| `data/event.md` | **Мэдээллийн сан** — үнэ, цаг, уран бүтээлчид, цэс. Мэдээлэл өөрчлөгдвөл зөвхөн үүнийг засна |
| `src/prompt.js` | Ботын зан төлөв: найрсаг өнгө, борлуулалт, үнэн байх дүрэм, операторт шилжүүлэх нөхцөл |
| `src/ai.js` | OpenAI Responses API + хэрэгслүүд (захиалгын товч, зураг, оператор) |
| `src/bot.js` | Мессеж боловсруулах гол логик |
| `src/messenger.js` | Facebook Send API |
| `src/store.js` | Ярианы түүх, операторын төлөв (Upstash Redis) |
| `api/webhook.js` | Vercel function — webhook |
| `public/images/` | Постер, танхимын зураг, ширээний зураг |
| `scripts/chat.js` | Терминал дээр турших |
| `scripts/setup-profile.js` | "Эхлэх" товч, мэндчилгээ, цэс тохируулах |

## Ботын ажиллагаа

- Яг хүн шиг богино, найрсаг, кирилл монголоор бичнэ. Латинаар бичсэнийг ойлгоно. Мессеж доор товч гаргахгүй.
- Хүний тоог хэлбэл нийт үнийг бодож, захиалгын линкийг энгийн текстээр явуулна.
- Постер, танхимын зураг, ширээний байршлын зураг илгээж чадна.
- Мэдээллийн санд байхгүй зүйлийг зохиохгүй. Утасны дугаар өгөх эсвэл операторт шилжүүлнэ.
- **Операторт шилжүүлэх:** хэрэглэгч хүсвэл, төлбөр/буцаалт/захиалга өөрчлөх, гомдол гарвал → бот тэр хүнд **12 цаг** чимээгүй болно.
- Page-ийн админ Meta Business Suite inbox-оос **өөрөө хариулбал** бот автоматаар тэр хүнд чимээгүй болно.
- Хэрэглэгч цэснээс "🤖 AI туслахтай ярих" дарвал бот дахин идэвхжинэ.

## 1. Локал дээр турших

```powershell
copy .env.example .env
```
`.env` файлд `OPENAI_API_KEY`-ээ бичээд:
```powershell
npm run chat
```

```powershell
npm test
```

## 2. Vercel дээр байршуулах

1. Энэ repo-г GitHub руу push хийгээд Vercel дээр **Add New → Project**-оор import хийнэ (Framework: **Other**).
2. **Storage → Upstash Redis** (Marketplace) үүсгээд project-доо холбоно — Redis-ийн env хувьсагчууд автоматаар орно.
3. **Settings → Environment Variables** дээр `.env.example`-д байгаа утгуудыг оруулна:
   `OPENAI_API_KEY`, `OPENAI_MODEL`, `FB_APP_ID`, `FB_APP_SECRET`, `FB_PAGE_ACCESS_TOKEN`, `FB_VERIFY_TOKEN`, `PUBLIC_BASE_URL`.
4. Redeploy хийнэ. Webhook хаяг: `https://<таны-project>.vercel.app/api/webhook`

## 3. Meta (Facebook) тохиргоо

1. developers.facebook.com → таны app → **Messenger → Messenger API Settings**.
2. **Access Tokens:** Итгэл Entertainment page-ээ холбоод **Page access token** үүсгэнэ → `FB_PAGE_ACCESS_TOKEN`.
3. **Webhooks:** Callback URL = `https://<таны-project>.vercel.app/api/webhook`, Verify token = `FB_VERIFY_TOKEN`-д бичсэн утга → **Verify and save**.
4. Page дээр дараах webhook field-үүдийг **Subscribe** хийнэ: `messages`, `messaging_postbacks`, `message_echoes`.
5. "Эхлэх" товч, мэндчилгээ, цэсийг тохируулна (`.env`-д token байхад):
   ```powershell
   npm run setup-profile
   ```
6. **Чухал — App Review:** App Development горимд байхад зөвхөн app-д эрхтэй хүмүүс (admin, developer, tester) ботод бичиж чадна. Олон нийтэд нээхийн тулд `pages_messaging` эрхийг **Advanced Access**-тэй болгож App Review өгөөд, app-аа **Live** болгоно. Хянах хугацаа хэд хоног болдог тул эрт эхлүүлээрэй.

## Мэдээлэл шинэчлэх

`data/event.md`-г засаад commit/push хийхэд Vercel автоматаар дахин deploy хийнэ.
