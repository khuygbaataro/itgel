import OpenAI from 'openai';
import { config } from './config.js';
import { buildInstructions } from './prompt.js';

let client;
function getClient() {
  if (!client) client = new OpenAI({ apiKey: config.openaiApiKey, timeout: 30000, maxRetries: 1 });
  return client;
}

const tablesSchema = {
  type: 'array',
  items: { type: 'integer' },
  description: 'Ширээний дугаар(ууд), 1–40. 12 хүртэл хүнд 1 ширээ; 13–24 хүнд 2, 25–36 хүнд 3, 37–48 хүнд 4 ширээ (нэг бүсийн, огт захиалгагүй).',
};

export const TOOLS = [
  {
    type: 'function',
    name: 'check_booking',
    description: 'Ширээ, хүний тоог шалгаж нийт үнийг бодно. Захиалгыг баталгаажуулахаар асуухаас ӨМНӨ заавал дууд. Юу ч бүртгэхгүй.',
    parameters: {
      type: 'object',
      properties: { tables: tablesSchema, people: { type: 'integer', description: 'Нийт хүний тоо' } },
      required: ['tables', 'people'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    type: 'function',
    name: 'submit_booking_request',
    description: 'Ширээг захиална (хариуд юу болсныг хэлнэ). Зөвхөн хэрэглэгч ширээ, хүний тоо, нэр, утсаа өгч, нэгтгэлийг "тийм/зөв" гэж баталгаажуулсны ДАРАА нэг л удаа дууд.',
    parameters: {
      type: 'object',
      properties: {
        tables: tablesSchema,
        people: { type: 'integer', description: 'Нийт хүний тоо' },
        name: { type: 'string', description: 'Захиалагчийн нэр, хэрэглэгчийн хэлснээр (вэбсайтад энэ нэрээр бүртгэгдэнэ)' },
        phone: { type: 'string', description: 'Хэрэглэгчийн утасны дугаар, бичсэнээр нь' },
      },
      required: ['tables', 'people', 'name', 'phone'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    type: 'function',
    name: 'check_booking_status',
    description: 'Захиалгын кодоор (жишээ нь ITG07-4321) төлөв шалгана: төлбөр хүлээгдэж байна / баталгаажсан / цуцлагдсан.',
    parameters: {
      type: 'object',
      properties: { reference: { type: 'string', description: 'Захиалгын код' } },
      required: ['reference'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    type: 'function',
    name: 'send_photos',
    description: 'Зураг илгээнэ: seatmap = ширээний байршлын зураг (захиалга авахад), poster = эвентийн постер, venue = танхимын зургууд.',
    parameters: {
      type: 'object',
      properties: { set: { type: 'string', enum: ['seatmap', 'poster', 'venue'] } },
      required: ['set'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    type: 'function',
    name: 'share_booking_link',
    description: 'Вэбсайтын онлайн захиалгын линкийг илгээнэ. Зөвхөн хэрэглэгч өөрөө онлайнаар захиалъя гэвэл.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    type: 'function',
    name: 'handoff_to_operator',
    description: 'Яриаг хүн менежер рүү шилжүүлнэ. Бот тэр хэрэглэгчид түр хариулахаа зогсооно.',
    parameters: {
      type: 'object',
      properties: { reason: { type: 'string', description: 'Шилжүүлж буй шалтгаан, товч' } },
      required: ['reason'],
      additionalProperties: false,
    },
    strict: true,
  },
];

const MAX_TOOL_ROUNDS = 5;

/**
 * Хэрэглэгчийн мессежэнд хариулт гаргана.
 * @param {{role:'user'|'assistant', content:string}[]} history өмнөх яриа (сүүлийн мессеж орсон)
 * @param {{executeTool: (name:string, args:object) => Promise<string>, availability?: import('./availability.js').Availability, fullTables?: number[], openai?: any, now?: Date}} opts
 * @returns {Promise<{text:string}>}
 */
export async function generateReply(history, { executeTool, availability, fullTables = [], openai = getClient(), now = new Date() }) {
  const instructions = buildInstructions(now, { availability, fullTables });
  const texts = [];

  let response = await openai.responses.create({
    model: config.openaiModel,
    instructions,
    input: history.map((m) => ({ role: m.role, content: m.content })),
    tools: TOOLS,
  });

  for (let round = 0; ; round++) {
    if (response.output_text) texts.push(response.output_text);
    const calls = (response.output || []).filter((o) => o.type === 'function_call');
    if (calls.length === 0) break;
    if (round >= MAX_TOOL_ROUNDS) {
      console.warn('[ai] хэрэгсэл дуудах хязгаар хэтэрлээ');
      break;
    }

    const outputs = [];
    for (const call of calls) {
      let args = {};
      try { args = JSON.parse(call.arguments || '{}'); } catch { /* буруу JSON → хоосон */ }
      let output;
      try {
        output = await executeTool(call.name, args);
      } catch (err) {
        console.error(`[ai] ${call.name} алдаа:`, err);
        output = 'Системийн алдаа гарлаа. Хэрэглэгчээс уучлалт гуйгаад менежерийн утсыг өг.';
      }
      outputs.push({ type: 'function_call_output', call_id: call.call_id, output: String(output) });
    }

    response = await openai.responses.create({
      model: config.openaiModel,
      instructions,
      previous_response_id: response.id,
      input: outputs,
      tools: TOOLS,
    });
  }

  return { text: [...new Set(texts)].join('\n\n').trim() };
}
