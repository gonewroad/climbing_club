/* ===========================================================
   make-wordmark.mjs — 첫 화면 오른쪽 질감 글자 심볼(assets/img/kraken-climb.svg)을 만듭니다.
   글자를 Pretendard Black 의 외곽선(path)으로 바꾸고, 글자마다 SVG 필터로 질감을 입힙니다.
   글꼴을 불러오지 않아도 똑같이 보이고, 그림 파일이 아니라 브라우저가 그려서 선명합니다.

   다시 만들 때 (글자 · 색 · 질감을 바꿀 때):
     npm install --no-save opentype.js@1.3.4 pretendard@1.3.9
     node scripts/make-wordmark.mjs
   색만 바꿀 때는 SVG 파일 안의 fill / stroke 색을 직접 고쳐도 됩니다.
   =========================================================== */

import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const FONT = process.env.WORDMARK_FONT || "node_modules/pretendard/dist/public/static/Pretendard-Black.otf";
const OUT = "assets/img/kraken-climb.svg";

/* ---------- 질감 (C안 · 믹스 질감) ---------- */

const TEXTURES = {
  felt: { freq: 1.6, oct: 2, seed: 4, edge: 6, puff: 10, bump: 0.38, scale: 8, spec: 0.06, diffuse: 1.3, elev: 44 },
  sand: { freq: 1.3, oct: 2, seed: 2, edge: 1.2, puff: 11, bump: 0.2, scale: 9, spec: 0.4, diffuse: 1.25, elev: 44, speck: 0.9, speckColor: "#3a2a18" },
  moss: { freq: 1.4, oct: 2, seed: 5, edge: 9, puff: 7, bump: 0.9, scale: 6, spec: 0.05, diffuse: 1.35, elev: 44 },
  clay: { freq: 0.4, oct: 2, seed: 8, edge: 1.5, puff: 10, bump: 0.18, scale: 8, spec: 0.18, diffuse: 1.25, elev: 44, crack: 0.05, crackColor: "#4a2a1c" },
  fiber: { type: "turbulence", freq: "0.02 0.07", oct: 3, seed: 3, edge: 3, puff: 9, bump: 0.7, scale: 7, spec: 0.15, diffuse: 1.3, elev: 44 },
  stone: { freq: 0.06, oct: 4, seed: 11, edge: 2.5, puff: 9, bump: 0.9, scale: 8, spec: 0.25, diffuse: 1.25, elev: 44 },
};

// [글자, 색, 질감] — 색은 채도를 낮춘 톤
const LINES = [
  [["K", "#5b7c86", "felt"], ["R", "#b8956a", "sand"], ["A", "#6f8a58", "moss"], ["K", "#b5603c", "clay"], ["E", "#5f7f8a", "fiber"], ["N", "#8d8780", "stone"]],
  [["C", "#b5603c", "clay"], ["L", "#5b7c86", "felt"], ["I", "#6f8a58", "moss"], ["M", "#b8956a", "sand"], ["B", "#8d8780", "stone"]],
];

const SIZE = 120; // 글자 크기 (SVG 안 단위)
const GAP = 6; // 글자 사이
const LINE_GAP = 10; // 줄 사이
const STROKE = SIZE * 0.055; // 같은 색 테두리로 글자를 두껍고 둥글게
const PAD = 24;

/* ---------- 질감 필터: 노이즈 → 높이 → 조명 ---------- */

function filter(id, o) {
  const crack = o.crack
    ? `<feTurbulence type="turbulence" baseFrequency="${o.crack}" numOctaves="2" seed="${o.seed + 7}" result="cn"/>
      <feColorMatrix in="cn" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 0" result="cnA"/>
      <feComponentTransfer in="cnA" result="crack"><feFuncA type="discrete" tableValues="1 ${"0 ".repeat(31).trim()}"/></feComponentTransfer>
      <feComposite in="height0" in2="crack" operator="arithmetic" k2="1" k3="-0.9" result="height"/>`
    : `<feComposite in="height0" in2="height0" operator="arithmetic" k2="1" result="height"/>`;
  const crackPaint = o.crack
    ? `<feComposite in="crack" in2="shape" operator="in" result="crackIn"/>
      <feFlood flood-color="${o.crackColor}" flood-opacity="0.7"/>
      <feComposite in2="crackIn" operator="in" result="crackCol"/>`
    : "";
  const speck = o.speck
    ? `<feTurbulence type="fractalNoise" baseFrequency="${o.speck}" numOctaves="1" seed="${o.seed + 3}" result="sn"/>
      <feColorMatrix in="sn" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0" result="snA"/>
      <feComponentTransfer in="snA" result="dots"><feFuncA type="discrete" tableValues="${"0 ".repeat(19)}1"/></feComponentTransfer>
      <feComposite in="dots" in2="shape" operator="in" result="dotsIn"/>
      <feFlood flood-color="${o.speckColor}" flood-opacity="0.5"/>
      <feComposite in2="dotsIn" operator="in" result="speckCol"/>`
    : "";
  const elev = o.elev || 52;
  return `<filter id="${id}" x="-20%" y="-20%" width="145%" height="150%" color-interpolation-filters="sRGB">
      <feTurbulence type="${o.type || "fractalNoise"}" baseFrequency="${o.freq}" numOctaves="${o.oct || 3}" seed="${o.seed}" result="noise"/>
      <feDisplacementMap in="SourceGraphic" in2="noise" scale="${o.edge}" xChannelSelector="R" yChannelSelector="G" result="shape"/>
      <feGaussianBlur in="shape" stdDeviation="${o.puff}" result="puff"/>
      <feColorMatrix in="noise" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 0" result="nA"/>
      <feComposite in="puff" in2="nA" operator="arithmetic" k2="1" k3="${o.bump}" k4="${-o.bump / 2}" result="height0"/>
      ${crack}
      <feDiffuseLighting in="height" surfaceScale="${o.scale}" diffuseConstant="${o.diffuse || 1.25}" lighting-color="#fff" result="light"><feDistantLight azimuth="235" elevation="${elev}"/></feDiffuseLighting>
      <feSpecularLighting in="height" surfaceScale="${o.scale}" specularConstant="${o.spec || 0.2}" specularExponent="${o.specExp || 16}" lighting-color="#fff" result="specl"><feDistantLight azimuth="235" elevation="${elev + 6}"/></feSpecularLighting>
      <feBlend in="shape" in2="light" mode="multiply" result="lit"/>
      <feComposite in="lit" in2="shape" operator="in" result="litIn"/>
      <feComposite in="specl" in2="shape" operator="in" result="specIn"/>
      <feComposite in="litIn" in2="specIn" operator="arithmetic" k2="1" k3="1" result="surf"/>
      ${crackPaint}${speck}
      <feGaussianBlur in="shape" stdDeviation="5" result="sb"/>
      <feOffset in="sb" dx="4" dy="9" result="so"/>
      <feFlood flood-color="#000" flood-opacity="0.65"/>
      <feComposite in2="so" operator="in" result="shadow"/>
      <feMerge><feMergeNode in="shadow"/><feMergeNode in="surf"/>${o.crack ? '<feMergeNode in="crackCol"/>' : ""}${o.speck ? '<feMergeNode in="speckCol"/>' : ""}</feMerge>
    </filter>`;
}

/* ---------- 글자 배치 ---------- */

const opentype = require("opentype.js");
const font = opentype.loadSync(FONT);
const scale = SIZE / font.unitsPerEm;

let y = PAD + SIZE * 0.86;
let maxW = 0;
const rows = LINES.map((line) => {
  let x = PAD + STROKE / 2;
  const letters = line.map(([ch, color, tex]) => {
    const glyph = font.charToGlyph(ch);
    const item = { ch, color, tex, x, y };
    x += glyph.advanceWidth * scale + GAP + STROKE;
    return item;
  });
  const width = x - GAP - PAD;
  maxW = Math.max(maxW, width);
  y += SIZE * 0.92 + LINE_GAP;
  return { letters, width };
});

const height = y - SIZE * 0.92 - LINE_GAP + SIZE * 0.2 + PAD + 12;
const width = maxW + PAD * 2 + 10;

const paths = rows
  .flatMap(({ letters, width: w }) => {
    const shift = (maxW - w) / 2; // 줄마다 가운데 정렬
    return letters.map((l) => {
      const d = font.getPath(l.ch, l.x + shift, l.y, SIZE).toPathData(1);
      return `  <path d="${d}" fill="${l.color}" stroke="${l.color}" stroke-width="${STROKE.toFixed(1)}" stroke-linejoin="round" paint-order="stroke" filter="url(#wm-${l.tex})"/>`;
    });
  })
  .join("\n");

const defs = Object.entries(TEXTURES)
  .map(([k, o]) => filter(`wm-${k}`, o))
  .join("\n    ");

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width.toFixed(0)} ${height.toFixed(0)}" width="${width.toFixed(0)}" height="${height.toFixed(0)}">
  <!-- scripts/make-wordmark.mjs 로 만든 파일입니다 -->
  <defs>
    ${defs}
  </defs>
${paths}
</svg>
`;
writeFileSync(OUT, svg);
console.log(`${OUT} 를 만들었습니다 (${width.toFixed(0)}×${height.toFixed(0)}, ${(svg.length / 1024).toFixed(1)}KB)`);
