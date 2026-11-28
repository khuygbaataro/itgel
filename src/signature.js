import crypto from 'node:crypto';

/**
 * Facebook-ээс ирсэн хүсэлтийн X-Hub-Signature-256 гарын үсгийг шалгана.
 * @param {string} rawBody хүсэлтийн түүхий body
 * @param {string|null} header "sha256=..." утга
 * @param {string} appSecret
 */
export function verifySignature(rawBody, header, appSecret) {
  if (!header || !header.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex');
  const given = header.slice('sha256='.length);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(given, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
