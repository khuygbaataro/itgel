import { getAvailability } from '../src/availability.js';
import { renderSeatmapPng } from '../src/seatmap.js';

/**
 * Ширээний зураг одоогийн төлвөөр: https://itgel.vercel.app/api/seatmap
 * Бот Messenger-т ?v=<төлөв> залгаж илгээдэг (төлөв өөрчлөгдөхөд Facebook шинэ зургийг татна).
 * Дүүрсэн ширээ саарал, хэсэгчлэн сул ширээнд үлдсэн суудлын тоо. Хувийн мэдээлэл агуулахгүй.
 */
export async function GET() {
  try {
    const av = await getAvailability();
    const png = await renderSeatmapPng(av);
    return new Response(png, {
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=30, s-maxage=30' },
    });
  } catch (err) {
    console.error('[seatmap] зураг зурж чадсангүй:', err);
    return new Response('seatmap error', { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
