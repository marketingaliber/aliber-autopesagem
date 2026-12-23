// CORES DA MARCA (0.3.8, pedido do dono): o técnico escolhe a LOGO do restaurante e a tela do quiosque ganha as
// cores dela. Aqui só tem conta (sem Electron): ler as cores da logo (pixels RGBA) e montar o tema da tela a
// partir de uma cor. A tela continua ESCURA (lida a 2-3 m, letras claras) — a cor da logo vira o tom do fundo e a
// cor de destaque (barra da balança, boas-vindas). Verde/amarelo/vermelho continuam sendo ok/aviso/erro.

const lim = (v, a, b) => Math.min(b, Math.max(a, v));

export function hexParaRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
export const corValida = (hex) => !!hexParaRgb(hex);
export const rgbParaHex = ({ r, g, b }) => "#" + [r, g, b].map((v) => Math.round(lim(v, 0, 255)).toString(16).padStart(2, "0")).join("");

export function rgbParaHsl({ r, g, b }) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return { h, s: lim(s, 0, 1), l };
}

export function hslParaRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}
const hsl = (h, s, l) => rgbParaHex(hslParaRgb(h, lim(s, 0, 1), lim(l, 0, 1)));

/** Luminância relativa (WCAG) e contraste entre duas cores (1 a 21; texto grande pede 3, texto normal 4,5). */
export function luminancia(c) {
  const { r, g, b } = typeof c === "string" ? hexParaRgb(c) : c;
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
export function contraste(a, b) {
  const la = luminancia(a), lb = luminancia(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
const dist = (a, b) => Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);

/**
 * Cores de uma logo. px = pixels RGBA (4 bytes por pixel, sem alfa pré-multiplicado), w x h (a logo já reduzida,
 * ~100 px). Devolve:
 *   cores: até 6 cores da logo, a mais "da marca" primeiro (viva e com bastante área; preto, branco e cinza
 *          valem menos), { hex, fracao, s, l };
 *   transparente: a logo tem fundo transparente (PNG recortado);
 *   fundo: cor do fundo da logo quando ela NÃO é transparente (ex.: JPG com fundo branco) — não entra nas cores;
 *   escura: boa parte do desenho é escuro (sumiria no fundo escuro do quiosque sem uma "placa" clara atrás).
 */
export function extrairPaleta(px, w, h) {
  const n = w * h;
  const pega = (i) => ({ r: px[i * 4], g: px[i * 4 + 1], b: px[i * 4 + 2], a: px[i * 4 + 3] });
  // fundo: a cor que domina a BORDA da imagem
  const borda = new Map();
  let bordaTotal = 0, bordaOpaca = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x > 0 && y > 0 && x < w - 1 && y < h - 1) continue;
    const p = pega(y * w + x);
    bordaTotal++;
    if (p.a < 128) continue;
    bordaOpaca++;
    const k = ((p.r >> 3) << 10) | ((p.g >> 3) << 5) | (p.b >> 3);
    const o = borda.get(k) || { n: 0, r: 0, g: 0, b: 0 };
    o.n++; o.r += p.r; o.g += p.g; o.b += p.b;
    borda.set(k, o);
  }
  const transparente = bordaTotal > 0 && (bordaTotal - bordaOpaca) / bordaTotal >= 0.5;
  let fundo = null;
  if (!transparente && bordaTotal) {
    // a cor mais comum da borda e as vizinhas dela (JPG tem ruído no fundo)
    const top = [...borda.values()].sort((a, b) => b.n - a.n)[0];
    if (top) {
      const c0 = { r: top.r / top.n, g: top.g / top.n, b: top.b / top.n };
      let soma = 0;
      for (const o of borda.values()) if (dist({ r: o.r / o.n, g: o.g / o.n, b: o.b / o.n }, c0) < 30) soma += o.n;
      if (soma >= 0.55 * bordaTotal) fundo = c0;
    }
  }
  // cores do desenho (sem o fundo), agrupadas
  const grupos = new Map();
  let conteudo = 0, escuros = 0;
  for (let i = 0; i < n; i++) {
    const p = pega(i);
    if (p.a < 128) continue;
    if (fundo && dist(p, fundo) < 42) continue;
    conteudo++;
    if (luminancia(p) < 0.06) escuros++;           // ~ abaixo de #444 (preto, azul-marinho, marrom escuro)
    const k = ((p.r >> 4) << 8) | ((p.g >> 4) << 4) | (p.b >> 4);
    const o = grupos.get(k) || { n: 0, r: 0, g: 0, b: 0 };
    o.n++; o.r += p.r; o.g += p.g; o.b += p.b;
    grupos.set(k, o);
  }
  const blocos = [];
  for (const o of [...grupos.values()].sort((a, b) => b.n - a.n)) {
    const c = { r: o.r / o.n, g: o.g / o.n, b: o.b / o.n };
    const perto = blocos.find((x) => dist(x.c, c) < 48);
    if (perto) { const t = perto.n + o.n; perto.c = { r: (perto.c.r * perto.n + c.r * o.n) / t, g: (perto.c.g * perto.n + c.g * o.n) / t, b: (perto.c.b * perto.n + c.b * o.n) / t }; perto.n = t; }
    else if (blocos.length < 16) blocos.push({ c, n: o.n });
  }
  const cores = blocos.map((x) => {
    const { s, l } = rgbParaHsl(x.c);
    const fracao = conteudo ? x.n / conteudo : 0;
    const viva = s * (1 - Math.abs(2 * l - 1));                // "croma": 0 = cinza/preto/branco
    let nota = fracao * (0.12 + viva * 1.8);
    if (l < 0.1 || l > 0.94) nota *= 0.25;                     // quase preto / quase branco: só se não houver outra
    return { hex: rgbParaHex(x.c), fracao: Math.round(fracao * 1000) / 1000, s: Math.round(s * 100) / 100, l: Math.round(l * 100) / 100, nota };
  }).filter((c) => c.fracao >= 0.01).sort((a, b) => b.nota - a.nota).slice(0, 6).map(({ nota, ...c }) => c);
  // escura: letras/desenho escuros (6% do desenho já somem no fundo escuro do quiosque)
  return { cores, transparente, fundo: fundo ? rgbParaHex(fundo) : null, escura: conteudo > 0 && escuros / conteudo > 0.06, pixels: conteudo };
}

/**
 * "Placa" atrás da logo no quiosque (fundo escuro): logo com fundo próprio (JPG branco) = cartão com a cor do
 * fundo dela; logo transparente com desenho escuro (letras pretas) = cartão branco; logo transparente e clara =
 * sem cartão. "" = sem placa.
 */
export function placaDaLogo(p) {
  if (!p) return "";
  if (!p.transparente && p.fundo) return p.fundo;
  if (p.escura) return "#ffffff";
  return "";
}

/** Cor sugerida para a tela: a primeira da paleta (a mais "da marca"). */
export const corSugerida = (p) => p?.cores?.[0]?.hex || "";

/**
 * Tema do quiosque a partir de uma cor: variáveis CSS da tela (quiosque.html). Fundo bem escuro no tom da cor,
 * destaque = a própria cor clareada até ter contraste com o fundo (≥ 4,5). Cor cinza/preta/branca = tema neutro
 * (grafite). null = cor inválida (o quiosque fica com as cores da Aliber).
 */
export function temaDaCor(hex) {
  const rgb = hexParaRgb(hex);
  if (!rgb) return null;
  const c = rgbParaHsl(rgb);
  const neutra = c.s < 0.12 || c.l < 0.06 || c.l > 0.96;
  // cinza / preto / branco: grafite levemente azulado (sem tom avermelhado do matiz 0)
  const h = neutra ? 215 : c.h, s = neutra ? 0.1 : c.s, l = neutra ? 0.8 : c.l;
  const sf = neutra ? 0.1 : lim(0.16 + s * 0.42, 0.18, 0.55);       // saturação do fundo (não "grita")
  const bg = hsl(h, sf, 0.11);
  let dl = lim(l, 0.56, neutra ? 0.82 : 0.74);
  const ds = neutra ? 0.12 : Math.max(0.55, s);
  let destaque = hsl(h, ds, dl);
  while (contraste(destaque, bg) < 4.5 && dl < 0.9) { dl += 0.02; destaque = hsl(h, ds, dl); }
  const { r, g, b } = hexParaRgb(bg);
  return {
    "--bg": bg,
    "--bg2": hsl(h, sf, 0.18),
    "--painel": hsl(h, sf * 0.9, 0.155),
    "--linha": hsl(h, sf * 0.85, 0.3),
    "--trilho": hsl(h, sf, 0.07),
    "--destaque": destaque,
    "--fg": hsl(h, neutra ? 0.04 : 0.3, 0.97),
    "--mut": hsl(h, neutra ? 0.05 : lim(0.1 + s * 0.25, 0.1, 0.32), 0.76),
    "--espera": `rgba(${r},${g},${b},.94)`,
  };
}

/** Variáveis que o tema muda (o quiosque limpa estas ao voltar para as cores da Aliber). */
export const VARIAVEIS_TEMA = ["--bg", "--bg2", "--painel", "--linha", "--trilho", "--destaque", "--fg", "--mut", "--espera"];
