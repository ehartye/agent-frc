// The Agent FRC mark: a swerve chassis with a spark at its center. It is inline so that offline pages need no file.
// The page templates hold the same two strings; test/brand-mark.test.mjs keeps them equal.
const CHASSIS = 'M197.3 88H314.7A86 86 0 0 0 424 197.3V314.7A86 86 0 0 0 314.7 424H197.3A86 86 0 0 0 88 314.7V197.3A86 86 0 0 0 197.3 88Z' +
  'M256 134Q286 226 378 256Q286 286 256 378Q226 286 134 256Q226 226 256 134Z';
const SPARK = 'M256 168Q270 242 344 256Q270 270 256 344Q242 270 168 256Q242 242 256 168Z';
const WHEELS = 'M86.3 145.7 145.7 86.3M366.3 86.3 425.7 145.7M425.7 366.3 366.3 425.7M145.7 425.7 86.3 366.3';
const shapes = `<path fill='#fff' fill-rule='evenodd' d='${CHASSIS}'/><path fill='#ff8c42' d='${SPARK}'/>` +
  `<path stroke='#ff8c42' stroke-width='54' stroke-linecap='round' d='${WHEELS}'/>`;

export const BRAND_MARK = `<svg class="site-mark" viewBox="56 56 400 400" aria-hidden="true">${shapes}</svg>`;

const icon = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'><rect width='512' height='512' rx='96' fill='#142f63'/>${shapes}</svg>`;
export const BRAND_ICON = `<link rel="icon" href="data:image/svg+xml,${icon.replace(/[%#<>]/g, c => encodeURIComponent(c))}">`;
