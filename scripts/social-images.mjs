// Deterministic branded cards, with no project screenshots or invitation credentials.
import { readFileSync, mkdirSync } from 'node:fs';
import sharp from 'sharp';
const root = new URL('../', import.meta.url);
const source = readFileSync(new URL('packages/canvas/src/ui/Logo.tsx', root), 'utf8');
const path = /const D =\s*"([^"]+)"/.exec(source)?.[1];
if (!path) throw Error('Avec wordmark missing');
const output = new URL('packages/canvas/public/social/', root); mkdirSync(output, { recursive: true });
for (const invite of [false, true]) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
    <defs><pattern id="dots" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="#363636"/></pattern></defs>
    <rect width="1200" height="630" fill="#191919"/><rect width="1200" height="630" fill="url(#dots)"/>
    <svg x="72" y="65" width="260" height="93" viewBox="38 38 1000 357" fill="#f5f5f7"><g transform="translate(38 38)"><path d="${path}" transform="translate(916.59765625,10.95703125)"/></g></svg>
    <text x="72" y="315" fill="#f5f5f7" font-family="Helvetica,Arial,sans-serif" font-size="57" font-weight="600">${invite ? 'You’re invited.' : 'A project, together.'}</text>
    <text x="74" y="371" fill="#a1a1a6" font-family="Helvetica,Arial,sans-serif" font-size="25">Screens. Feedback. Progress.</text>
    <rect x="74" y="467" width="${invite ? 234 : 217}" height="52" rx="26" fill="#f5f5f7"/><text x="99" y="500" fill="#191919" font-family="Helvetica,Arial,sans-serif" font-size="22">${invite ? 'Join the project' : 'Open project'} →</text>
    <rect x="790" y="93" width="290" height="420" rx="22" fill="#252525" stroke="#4b4b4b"/>
    <rect x="819" y="128" width="232" height="152" rx="12" fill="#c07959"/>
    <path d="M841 249l46-57 39 34 48-65 54 88" fill="none" stroke="#eec7ad" stroke-width="8" stroke-linejoin="round"/>
    <rect x="819" y="313" width="153" height="12" rx="6" fill="#d1d1d1"/>
    <rect x="819" y="341" width="215" height="9" rx="4" fill="#636366"/><rect x="819" y="363" width="180" height="9" rx="4" fill="#636366"/>
    <rect x="819" y="413" width="112" height="42" rx="21" fill="#393939"/>
    <circle cx="790" cy="285" r="23" fill="#2997ff"/><text x="783" y="293" fill="white" font-family="Arial" font-size="23">1</text>
    <text x="1030" y="578" fill="#a1a1a6" font-family="Helvetica,Arial,sans-serif" font-size="20">avec.dev</text>
  </svg>`;
  await sharp(Buffer.from(svg)).png().toFile(new URL(`${invite ? 'invite' : 'project'}-v1.png`, output).pathname);
}
