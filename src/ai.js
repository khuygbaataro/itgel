import OpenAI from 'openai';
import { config } from './config.js';
import { buildInstructions } from './prompt.js';

let client;
function getClient() {
  if (!client) client = new OpenAI({ apiKey: config.openaiApiKey });
  return client;
}

export const TOOLS = [
  {
    type: 'function',
    name: 'share_booking_link',
    description: 'Захиалгын линкийг таны хариултын дараа тусдаа мессежээр илгээнэ. Хэрэглэгч захиалах сонирхолтой болсон үед дууд.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    type: 'function',
    name: 'send_photos',
    description: 'Зураг илгээнэ: poster = эвентийн постер (уран бүтээлчид, огноо), venue = B Event Hall танхимын зургууд, seatmap = ширээний байршлын зураг (A/B бүс, тайз).',
    parameters: {
      type: 'object',
      properties: { set: { type: 'string', enum: ['poster', 'venue', 'seatmap'] } },
      required: ['set'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    type: 'function',
    name: 'handoff_to_operator',
    description: 'Яриаг хүн оператор руу шилжүүлнэ. Бот тэр хэрэглэгчид түр хариулахаа зогсооно.',
    parameters: {
      type: 'object',
      properties: { reason: { type: 'string', description: 'Шилжүүлж буй шалтгаан, товч' } },
      required: ['reason'],
      additionalProperties: false,
    },
    strict: true,
  },
];

/**
 * Хэрэглэгчийн мессежэнд хариулт гаргана.
 * @param {{role:'user'|'assistant', content:string}[]} history өмнөх яриа (сүүлийн мессеж орсон)
 * @returns {Promise<{text:string, actions:{name:string, args:object}[]}>}
 */
export async function generateReply(history, { openai = getClient(), now = new Date() } = {}) {
  const instructions = buildInstructions(now);
  const actions = [];
  let texts = [];

  let response = await openai.responses.create({
    model: config.openaiModel,
    instructions,
    input: history.map((m) => ({ role: m.role, content: m.content })),
    tools: TOOLS,
  });

  // Хэрэгсэл дуудсан бол үр дүнг буцааж өгөөд эцсийн текстийг авна (дээд тал нь 3 удаа)
  for (let i = 0; i < 3; i++) {
    if (response.output_text) texts.push(response.output_text);
    const calls = (response.output || []).filter((o) => o.type === 'function_call');
    if (calls.length === 0) break;

    const outputs = calls.map((call) => {
      let args = {};
      try { args = JSON.parse(call.arguments || '{}'); } catch { /* ignore */ }
      actions.push({ name: call.name, args });
      return { type: 'function_call_output', call_id: call.call_id, output: toolResult(call.name) };
    });

    response = await openai.responses.create({
      model: config.openaiModel,
      instructions,
      previous_response_id: response.id,
      input: outputs,
      tools: TOOLS,
    });
  }
  if (response.output_text && !texts.includes(response.output_text)) texts.push(response.output_text);

  return { text: texts.join('\n\n').trim(), actions };
}

function toolResult(name) {
  switch (name) {
    case 'share_booking_link': return 'Линк таны хариултын дараа тусдаа мессежээр очно. Линкийг текстэд дахин бүү бич.';
    case 'send_photos': return 'Зураг илгээгдэнэ.';
    case 'handoff_to_operator': return 'Оператор руу шилжүүллээ. Хэрэглэгчид оператор удахгүй хариулна гэж богино хэл.';
    default: return 'ok';
  }
}
