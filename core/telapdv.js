// ROBÔ NA TELA "COMANDAS" DO PDV+ — receita levantada no PDV+ 20.4.0 (12/2026), operando como um atendente:
//
//   Comandas: [Identificador] + Enter abre a comanda ("Comanda não encontrada" se não existir)
//   Comanda N: categoria "Todos" (a busca respeita a categoria marcada) > lupa > produto + Enter
//     - produto por unidade entra direto (1 UN); a busca fecha sozinha
//     - produto por kg abre o teclado "Quantidade": apagar, teclas dos gramas (4 5 2 = 0,452) e Enter
//     - código de 13 dígitos começando com 2 = etiqueta de balança no PDV+ ("Balança etiquetadora não
//       habilitada"): nesse caso busca pelo nome
//   CTRL+S salva e volta para a lista de Comandas (sem aviso)
//   Sair sem salvar: seta voltar > "Descartar e sair" — nada fica gravado
//
// Tudo é conferido lendo a tela (OCR do Windows) antes de cada passo. Qualquer surpresa ANTES do CTRL+S:
// descarta e devolve "nada lançado" (seguro repetir). Depois do CTRL+S quem decide é a conferência no banco.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { caminhoScript } from "./balanca.js";
import { ErroRobo } from "./robo.js";

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
export const norm = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/\s+/g, " ").trim();

/* ---------------- ajudante PowerShell (core/ps/robo.ps1) ---------------- */
export class AjudanteTela {
  constructor({ processos = "pdv_mais" } = {}) { this.processos = processos; this.proc = null; this.fila = new Map(); this.seq = 0; this.pronto = null; }

  iniciar() {
    if (this.proc) return this.pronto;
    if (process.platform !== "win32") throw new ErroRobo("O robô do PDV+ só funciona no Windows.", { nadaLancado: true, pausar: true });
    const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", caminhoScript("robo.ps1"), "-Processos", this.processos], { windowsHide: true });
    this.proc = p;
    let buf = "", erros = "";
    this.pronto = new Promise((ok, falha) => {
      const t = setTimeout(() => falha(new ErroRobo("O ajudante do robô não iniciou (PowerShell). " + erros.slice(-300), { nadaLancado: true, pausar: true })), 30000);
      this._prontoOk = (r) => { clearTimeout(t); ok(r); };
    });
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", (d) => {
      buf += d; let k;
      while ((k = buf.indexOf("\n")) >= 0) {
        const l = buf.slice(0, k).trim(); buf = buf.slice(k + 1);
        this.receber(l);
      }
    });
    p.stderr.setEncoding("utf8");
    p.stderr.on("data", (d) => { erros += d; });
    p.on("exit", () => {
      if (this.proc !== p) return;
      this.proc = null; this.pronto = null;
      for (const f of this.fila.values()) { clearTimeout(f.t); f.falha(new Error("O ajudante do robô fechou. " + erros.slice(-300))); }
      this.fila.clear();
    });
    return this.pronto;
  }

  /**
   * Uma linha do ajudante: {pronto} quando abre (aoPronto: religar o gancho depois de reiniciar), {evento} sem
   * pedido (o gancho de teclado manda {"evento":"codigo","texto":...}: aoEvento) ou a resposta de um comando (id).
   */
  receber(l) {
    if (!l) return;
    let j; try { j = JSON.parse(l); } catch { return; }
    if (j.pronto) { this._prontoOk?.(j); try { this.aoPronto?.(j); } catch {} return; }
    if (j.evento) { try { this.aoEvento?.(j); } catch {} return; }
    const f = this.fila.get(j.id);
    if (f) { this.fila.delete(j.id); clearTimeout(f.t); f.ok(j); }
  }

  async cmd(obj, tempoMs = 20000) {
    await this.iniciar();
    const id = ++this.seq;
    return new Promise((ok, falha) => {
      const t = setTimeout(() => { this.fila.delete(id); falha(new Error(`O ajudante do robô não respondeu (${obj.cmd}).`)); }, tempoMs);
      this.fila.set(id, { ok, falha, t });
      this.proc.stdin.write(JSON.stringify({ ...obj, id }) + "\n");
    });
  }

  parar() { if (this.proc) { try { this.proc.kill(); } catch {} this.proc = null; this.pronto = null; } }
}

/* ---------------- leitura da tela ---------------- */

/** Acha um texto (uma ou mais palavras seguidas) nas linhas do OCR. Devolve { x, y, w, h, cx, cy, linha }. */
export function acharTexto(tela, alvo, { acima = Infinity, abaixo = -Infinity } = {}) {
  const partes = norm(alvo).split(" ");
  for (const l of tela.linhas || []) {
    const pal = l.p || [];
    for (let i = 0; i + partes.length <= pal.length; i++) {
      let ok = true;
      for (let k = 0; k < partes.length && ok; k++) {
        const p = norm(pal[i + k].t);
        ok = k === partes.length - 1 ? p.startsWith(partes[k]) : p === partes[k];
      }
      if (!ok) continue;
      const a = pal[i], b = pal[i + partes.length - 1];
      const r = { x: a.x, y: Math.min(a.y, b.y), w: b.x + b.w - a.x, h: Math.max(a.h, b.h), linha: l.t };
      r.cx = Math.round(r.x + r.w / 2); r.cy = Math.round(r.y + r.h / 2);
      if (r.cy < acima && r.cy > abaixo) return r;
    }
  }
  return null;
}

/** Converte letras que o OCR confunde com dígitos. */
export function digitosOcr(t) {
  const m = { O: "0", Q: "0", D: "0", I: "1", L: "1", T: "1", "|": "1", Z: "2", S: "5", G: "6", B: "8" };
  return String(t).toUpperCase().split("").map((c) => m[c] ?? c).join("").replace(/\D/g, "");
}

/** Texto do campo Identificador lido pelo OCR: só as palavras feitas de "dígitos" (0-9 e letras que o OCR confunde). */
export function textoDoCampo(palavras) {
  return (palavras || []).filter((p) => /^[0-9OQDILTZSGB|!\[\]]+$/i.test(String(p.t ?? "")))
    .sort((a, b) => a.x - b.x).map((p) => String(p.t)).join("");
}

/**
 * O número da comanda apareceu no campo Identificador? `palavras` = palavras do OCR na altura do campo.
 * Só contam palavras feitas de "dígitos" (0-9 e letras que o OCR confunde: I, l, O, S...), juntas da esquerda para
 * a direita (rótulos "Identificador"/"Buscar" ficam de fora). Vale o número exato ou com UM caractere a mais no fim:
 * o cursor piscando sai como |, I, l ou 1 ("8|" = "81"). Zeros na frente não mudam o número ("008" = 8: o PDV+ lê
 * o número, comanda_config.numero é INTEGER).
 * Bug do Galpão (09/12 21h): o cursor era tirado com /[|Il!]+$/ (TODOS do fim). No PDV+ o "1" sai como "I" no
 * OCR, então "11|" lido "III" virava "" e qualquer comanda com 1 no fim (1, 11, 21...) nunca conferia.
 */
export function numeroNoCampo(palavras, numero) {
  const alvo = String(Number(numero));
  const txt = textoDoCampo(palavras);
  if (!txt) return false;
  const num = (x) => digitosOcr(x).replace(/^0+(?=\d)/, "");
  if (num(txt) === alvo) return true;
  return /^[|Il1iT!\[\]]$/.test(txt.slice(-1)) && num(txt.slice(0, -1)) === alvo;
}

/**
 * O termo digitado está INTEIRO no texto lido? Aceita poucas letras TROCADAS (o OCR lê errado: 1 a cada 10), mas
 * não letra FALTANDO: tecla perdida desalinha o resto e não passa. Antes valiam as 5 primeiras letras e
 * "ALMOO DIA DESEMANA" (Ç e espaço perdidos) passava; a busca não achava nada (backtest de 10/12, semente 150).
 */
export function termoInteiro(lido, alvo) {
  if (!alvo) return false;
  if (lido.includes(alvo)) return true;
  const tolera = Math.floor(alvo.length / 10);
  if (!tolera) return false;
  for (let i = 0; i + alvo.length <= lido.length; i++) {
    let erros = 0;
    for (let k = 0; k < alvo.length && erros <= tolera; k++) if (lido[i + k] !== alvo[k]) erros++;
    if (erros <= tolera) return true;
  }
  return false;
}

/** Distância de edição (OCR troca/perde 1 letra num nome). */
function distancia(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/**
 * Diálogo "Selecione o atendente" (PDV+ 20.6.0, Galpão 17/12): cada linha da lista tem a bolinha com a inicial, o
 * NOME e embaixo o usuário (no Galpão os dois iguais: "Geilson / Geilson"). Devolve os nomes vistos e onde clicar
 * no atendente `nome` (aceita 1 letra trocada pelo OCR a cada 6). Duas LINHAS diferentes com o nome = ambíguo.
 */
export function atendenteNoDialogo(tela, nome) {
  const s = tela.tela?.tela === "atendente" ? tela.tela : reconhecer(tela);
  const j = tela.janela || { x: 0, y: 0, escala: 1 }, e = j.escala || 1;
  const topo = s.titulo ? s.titulo.cy + 12 * e : -Infinity;
  const fundo = s.cancelar ? s.cancelar.cy - 12 * e : (s.titulo ? s.titulo.cy + 420 * e : Infinity);
  const esq = s.titulo ? s.titulo.x - 60 * e : -Infinity, dir = s.cancelar ? s.cancelar.x + s.cancelar.w + 60 * e : Infinity;
  const linhas = [];
  for (const l of tela.linhas || []) {
    // sem a inicial da bolinha ("G") e sem palavras fora do quadro
    const ps = (l.p || []).filter((p) => String(p.t).trim().length > 1 && p.x >= esq && p.x <= dir && p.y + p.h / 2 > topo && p.y + p.h / 2 < fundo);
    if (!ps.length) continue;
    const a = ps[0], b = ps[ps.length - 1];
    linhas.push({ t: ps.map((p) => p.t).join(" "), x: a.x, y: Math.min(...ps.map((p) => p.y)), w: b.x + b.w - a.x, h: Math.max(...ps.map((p) => p.h)), cx: Math.round(a.x + (b.x + b.w - a.x) / 2), cy: Math.round(Math.min(...ps.map((p) => p.y + p.h / 2))) });
  }
  const nomes = [...new Set(linhas.map((l) => l.t))];
  const alvo = norm(nome || "");
  if (!alvo) return { nomes, achado: null, ambiguo: false };
  const tolera = Math.floor(alvo.length / 6);
  const bate = linhas.filter((l) => { const n = norm(l.t); return n === alvo || (tolera && Math.abs(n.length - alvo.length) <= tolera && distancia(n, alvo) <= tolera); }).sort((a, b) => a.cy - b.cy);
  // nome e usuário iguais na MESMA linha da lista (~21 px) contam 1 vez; linhas da lista ficam a ~64 px
  const grupos = [];
  for (const l of bate) if (!grupos.length || l.cy - grupos[grupos.length - 1][0].cy > 40 * e) grupos.push([l]); else grupos[grupos.length - 1].push(l);
  return { nomes, achado: grupos.length === 1 ? grupos[0][0] : null, ambiguo: grupos.length > 1 };
}

/**
 * Aviso do PDV+ que diz que a comanda está em uso / foi mexida em OUTRO aparelho (com a base centralizada o mesmo
 * cartão pode estar aberto no caixa ou no celular do garçom). Galpão 23/12: "deu erro no PDV+ e o robô travou"
 * com a mesma comanda aberta em mais de um lugar — o texto exato do PDV+ ainda não foi visto, por isso o padrão é largo.
 */
export const avisoDeOutroAparelho = (texto) => /OUTRO (DISPOSITIVO|APARELHO|TERMINAL|COMPUTADOR|CAIXA|USUARIO|GARCOM|PDV)|OUTROS (DISPOSITIVOS|APARELHOS)|EM USO|SENDO (UTILIZAD|USAD|EDITAD|ALTERAD|ATENDID)|ABERTA EM|JA ESTA ABERTA|BLOQUEAD|FOI ALTERAD|ALTERAD[AO] POR|EM EDICAO|DESATUALIZAD|SINCRONIZ|VERSAO/.test(norm(texto));

/** Texto de um aviso "Ops!" do PDV+: as linhas entre o título e o botão OK. */
function textoDoAviso(tela, ops, ok) {
  const e = tela.janela?.escala || 1;
  return (tela.linhas || []).filter((l) => {
    const p = l.p?.[0]; if (!p) return false;
    const cy = p.y + p.h / 2;
    return cy > ops.cy - 4 * e && cy < ok.cy - 6 * e && p.x >= ops.x - 80 * e && p.x <= ops.x + 700 * e;
  }).map((l) => l.t).join(" ").replace(/^\s*(Ops!?|Atenç[aã]o!?)\s*/i, "").trim().slice(0, 200);
}

/** Números que o OCR pode não enxergar no campo: só traços finos ("1", "11"...). Ver abrirComanda. */
export const numeroFino = (numero) => /^1+$/.test(String(numero));

/** Em que tela o PDV+ está. */
export function reconhecer(tela) {
  const j = tela.janela || { x: 0, y: 0, escala: 1 };
  const topo = j.y + 110 * (j.escala || 1);
  const tem = (t, o) => acharTexto(tela, t, o);
  if (tem("Comanda não encontrada")) return { tela: "aviso", aviso: "comanda-nao-encontrada" };
  if (tem("Nenhum produto encontrado")) return { tela: "aviso", aviso: "produto-nao-encontrado" };
  // busca pelo NOME que acha mais de um produto ("TESTE" e "TESTE 2", PC do dono 15/12): o PDV+ pede para escolher
  if (tem("Mais de um produto")) return { tela: "aviso", aviso: "varios-produtos" };
  if (tem("Balança etiquetadora")) return { tela: "aviso", aviso: "etiquetadora" };
  // qualquer outro aviso "Ops!"/"Atenção" com botão OK: guarda o TEXTO (vai para a trilha, o registro e o painel)
  {
    const ops = tem("Ops") || tem("Atenção");
    const ok = ops ? tem("OK", { abaixo: ops.cy }) : null;
    if (ops && ok) {
      const texto = textoDoAviso(tela, ops, ok);
      return { tela: "aviso", aviso: avisoDeOutroAparelho(texto) ? "outro-aparelho" : "desconhecido", texto };
    }
  }
  if (tem("Descartar e sair")) return { tela: "descartar" };
  // Galpão 17/12: o cliente criou usuários e o PDV+ pergunta "Selecione o atendente" depois do Salvar (a comanda
  // AINDA NÃO foi salva; escolher o nome salva, CANCELAR volta para a comanda)
  const selAtendente = tem("Selecione o atendente") || (tem("atendente") && tem("Selecione"));
  if (selAtendente || (tem("atendente") && tem("CANCELAR") && !tem("CONFIRMAR"))) return { tela: "atendente", titulo: selAtendente || tem("atendente"), cancelar: tem("CANCELAR") };
  if ((tem("Quantidade") || tem("CANCELAR")) && tem("CONFIRMAR")) return { tela: "quantidade" };
  // botão "CTRL+S - Salvar" só existe dentro da comanda
  const salvar = !!(tem("CTRL+S") || tem("Salvar"));
  let soComanda = null;   // título "Comanda" sem número (o OCR não pegou o número)
  for (const l of tela.linhas || []) {
    if (!(l.p?.[0] && l.p[0].y < topo)) continue;
    // o OCR às vezes troca dígito por letra parecida (6 vira G, 0 vira O, 1 vira l...) ou cola "Comanda6"
    // "COMANDAS" (título da lista) não pode virar "Comanda 5": colado ao título só vale dígito ou I/l/| (= 1)
    // dígitos separados por 1 espaço também valem ("Comanda 1 1" = 11): o "1" estreito do PDV+ às vezes sai separado
    const n = norm(l.t);
    const m = n.match(/^COMANDA(?: ((?:[0-9OQDILTZSGB|] ?){1,5})|([0-9IL|][0-9OQDILTZSGB|]{0,4}))(?![A-Z0-9])/);
    if (m) {
      const numero = Number(digitosOcr(m[1] || m[2]));
      if (numero > 0) return { tela: "comanda", numero, titulo: acharTexto(tela, "Comanda") || { x: l.p[0].x, cy: Math.round(l.p[0].y + l.p[0].h / 2) } };
    }
    if (/^COMANDA$/.test(n) && !soComanda) soComanda = { x: l.p[0].x, cy: Math.round(l.p[0].y + l.p[0].h / 2) };
  }
  // dentro da comanda, mas o número do título não saiu no OCR (ex.: "Comanda 1", traço fino): quem chamou decide
  if (soComanda && salvar) return { tela: "comanda", numero: null, semNumero: true, titulo: soComanda };
  // lista: título "Comandas" (às vezes o OCR come o "s": "Comanda" sem o botão Salvar também vale)
  const titulo = tem("Comandas", { acima: topo }) || (soComanda && !salvar ? soComanda : null);
  if (titulo && (tem("Identificador") || tem("Buscar"))) {
    // o campo fica na mesma altura do botão "Buscar" (com texto digitado, o rótulo "Identificador" sobe)
    const b = tem("Buscar"), r = tem("Identificador");
    const campo = b ? { cx: Math.round(j.x + (j.w || 1200) * 0.4), cy: b.cy } : r;
    return { tela: "lista", titulo, campo };
  }
  if (tem("Vendas") && tem("Totais") && tem("Comandas")) return { tela: "inicio", atalho: tem("Comandas") };
  // "Carregando atendimento..." (~1-2 s depois do Enter no Identificador): é só esperar
  if (tem("Carregando")) return { tela: "carregando" };
  return { tela: "desconhecida" };
}

/**
 * Resposta do OCR sempre com listas. O ajudante (PowerShell) mandava 1 linha como objeto e 0 linhas como null
 * (o PowerShell "desembrulha" o retorno de função): a tela "Carregando atendimento" tem 1 linha só e o robô
 * parava com "object is not iterable" (09/12). O robo.ps1 também foi corrigido; isto é a segunda proteção.
 */
export function normalizarOcr(r) {
  const lista = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  r.linhas = lista(r.linhas).map((l) => ({ ...l, p: lista(l?.p) }));
  return r;
}

/**
 * Botões do teclado de quantidade do PDV+ 20.5.2 (foto de 09/12, janela 1600 px, escala 100%): o rótulo
 * "Quantidade" fica em (800, 262) e os botões em colunas -109 / 0 / +108 e linhas +99 / +167 / +235 / +303.
 */
export function botoesQuantidade(tela) {
  const e = (tela.janela && tela.janela.escala) || 1;
  let q = acharTexto(tela, "Quantidade");
  if (!q) {
    // rótulo pequeno não lido: o CANCELAR fica em (836, 639) na mesma foto, 36 px à direita e 377 px abaixo
    const c = acharTexto(tela, "CANCELAR");
    if (c) q = { cx: c.cx - 36 * e, cy: c.cy - 377 * e };
  }
  if (!q) return null;
  const col = [-109, 0, 108], lin = [99, 167, 235, 303];
  const em = (c, r) => ({ x: Math.round(q.cx + col[c] * e), y: Math.round(q.cy + lin[r] * e) });
  return { 1: em(0, 0), 2: em(1, 0), 3: em(2, 0), 4: em(0, 1), 5: em(1, 1), 6: em(2, 1), 7: em(0, 2), 8: em(1, 2), 9: em(2, 2), 0: em(1, 3), back: em(2, 3) };
}

/**
 * Total da comanda na tela (painel da direita: "Subtotal / Desconto na venda / Taxas / Total R$ 0,00", foto de
 * 09/12). null = não deu para ler (aí o robô não usa o total para conferir). "Subtotal" não confunde: a busca é
 * pela palavra inteira "Total".
 */
export function totalDaTela(tela) {
  const rot = acharTexto(tela, "Total");
  if (!rot) return null;
  const e = (tela.janela && tela.janela.escala) || 1;
  let valor = null, x = -Infinity;
  for (const l of tela.linhas || []) for (const p of l.p || []) {
    const txt = String(p.t ?? "").replace(/^(R\$|RS|R\$S)/i, "");
    const m = txt.match(/^(\d{1,3}(?:[.,]?\d{3})*|\d+)[.,](\d{2})$/);
    if (!m || Math.abs(p.y + p.h / 2 - rot.cy) > 12 * e || p.x <= rot.x + 60 * e || p.x < x) continue;
    x = p.x; valor = Number(m[1].replace(/[.,]/g, "") + "." + m[2]);
  }
  return valor;
}

/**
 * Cartão de produto na grade da comanda com o nome EXATO (depois do aviso "Mais de um produto encontrado"). Os
 * cartões vêm no OCR como palavras; junta as palavras da mesma linha que estão perto (cartões vizinhos ficam longe)
 * e compara o nome inteiro. Só abaixo da linha das categorias ("Todos") e à esquerda do painel "Itens vendidos".
 */
export function cartaoDoProduto(tela, nome) {
  const e = (tela.janela && tela.janela.escala) || 1;
  const todos = acharTexto(tela, "Todos");
  const painel = acharTexto(tela, "Itens vendidos");
  const alvo = norm(nome).replace(/[^A-Z0-9]/g, "");
  if (!todos || !alvo) return null;
  const achados = [];
  for (const l of tela.linhas || []) {
    const ps = [...(l.p || [])].sort((a, b) => a.x - b.x);
    let grupo = [];
    const fechar = () => {
      if (!grupo.length) return;
      const txt = norm(grupo.map((p) => p.t).join(" ")).replace(/[^A-Z0-9]/g, "");
      const x0 = grupo[0].x, x1 = grupo[grupo.length - 1].x + (grupo[grupo.length - 1].w || 0);
      const cy = grupo[0].y + grupo[0].h / 2;
      if (txt === alvo && cy > todos.cy + 20 * e && (!painel || x1 < painel.x - 5 * e)) achados.push({ cx: Math.round((x0 + x1) / 2), cy: Math.round(cy) });
      grupo = [];
    };
    for (const p of ps) {
      const ult = grupo[grupo.length - 1];
      if (ult && p.x - (ult.x + (ult.w || 0)) > 30 * e) fechar();
      grupo.push(p);
    }
    fechar();
  }
  return achados.length === 1 ? achados[0] : null;
}

/** Termo para a busca do PDV+: código de barras quando existir (e não for "etiqueta de balança"), senão o nome. */
export function termoBusca(codigo, nome) {
  const c = String(codigo || "").trim();
  const ehBarras = /^\d{8,14}$/.test(c);
  const etiqueta = /^2\d{12}$/.test(c);
  return ehBarras && !etiqueta ? c : String(nome || c).trim();
}

/** Lista de passos a lançar: prato (kg) e bebidas (uma busca por unidade). */
export function passosDoPedido(pedido) {
  const passos = [];
  if (pedido.prato) {
    const kg = Number(pedido.prato.liquidoKg);
    const valor = Number(pedido.prato.valor) > 0 ? Number(pedido.prato.valor) : Number(pedido.prato.precoKg) > 0 ? Math.round(kg * pedido.prato.precoKg * 100) / 100 : 0;
    passos.push({ termo: termoBusca(pedido.prato.codigo, pedido.prato.nome), nome: pedido.prato.nome, kg, gramas: String(Math.round(kg * 1000)), mostra: kg.toFixed(3).replace(".", ","), valor });
  }
  for (const b of pedido.bebidas || []) {
    for (let i = 0; i < b.qtd; i++) passos.push({ termo: termoBusca(b.lido || b.codigo, b.nome), nome: b.nome, valor: Number(b.preco) > 0 ? Number(b.preco) : 0 });
  }
  return passos;
}

/* ---------------- a receita ---------------- */
export function executorTelaPdv({ ajudante = new AjudanteTela(), registrar = () => {}, fator = 1, pastaDiag = null, atendente = () => "" } = {}) {
  const aj = ajudante;
  const nomeAtendente = () => String((typeof atendente === "function" ? atendente() : atendente) || "").trim();
  const pausa = (ms) => espera(ms * fator);   // fator < 1 só nos testes
  // TRILHA: passo a passo do lançamento atual (o que o robô fez e o que viu), para o relatório do suporte
  let trilha = [];
  let fotografou = false;
  let salvou = false;
  // "msg" = mensagem direto na janela do PDV+ (não passa pelo quiosque); "real" = mouse de verdade.
  // O robô aprende qual funciona neste computador ao digitar a comanda e passa a usar esse.
  let modoClique = "msg";
  let modoTecla = "real";   // "real" = SendInput; "msg" = PostMessage na janela do Flutter
  // Clique de VERDADE (mouse) só quando o quiosque deixa o clique passar (tela "Aguarde"/escondido). No lançamento em
  // SEGUNDO PLANO o quiosque fica por cima e pega o clique: comanda 45 no Galpão (17/12) — o robô trocou para o
  // clique real no meio do lançamento, a lupa e a seta voltar caíram no quiosque, a busca nunca abriu e ele não
  // conseguiu sair da comanda (dúvida). O Robo avisa o modo antes de cada lançamento (`prepararTela`).
  let cliqueRealPermitido = true;
  const outroClique = (m = modoClique) => (m === "msg" ? (cliqueRealPermitido ? "real" : "msg") : "msg");
  let aoProgresso = null;   // o Robo coloca uma função aqui: andamento para a barrinha do quiosque
  const progresso = (fracao, texto) => { try { aoProgresso?.({ fracao, texto }); } catch {} };
  const anotar = (passo, extra = {}) => { trilha.push({ em: new Date().toISOString().slice(11, 23), passo, ...extra }); if (trilha.length > 200) trilha.shift(); };
  // regiao (opcional, pixels da janela do PDV+): lê só aquele pedaço (bem mais rápido); aí não diz qual é a tela
  const ler = async (regiao) => {
    const pedido = regiao ? { cmd: "ocr", regiao } : { cmd: "ocr" };
    let r = await aj.cmd(pedido);
    if (!r.ok && /minimizada/i.test(r.erro || "")) {
      anotar("pdv-minimizado", {});
      await aj.cmd({ cmd: "frente" });
      await pausa(400);
      r = await aj.cmd(pedido);
    }
    if (!r.ok) { anotar("ocr-falhou", { erro: r.erro }); throw new Error(r.erro); }
    normalizarOcr(r);
    r.tela = regiao ? { tela: "parcial" } : reconhecer(r);
    // foto em 1,5x (rápida) não reconheceu a tela: tenta na hora em 2x (texto pequeno fica mais legível).
    // Tela quase vazia (0-1 linha) é transição do PDV+, não texto pequeno: não perde tempo relendo.
    if (!regiao && r.tela.tela === "desconhecida" && r.linhas.length >= 2) {
      const r2 = await aj.cmd({ cmd: "ocr", escala: 2 });
      if (r2.ok) { normalizarOcr(r2); r2.tela = reconhecer(r2); if (r2.tela.tela !== "desconhecida") { anotar("leu-2x", {}); r = r2; } }
    }
    anotar("leu", { tela: r.tela.tela + (r.tela.numero ? " " + r.tela.numero : "") + (r.tela.aviso ? " " + r.tela.aviso : ""), ...(r.foto ? { foto: r.foto } : {}), ...(r.via ? { via: r.via } : {}), textos: (r.linhas || []).slice(0, 14).map((l) => l.t).join(" | ").slice(0, 400) });
    return r;
  };
  /** Foto da tela do PDV+ (o quiosque não aparece nas fotos) para o relatório. */
  async function fotografar(motivo) {
    if (!pastaDiag || fotografou) return null;
    fotografou = true;
    try {
      fs.mkdirSync(pastaDiag, { recursive: true });
      // guarda só as 40 fotos mais recentes
      const antigas = fs.readdirSync(pastaDiag).filter((f) => f.endsWith(".png")).sort();
      for (const f of antigas.slice(0, Math.max(0, antigas.length - 39))) fs.rmSync(path.join(pastaDiag, f), { force: true });
      const arq = path.join(pastaDiag, `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-${motivo}.png`);
      const r = await aj.cmd({ cmd: "foto", caminho: arq });
      anotar("foto", { arquivo: path.basename(arq), ok: r.ok, erro: r.erro });
      return r.ok ? arq : null;
    } catch (e) { anotar("foto-falhou", { erro: e.message }); return null; }
  }
  const esperarTela = async (pred, ms = 6000, entre = 150) => {
    const fim = Date.now() + ms * Math.max(fator, 0.05);
    let t = null;
    while (Date.now() < fim) {
      t = await ler();
      if (pred(t)) return t;
      await pausa(entre);
    }
    return null;
  };
  /** Vários cliques por mensagem numa ida só (ex.: teclado de quantidade). */
  const cliquesMsg = async (lista) => {
    anotar("cliques", { n: lista.length });
    const r = await aj.cmd({ cmd: "cliques", lista: lista.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })), intervalo: 70 });
    if (!r.ok) throw new Error(r.erro);
  };
  const clicar = async (x, y, modo = modoClique) => {
    if (modo !== "msg" && !cliqueRealPermitido) { anotar("clique-real-bloqueado", { x: Math.round(x), y: Math.round(y) }); modo = "msg"; }
    const r = await aj.cmd({ cmd: "clicar", x: Math.round(x), y: Math.round(y), modo });
    anotar("clicar", { x: Math.round(x), y: Math.round(y), modo, alvo: r.alvo });
    if (!r.ok) throw new Error(r.erro);
  };
  const teclas = async (...lista) => {
    anotar("teclas", { lista: lista.join(" ") });
    const r = await aj.cmd({ cmd: "teclas", lista });
    if (!r.ok) throw new Error(r.erro);
    if (r.soltou) anotar("soltou-tecla-presa", { vk: r.soltou });   // Ctrl/Shift estava preso (ex.: virava Ctrl+Esc)
  };
  const textoMsg = async (t) => { anotar("texto-msg", { t }); const r = await aj.cmd({ cmd: "textomsg", t }); if (!r.ok) throw new Error(r.erro); };
  const teclasMsg = async (...lista) => { anotar("teclas-msg", { lista: lista.join(" ") }); const r = await aj.cmd({ cmd: "teclasmsg", lista }); if (!r.ok) throw new Error(r.erro); };
  // números (comanda, código, gramas) pelo jeito de tecla que funcionou ao digitar a comanda
  const digitar = async (...lista) => (modoTecla === "msg" ? teclasMsg(...lista) : teclas(...lista));
  const texto = async (t) => { anotar("texto", { t }); const r = await aj.cmd({ cmd: "texto", t }); if (!r.ok) throw new Error(r.erro); };

  /** Os avisos do PDV+ ("Ops!") só fecham clicando em OK (o Enter não fecha). */
  async function fecharAviso(t) {
    const ok = acharTexto(t, "OK", { abaixo: (acharTexto(t, "Ops") || { cy: -Infinity }).cy });
    if (ok) { await clicar(ok.cx, ok.cy); await pausa(450); }
    const d = await ler();
    if (d.tela.tela === "aviso" && ok) { await clicar(ok.cx, ok.cy, modoClique === "msg" ? "real" : "msg"); await pausa(450); }
    // sem Esc: com um Ctrl preso o Esc vira Ctrl+Esc e abre o Iniciar do Windows (teste de 09/12)
  }

  /** Sai da comanda sem salvar. true = voltou para a lista de Comandas. */
  async function descartar() {
    try {
      for (let tentativa = 0; tentativa < 4; tentativa++) {
        const t = await ler();
        const s = t.tela;
        if (s.tela === "lista") return true;
        if (s.tela === "aviso") { await fecharAviso(t); continue; }
        if (s.tela === "quantidade") {
          const c = acharTexto(t, "CANCELAR");
          if (!c) return false;
          await clicar(c.cx, c.cy); await pausa(500); continue;
        }
        if (s.tela === "descartar") { const b = acharTexto(t, "Descartar e sair"); await clicar(b.cx, b.cy); await pausa(800); continue; }
        // "Selecione o atendente": CANCELAR volta para a comanda SEM salvar
        if (s.tela === "atendente") { if (!s.cancelar) return false; await clicar(s.cancelar.cx, s.cancelar.cy); await pausa(500); continue; }
        if (s.tela === "comanda") {
          const e = t.janela.escala || 1;
          // seta voltar, à esquerda do título; não saiu = alterna o jeito de clicar (mensagem é o que passa pelo quiosque)
          await clicar(s.titulo.x - 45 * e, s.titulo.cy, tentativa % 2 ? outroClique() : modoClique);
          await pausa(700);
          continue;
        }
        return false;   // tela que o robô não conhece: não aperta nada (nada de Esc), para e avisa
      }
      return (await ler()).tela.tela === "lista";
    } catch { return false; }
  }

  /**
   * "Selecione o atendente" depois do Salvar (Galpão 17/12): clica no atendente configurado (Técnico > Robô;
   * padrão "Geilson") e o PDV+ salva e volta para a lista. Com o diálogo na tela NADA foi salvo ainda: nome que
   * não está na lista, dois iguais ou clique que não pega (2x) = CANCELAR + sair sem salvar (nada lançado).
   * Devolve a tela da lista (ou null se o PDV+ foi para outra tela depois do clique: aí fica em dúvida).
   */
  async function escolherAtendente(t, numero) {
    const nome = nomeAtendente();
    let reler = true;
    for (let tentativa = 0; tentativa < 2; tentativa++) {
      const r = atendenteNoDialogo(t, nome);
      anotar("atendente", { nome, achado: r.achado?.t ?? null, nomes: r.nomes.join(", ").slice(0, 120), tentativa });
      if (!r.achado) {
        // pode ser uma leitura parcial: relê 1 vez em 2x antes de desistir
        if (reler) {
          reler = false;
          const t2 = await aj.cmd({ cmd: "ocr", escala: 2 }).catch(() => null);
          if (t2 && t2.ok) { normalizarOcr(t2); t2.tela = reconhecer(t2); anotar("atendente-2x", { nomes: atendenteNoDialogo(t2, nome).nomes.join(", ").slice(0, 120) }); if (t2.tela.tela === "atendente") { t = t2; tentativa--; continue; } }
        }
        const msg = !nome ? `O PDV+ pediu o atendente (${r.nomes.join(", ") || "lista não lida"}) e nenhum está configurado em Técnico > Robô.`
          : r.ambiguo ? `O PDV+ pediu o atendente e "${nome}" aparece mais de uma vez na lista (${r.nomes.join(", ")}).`
          : `O PDV+ pediu o atendente e não achei "${nome}" na lista (${r.nomes.join(", ") || "lista não lida"}). Confira o nome em Técnico > Robô.`;
        throw await cancelarAtendente(msg);
      }
      await clicar(r.achado.cx, r.achado.cy);
      await pausa(200);
      // escolher salva e volta para a lista (pode passar pela comanda um instante)
      let d = await esperarTela((x) => x.tela.tela === "lista", 2000, 150);
      if (d) { anotar("atendente-ok", { nome: r.achado.t }); return d; }
      t = await ler();
      if (t.tela.tela === "atendente") continue;   // diálogo ainda na tela: o clique se perdeu (nada salvo); mais 1 vez
      d = await esperarTela((x) => x.tela.tela === "lista", 6000, 150);
      if (d) { anotar("atendente-ok", { nome: r.achado.t }); return d; }
      return null;   // outra tela depois do clique: não dá para saber se salvou (dúvida)
    }
    throw await cancelarAtendente(`O PDV+ pediu o atendente e o clique em "${nome}" não pegou.`);
  }

  /**
   * Aviso do PDV+ depois do Salvar (ex.: comanda mexida em outro aparelho). Não dá para saber pela tela se gravou:
   * guarda o texto, fecha o aviso e para — o Robo confere no BANCO (gravou = conferido; nada gravou = sai sem
   * salvar e tenta de novo; só uma parte = dúvida).
   */
  async function avisoAoSalvar(t, numero) {
    anotar("aviso-ao-salvar", { aviso: t.tela.aviso, texto: t.tela.texto });
    await fotografar("aviso-ao-salvar");
    await fecharAviso(t);
    throw new ErroRobo(`Apertei Salvar na comanda ${numero} e o PDV+ deu um aviso: "${t.tela.texto || t.tela.aviso}".`, { nadaLancado: false, causa: "pdv" });
  }

  /** CANCELAR no diálogo do atendente e sai da comanda sem salvar: devolve o erro para lançar. */
  async function cancelarAtendente(msg) {
    anotar("falhou", { msg });
    await fotografar("atendente");
    const limpo = await descartar();
    return limpo ? new ErroRobo(msg + " Nada foi lançado.", { nadaLancado: true, pausar: true })
      : new ErroRobo(msg + " Não consegui sair da comanda sem salvar: confira o PDV+.", { nadaLancado: false, pausar: true });
  }

  async function falharAntesDeSalvar(msg) {
    anotar("falhou", { msg });
    await fotografar("falha");
    const limpo = await descartar();
    if (limpo) throw new ErroRobo(msg + " Nada foi lançado.", { nadaLancado: true });
    throw new ErroRobo(msg + " Não consegui sair da comanda sem salvar: confira o PDV+.", { nadaLancado: false, pausar: true });
  }

  /** Garante a tela Comandas (vem da tela inicial sozinho; dentro de outra tela, para e avisa). */
  async function irParaLista() {
    let t = await ler();
    if (t.tela.tela === "inicio") {
      await clicar(t.tela.atalho.cx, t.tela.atalho.cy - 30 * (t.janela.escala || 1));  // o ícone fica acima da palavra
      t = await esperarTela((x) => x.tela.tela === "lista", 5000) || await ler();
      if (t.tela.tela !== "lista") { await clicar(t.tela.atalho?.cx ?? 0, t.tela.atalho?.cy ?? 0); t = await esperarTela((x) => x.tela.tela === "lista", 4000) || t; }
    }
    if (["aviso", "comanda", "quantidade", "descartar", "atendente"].includes(t.tela.tela)) {
      // PDV+ deste computador é só do robô: aviso aberto, comanda aberta (ex.: bipada que caiu no PDV+) ou
      // teclado de quantidade = fecha tudo SEM salvar e volta para Comandas
      anotar("recuperando", { de: t.tela.tela + (t.tela.numero ? " " + t.tela.numero : "") });
      await fotografar("recuperando");
      fotografou = false;
      const limpo = await descartar();
      t = await ler();
      if (!limpo || t.tela.tela !== "lista") throw new ErroRobo(`O PDV+ estava em outra tela (${t.tela.tela}) e não consegui voltar para Comandas sem salvar.`, { nadaLancado: true, pausar: true });
      registrar("robo-recuperou", { de: t.tela.tela });
    }
    if (t.tela.tela !== "lista") {
      throw new ErroRobo(`O PDV+ não está na tela Comandas (está em: ${t.tela.tela}${t.tela.numero ? " " + t.tela.numero : ""}). Deixe o PDV+ aberto na tela Comandas.`, { nadaLancado: true, pausar: true });
    }
    return t;
  }

  /**
   * A tela é a comanda `numero`? Título sem número (o OCR não pegou um "1" fino) só vale para a comanda 1 e só
   * depois que ela foi conferida ao abrir (`comandaAberta`).
   */
  let comandaAberta = null;
  const naComanda = (t, numero) => !!t && t.tela.tela === "comanda" && (t.tela.numero === numero || (t.tela.semNumero && numero === 1 && comandaAberta === 1));

  /** Lê de novo só o título, ampliado 3x, quando o OCR leu "Comanda" sem o número. */
  async function numeroDoTitulo(t) {
    const j = t.janela, e = j.escala || 1, ti = t.tela.titulo;
    try {
      const r = await aj.cmd({ cmd: "ocr", escala: 3, regiao: { x: 0, y: Math.max(0, Math.round(ti.cy - j.y - 26 * e)), w: Math.round(Math.min(j.w, ti.x - j.x + 420 * e)), h: Math.round(52 * e) } });
      if (!r.ok) return null;
      normalizarOcr(r);
      const s = reconhecer({ ...r, linhas: [...r.linhas, { t: "CTRL+S - Salvar", p: [{ t: "CTRL+S", x: j.x, y: j.y + j.h, w: 10, h: 10 }] }] });
      anotar("titulo-3x", { textos: r.linhas.map((l) => l.t).join(" | ").slice(0, 120), numero: s.numero ?? null });
      return s.tela === "comanda" && s.numero > 0 ? s.numero : null;
    } catch { return null; }
  }

  /**
   * Depois do Enter no Identificador: espera a comanda abrir (ou um aviso). Lista parada por ~3,5 s = o Enter não
   * fez nada (campo vazio, tecla perdida). "Carregando atendimento" = só esperar.
   */
  async function depoisDoEnter() {
    const fim = Date.now() + 9000 * Math.max(fator, 0.05);
    let listaDesde = 0, t = null;
    while (Date.now() < fim) {
      t = await ler();
      const s = t.tela;
      if (["comanda", "aviso", "quantidade", "descartar", "inicio"].includes(s.tela)) return t;
      if (s.tela === "lista") { if (!listaDesde) listaDesde = Date.now(); else if (Date.now() - listaDesde > 3500 * Math.max(fator, 0.05)) return t; }
      else listaDesde = 0;
      await pausa(120);
    }
    return t || await ler();
  }

  /**
   * A comanda acabou de abrir e a tela ainda pode estar ENTRANDO (animação do PDV+): no PC do dono (15/12 14:14) a
   * leitura pegou a tela no meio ("Comanda 7 | 7 | [Ide..."), o título estava 33 px fora do lugar e o robô clicou
   * na lupa e no "Todos" errados (a busca não abriu). Lê de novo até o título parar no mesmo lugar (máx. ~1,5 s).
   */
  async function telaParada(t) {
    const e = t.janela.escala || 1;
    for (let k = 0; k < 8; k++) {
      await pausa(150);
      const n = await ler();
      if (n.tela.tela !== "comanda") return t;
      const a = t.tela.titulo, b = n.tela.titulo;
      // sobra da lista ainda na tela ("[Ide", "[Identificador] + [Enter]") = ainda entrando
      const sobra = (n.linhas || []).some((l) => /^\[?IDE|IDENTIFICADOR|\[ENTER/.test(norm(l.t)));
      const parado = a && b && Math.abs(a.x - b.x) <= 3 * e && Math.abs(a.cy - b.cy) <= 3 * e && !sobra && !acharTexto(n, "Carregando");
      t = { ...n, tela: { ...n.tela, numero: n.tela.numero ?? t.tela.numero, semNumero: n.tela.numero ? false : t.tela.semNumero } };
      if (parado) return t;
      anotar("tela-entrando", { titulo: b ? `${b.x},${b.cy}` : null });
    }
    return t;
  }

  /**
   * Abre a comanda na tela Comandas: clica no campo Identificador, apaga, digita o número e dá Enter. A PROVA é o
   * TÍTULO "Comanda N" (letra grande) depois do Enter: comanda errada = sai sem salvar e tenta de novo. Depois de
   * salvar, o banco ainda confere que o item entrou na comanda certa (robo.js).
   * A leitura do número PEQUENO no campo é só um atalho, nunca uma trava (0.3.4). Ela falhou em 4 comandas
   * diferentes: 11 ("11|" lido "III", 09/12), 1 (o "1" sozinho some, 10/12), 6 e 53 (Galpão 16/12: "53|" lido "sal"
   * e nada em 3x — 15 tentativas iguais, o robô nunca apertou Enter). Agora, a cada tentativa:
   *   - número certo no campo = Enter;
   *   - algo ILEGÍVEL no campo (letras que não são dígitos, ex. "sal") = Enter e confere pelo título;
   *   - campo vazio no OCR = Enter só para número de traço fino (1, 11...) ou a partir da 3ª tentativa;
   *   - OUTRO número legível (tecla perdida/dobrada) = apaga e digita de novo; com o mesmo tamanho e lido IGUAL de
   *     novo (ou na última tentativa) dá o Enter (o OCR pode ler sempre 3 como 8) — o título decide.
   * Apagar: tudo o que há no campo + folga (sobra de bipada no campo com 13 números não sai com 6 "apagar").
   */
  async function abrirComanda(numero, tLista) {
    // PDV+ 20.5.2: o campo Identificador ignora texto unicode; só teclas (VK). Se o SendInput não chegar,
    // manda as teclas por MENSAGEM direto na janela do Flutter (como o clique "msg").
    // Teclas de verdade primeiro (a busca de produto e o peso só funcionam com elas). "Por mensagem" é só a
    // reserva para o número da comanda e NÃO fica guardada para os próximos lançamentos.
    modoTecla = "real";
    const jeitos = [[modoClique, "campo", "real"], [outroClique(), "campo", "real"],
      [modoClique, "campo", "msg"], ["msg", "rotulo", "msg"]].filter((x, i, a) => i === 0 || a.slice(0, i).every((y) => y.join() !== x.join()));
    let jeito = 0;
    const vazioCom = new Set();   // modos de clique com que o campo ficou VAZIO (nem o OCR em 3x viu nada)
    const digitos = String(numero).split("");
    const tam = String(Number(numero)).length;
    let t = tLista;
    let vistoNoCampo = null;    // o PDV+ mostrou o número certo no campo pelo menos 1 vez
    let naoEncontrada = 0;      // "Comanda não encontrada" depois de um Enter sem ver
    let lidoAntes = null;       // outro número lido no campo na tentativa anterior
    for (let tentativa = 0; tentativa < 4; tentativa++) {
      const ultima = tentativa === 3;
      const [modo, onde, jeitoTecla] = jeitos[Math.min(jeito, jeitos.length - 1)];
      if (t.tela.tela !== "lista") t = await irParaLista();
      const e0 = t.janela.escala || 1, campoY = t.tela.campo.cy;
      // conferência lendo só a faixa do campo Identificador (rápido); o OCR da janela do PDV+ não pega outra janela
      // por cima. Depois do Enter o robô ainda confere que abriu a comanda CERTA.
      const regiaoCampo = { x: 0, y: Math.round(campoY - t.janela.y - 34 * e0), w: t.janela.w, h: Math.round(68 * e0) };
      const faixa = (v) => (v.linhas || []).flatMap((l) => l.p || []).filter((p) => Math.abs(p.y + p.h / 2 - campoY) < 40 * e0);
      // palavras na LINHA do texto digitado (o rótulo "Identificador" sobe para a borda; "Buscar" fica à direita)
      const naLinhaDoCampo = (v) => faixa(v).filter((p) => Math.abs(p.y + p.h / 2 - campoY) < 16 * e0
        && !/IDENT|IDCNT|NTIFIC|BUSC|ENTER/.test(norm(p.t)) && String(p.t ?? "").trim());
      const alvo = onde === "campo" ? t.tela.campo : (acharTexto(t, "Identificador") || t.tela.campo);
      await clicar(alvo.cx, alvo.cy, modo);
      await pausa(120);
      if (tentativa > 0) { try { const q = await aj.cmd({ cmd: "teclado" }); if (q.ok) anotar("teclado", { quem: q.quem }); } catch {} }
      // apagar: SEMPRE por tecla de verdade. O "apagar" por mensagem não funciona no Flutter: na reserva por
      // mensagem o número antigo ficava no campo e o novo era somado ("11" + "11" = "1111", foto de 09/12 21h).
      const sobra = Math.max(textoDoCampo(faixa(t)).length, naLinhaDoCampo(t).map((p) => String(p.t)).join("").length);
      const apagar = Array(Math.min(30, Math.max(tentativa === 0 ? 6 : 10, sobra + 4))).fill("back");
      if (jeitoTecla === "msg") {
        try { await teclas(...apagar); } catch (e) { anotar("apagar-falhou", { erro: e.message }); }   // PDV+ sem foco: segue só por mensagem
        await teclasMsg(...digitos);
      }
      else await teclas(...apagar, ...digitos);
      await pausa(120);
      let v = await ler(regiaoCampo);
      // o que está no campo: "certo", "ilegivel" (tem texto que não é número), "outro" (outro número), "vazio"
      const situacao = (x) => {
        if (numeroNoCampo(faixa(x), numero)) return "certo";
        const ps = naLinhaDoCampo(x);
        const txt = ps.map((p) => String(p.t)).join("");
        if (!txt || /^[|Il1iT!\[\]]$/.test(txt) && Number(numero) !== 1) return "vazio";   // só o cursor
        if (ps.some((p) => !/^[0-9OQDILTZSGB|!\[\]]+$/i.test(String(p.t)))) return txt.length <= tam + 3 ? "ilegivel" : "outro";
        return "outro";
      };
      let sit = situacao(v);
      if (sit === "vazio") {
        // nada no campo: número fino que o OCR não pega? relê só o campo, ampliado 3x
        const v3 = await aj.cmd({ cmd: "ocr", escala: 3, regiao: regiaoCampo }).catch(() => null);
        if (v3 && v3.ok) {
          normalizarOcr(v3);
          anotar("campo-3x", { textos: v3.linhas.map((l) => l.t).join(" | ").slice(0, 120) });
          sit = situacao(v3);
          v = v3;
        }
      }
      const lido = textoDoCampo(naLinhaDoCampo(v));
      const mesmoTamanho = () => { const d = digitosOcr(lido); return d.length === tam || (d.length === tam + 1 && /^[|Il1iT!\[\]]$/.test(lido.slice(-1))); };
      // OUTRO número do mesmo tamanho lido IGUAL em duas tentativas seguidas = o OCR lê sempre errado (tecla perdida
      // ou dobrada muda a cada vez); ou é a última tentativa
      const repetiu = sit === "outro" && lido && lido === lidoAntes;
      lidoAntes = sit === "outro" ? lido : null;
      const cegas = sit === "ilegivel" || (sit === "vazio" && (numeroFino(numero) || tentativa >= 2)) || (sit === "outro" && (ultima || repetiu) && mesmoTamanho());
      // campo VAZIO = o clique ou as teclas não chegaram: a próxima tentativa usa o próximo jeito. Com texto no campo
      // (mesmo lido errado, ex. "45|" = "431") o clique FUNCIONOU: tenta de novo do mesmo jeito.
      if (sit === "vazio") { vazioCom.add(modo); jeito++; }
      if (sit !== "certo" && !cegas) {
        anotar("numero-nao-apareceu", { tentativa, modo, tecla: jeitoTecla, campo: sit, textos: (v.linhas || []).map((l) => l.t).join(" | ").slice(0, 120) });
        t = await ler();
        continue;
      }
      if (cegas) anotar("enter-sem-ver", { tentativa, campo: sit, lido: naLinhaDoCampo(v).map((p) => p.t).join(" ").slice(0, 30), motivo: `o OCR não confirmou a comanda ${numero} no campo: confere pelo título` });
      else vistoNoCampo = true;
      if (jeitoTecla === "msg") await teclasMsg("enter"); else await teclas("enter");   // por mensagem o Enter do campo funciona
      await pausa(250);
      t = await depoisDoEnter();
      if (t.tela.tela === "comanda" && t.tela.semNumero) {
        const n = await numeroDoTitulo(t);
        if (n) t.tela = { ...t.tela, numero: n, semNumero: false };
        // só a comanda 1 tem número que pode sumir até no título (traço fino); o banco confere depois
        else if (numero === 1) anotar("titulo-sem-numero", { aceito: 1 });
      }
      if (t.tela.tela === "comanda" && (t.tela.numero === numero || (t.tela.semNumero && numero === 1))) {
        comandaAberta = numero;
        t = await telaParada(t);
        // só troca o clique guardado com PROVA: com o jeito antigo o campo ficou vazio e com este apareceu texto
        if (modo !== modoClique && vazioCom.has(modoClique) && sit !== "vazio") { anotar("modo-clique", { de: modoClique, para: modo }); modoClique = modo; }
        if (jeitoTecla !== modoTecla) { anotar("modo-tecla", { de: modoTecla, para: jeitoTecla }); modoTecla = jeitoTecla; }
        return t;
      }
      if (t.tela.tela === "aviso" && t.tela.aviso === "outro-aparelho") {
        anotar("comanda-em-outro-aparelho", { texto: t.tela.texto });
        await fotografar("outro-aparelho");
        await fecharAviso(t);
        if (!(await descartar())) throw new ErroRobo(`A comanda ${numero} está aberta em outro aparelho (o PDV+ disse: "${t.tela.texto}") e não consegui voltar para Comandas.`, { nadaLancado: true, pausar: true });
        throw new ErroRobo(`A comanda ${numero} está aberta em outro aparelho (o PDV+ disse: "${t.tela.texto}"). Nada foi lançado: o robô tenta de novo daqui a pouco.`, { nadaLancado: true, causa: "pdv" });
      }
      if (t.tela.tela === "aviso" && t.tela.aviso === "comanda-nao-encontrada") {
        await fecharAviso(t);
        // o número estava certo no campo e o PDV+ disse que não existe
        if (!cegas) throw new ErroRobo(`O PDV+ diz que a comanda ${numero} não existe.`, { nadaLancado: true });
        naoEncontrada++;
        anotar("abriu-errado", { tentativa, tela: "aviso comanda-nao-encontrada" });
        if (naoEncontrada >= 2) throw new ErroRobo(`O PDV+ diz que a comanda ${numero} não existe.`, { nadaLancado: true });
        t = await ler();
        continue;
      }
      if (t.tela.tela !== "lista") {
        // comanda errada (tecla perdida/dobrada), aviso ou outra tela: sai SEM salvar e tenta de novo
        anotar("abriu-errado", { tentativa, tela: t.tela.tela + (t.tela.numero ? " " + t.tela.numero : "") + (t.tela.aviso ? " " + t.tela.aviso : ""), ...(t.tela.texto ? { texto: t.tela.texto } : {}) });
        if (t.tela.tela === "aviso") await fecharAviso(t);
        else if (!(await descartar())) throw new ErroRobo(`Abri outra tela no lugar da comanda ${numero} e não consegui voltar para Comandas sem salvar.`, { nadaLancado: true, pausar: true });
        t = await ler();
      } else anotar("enter-sem-efeito", { tentativa });
    }
    throw new ErroRobo(vistoNoCampo ? `A comanda ${numero} não abriu no PDV+.` : `Digitei a comanda ${numero}, mas o número não apareceu no campo Identificador do PDV+.`, { nadaLancado: true });
  }

  /**
   * Um item na comanda aberta. `tAgora` = a última leitura COMPLETA da tela (a comanda): não lê de novo à toa.
   * Devolve a leitura completa da comanda depois do item (para o próximo item e para o "Salvar").
   * Velocidade (09/12): as conferências leem só a REGIÃO necessária (linha da busca, valor do peso) e o teclado
   * de peso é clicado numa ida só; as conferências de segurança continuam todas.
   */
  /**
   * TOTAL DA COMANDA como juiz de cada item (backtest de 10/12: o Flutter perde teclas e o Enter da busca às vezes
   * não chega — o produto não entrava, o robô salvava sem ele e o pedido ficava em dúvida). Espera o total subir.
   */
  async function esperarTotal(t0, antes, ms = 2500) {
    let t = t0, total = totalDaTela(t);
    const fim = Date.now() + ms * Math.max(fator, 0.05);
    while ((total == null || total < antes + 0.005) && Date.now() < fim) {
      await pausa(150);
      t = await ler();
      if (t.tela.tela !== "comanda") break;
      total = totalDaTela(t);
    }
    return { t, total };
  }

  /**
   * Confere no total que o item entrou UMA vez: não subiu = não entrou; subiu ~2x o valor = entrou 2 vezes (sai sem
   * salvar). Total que não dá para ler ou item sem preço: segue sem essa conferência (o banco confere depois).
   */
  async function conferirTotal(r, passo, conta) {
    if (r.total == null) { conta.total = null; anotar("total-sem-leitura", {}); return; }
    const subiu = r.total - conta.total;
    if (subiu < 0.005) await falharAntesDeSalvar(`O ${passo.nome} não entrou na comanda (o total não mudou).`);
    if (subiu > passo.valor * 1.75) await falharAntesDeSalvar(`O PDV+ lançou o ${passo.nome} mais de uma vez (o total subiu R$ ${subiu.toFixed(2).replace(".", ",")}).`);
    conta.total = r.total;
  }

  async function lancarPasso(passo, numero, tAgora, repetindo = false, conta = { total: null }) {
    let t = tAgora && tAgora.tela && tAgora.tela.tela === "comanda" ? tAgora : await ler();
    if (!naComanda(t, numero)) await falharAntesDeSalvar(`Saí da comanda ${numero} sem querer.`);
    // aviso depois do Enter da busca. "Nenhum produto encontrado" pode ser a categoria errada marcada (o clique em
    // "Todos" se perdeu: a busca só procura na categoria marcada): fecha, clica em "Todos" e repete UMA vez.
    // Nada entrou na comanda com o aviso, então repetir é seguro.
    const avisoDaBusca = async (tAviso) => {
      if (!repetindo && tAviso.tela.aviso === "produto-nao-encontrado") {
        anotar("produto-nao-achado-repete", { termo: passo.termo });
        await fecharAviso(tAviso);
        let tc = await ler();
        if (naComanda(tc, numero)) {
          const todos = acharTexto(tc, "Todos");
          if (todos) { await clicar(todos.cx, todos.cy); await pausa(150); tc = await ler(); }
          return lancarPasso(passo, numero, tc, true, conta);
        }
      }
      return falharAntesDeSalvar(tAviso.tela.aviso === "etiquetadora" ? `O PDV+ recusou o código ${passo.termo} (etiqueta de balança).`
        : tAviso.tela.texto ? `O PDV+ deu um aviso ao lançar "${passo.termo}": "${tAviso.tela.texto}".` : `O PDV+ não encontrou o produto "${passo.termo}".`);
    };
    const j = t.janela, e = j.escala || 1;
    const titulo = t.tela.titulo;
    const lupa = { x: titulo.x - 45 * e, y: titulo.cy + 47 * e };
    // Palavras na linha da busca (texto digitado). Busca aberta: no lugar da lupa fica um "X" (fecha a busca) e o
    // texto começa logo depois; à direita fica o botão "1x". Vale a palavra cujo MEIO está à direita do ícone: no
    // Galpão (10/12) o "ALMOÇO" começava 17 px depois da lupa e o limite antigo (+20 px pelo começo da palavra,
    // com o título lido 4 px diferente) cortava ele fora — o robô achava que a busca não tinha aberto.
    const naLinha = (v) => (v.linhas || []).flatMap((l) => l.p || [])
      .filter((p) => Math.abs(p.y + p.h / 2 - lupa.y) < 22 * e && p.x + (p.w || 0) / 2 > lupa.x + 8 * e && p.x < lupa.x + 600 * e
        && !/^[1Il|!]x$/i.test(String(p.t).trim()) && !/^[xX×✕]$/.test(String(p.t).trim()));
    const regiaoBusca = { x: 0, y: Math.round(lupa.y - j.y - 28 * e), w: Math.round(Math.min(j.w, lupa.x - j.x + 700 * e)), h: Math.round(56 * e) };
    const soLetras = (x) => norm(x).replace(/[^A-Z0-9]/g, "");
    const apareceu = (v) => {
      const txt = naLinha(v).map((p) => p.t).join(" ");
      const numero = /^\d+$/.test(passo.termo);
      const alvo = numero ? passo.termo : soLetras(passo.termo), lido = numero ? digitosOcr(txt) : soLetras(txt);
      if (!alvo.length) return false;
      // nome comprido pode ter rolado no campo e mostrar só o fim (faltam MUITAS letras): vale o fim
      if (!numero && alvo.length >= 10 && lido.length < alvo.length - 3) return lido.includes(alvo.slice(-5));
      return termoInteiro(lido, alvo);
    };
    const escrever = async (apagar) => {
      if (modoTecla === "msg") { await teclasMsg(...Array(30).fill("back")); await textoMsg(passo.termo); return; }
      if (apagar > 0) await teclas(...Array(apagar).fill("back"));   // limpa sem Ctrl+A (nada de Ctrl: ver Iniciar do Windows)
      // só números (código de barras/código) vai por teclas VK; nome vai em unicode (acentos)
      if (/^\d+$/.test(passo.termo)) await teclas(...passo.termo.split(""));
      else await texto(passo.termo);
    };
    // Abre a busca e CONFERE que o termo apareceu antes do Enter. O botão "1x" (que dizia se a busca estava
    // fechada) não é lido pelo OCR no PDV+ 20.5.2. Cada tentativa olha a ÚLTIMA leitura: texto na linha = busca
    // ABERTA → clica no CAMPO (nunca na lupa: ali fica o X, que FECHA a busca — foi o que a 2ª tentativa fazia no
    // Galpão em 10/12) e apaga o que tem (+ folga; na 2ª, no mínimo o termo inteiro); sem texto = fechada → clica
    // na lupa (o campo abre vazio).
    // o "X" no lugar da lupa também diz que a busca está aberta (mesmo se o OCR não leu o texto do campo)
    const xNaLupa = (v) => (v.linhas || []).flatMap((l) => l.p || []).some((p) => /^[xX×✕]$/.test(String(p.t).trim())
      && Math.abs(p.x + (p.w || 0) / 2 - lupa.x) < 16 * e && Math.abs(p.y + p.h / 2 - lupa.y) < 22 * e);
    let digitou = false;
    let atual = t;
    for (let tentativa = 0; tentativa < 3 && !digitou; tentativa++) {
      const naBusca = naLinha(atual).map((p) => String(p.t)).join(" ");
      const aberta = naBusca.length > 0 || xNaLupa(atual);
      // 3ª tentativa: o outro jeito de clicar (se o quiosque deixar o clique passar)
      const modoBusca = tentativa === 2 ? outroClique() : modoClique;
      if (aberta) await clicar(lupa.x + 300 * e, lupa.y, modoBusca);
      else await clicar(lupa.x, lupa.y, modoBusca);
      await pausa(180);
      const apagar = aberta ? Math.min(40, Math.max(8, naBusca.length + 4, tentativa > 0 ? passo.termo.length + 4 : 0)) : 0;
      await escrever(apagar);
      await pausa(120);
      let v = await ler(regiaoBusca);                       // só a linha da busca: rápido
      digitou = apareceu(v);
      if (!digitou) {
        v = await ler();                                     // tela inteira: aviso? saiu da comanda?
        if (v.tela.tela === "aviso") { await fecharAviso(v); v = await ler(); }
        digitou = v.tela.tela === "comanda" && apareceu(v);
        if (!digitou) anotar("busca-sem-termo", { tentativa, textos: naLinha(v).map((p) => p.t).join(" ") });
        atual = v;
      }
    }
    if (!digitou) await falharAntesDeSalvar(`A busca de produto do PDV+ não abriu (procurando "${passo.termo}").`);
    // "Mais de um produto encontrado. Selecione qual deseja inserir." (nome que é começo de outro: "TESTE" e
    // "TESTE 2"): fecha o aviso e clica no cartão com o nome EXATO. Nada entrou com o aviso; sem cartão único,
    // para sem lançar.
    let escolheu = false;
    const escolherCartao = async (tAviso) => {
      escolheu = true;
      await fecharAviso(tAviso);
      const tg = await ler();
      const c = naComanda(tg, numero) ? cartaoDoProduto(tg, passo.nome) : null;
      anotar("varios-produtos", { nome: passo.nome, cartao: c });
      if (!c) await falharAntesDeSalvar(`O PDV+ achou mais de um produto com "${passo.termo}" e não achei o cartão "${passo.nome}". Deixe o nome do produto único no cadastro.`);
      await clicar(c.cx, c.cy);
      await pausa(300);
    };
    await digitar("enter");
    if (passo.kg != null) {
      t = await esperarTela((x) => x.tela.tela === "quantidade" || x.tela.tela === "aviso", 3500, 120);
      if (t && t.tela.aviso === "varios-produtos" && !escolheu) { await escolherCartao(t); t = await esperarTela((x) => x.tela.tela === "quantidade" || x.tela.tela === "aviso", 3500, 120); }
      if (t && t.tela.tela === "aviso") return avisoDaBusca(t);
      if (!t) await falharAntesDeSalvar(`O teclado de peso do ${passo.nome} não abriu.`);
      // PDV+ 20.5.2: o diálogo de quantidade tem teclado NA TELA (1-9, 00, 0, ⌫, CANCELAR, CONFIRMAR) e ignora
      // os números do teclado do computador (só o "apagar" funcionava). O robô clica nos botões da tela, todos
      // numa ida só ("cliques"), e confere o peso lendo só o pedaço do diálogo.
      const tDialogo = t;
      const q = acharTexto(tDialogo, "Quantidade");
      const regiaoPeso = q ? { x: Math.round(q.cx - j.x - 270 * e), y: Math.round(q.cy - j.y - 105 * e), w: Math.round(540 * e), h: Math.round(150 * e) } : null;
      let certo = false;
      for (let tentativa = 0; tentativa < 2 && !certo; tentativa++) {
        const bt = botoesQuantidade(tDialogo);
        if (!bt) await falharAntesDeSalvar(`Não achei o teclado de quantidade do ${passo.nome} na tela.`);
        const lista = [...Array(tentativa ? 7 : 4).fill(bt.back), ...passo.gramas.split("").map((d) => bt[d])];   // 1,000 -> 0,000 -> 0,458
        await cliquesMsg(lista);
        await pausa(150);
        t = await ler(regiaoPeso || undefined);
        certo = !!acharTexto(t, passo.mostra);
        if (!certo) {
          t = await ler();
          certo = t.tela.tela === "quantidade" && !!acharTexto(t, passo.mostra);
          if (!certo) anotar("peso-errado", { tentativa, esperado: passo.mostra, textos: (t.linhas || []).map((l) => l.t).filter((x) => /\d,\d{3}/.test(x)).join(" ") });
        }
      }
      if (!certo) await falharAntesDeSalvar(`O peso ${passo.mostra} kg não apareceu certo no PDV+.`);
      // CONFIRMAR: o diálogo fecha em ~0,5 s (trilhas de 10/12). Ainda aberto 3 s depois, com o peso certo = o
      // clique se perdeu (o item só entra quando o diálogo fecha): clica de novo, uma vez.
      const conf = acharTexto(tDialogo, "CONFIRMAR");
      for (let k = 0; k < 2; k++) {
        if (conf) await clicar(conf.cx, conf.cy); else await teclas("enter");
        await pausa(200);
        t = await esperarTela((x) => x.tela.tela === "comanda" || x.tela.tela === "aviso", 3000, 120);
        if (t) break;
        const ainda = await ler();
        if (!(ainda.tela.tela === "quantidade" && acharTexto(ainda, passo.mostra))) { t = ainda; break; }
        anotar("confirmar-de-novo", { peso: passo.mostra });
      }
      if (!t || !naComanda(t, numero)) await falharAntesDeSalvar(`O PDV+ não aceitou o peso do ${passo.nome}.`);
      if (conta.total != null && passo.valor > 0) { const r = await esperarTotal(t, conta.total); t = r.t; await conferirTotal(r, passo, conta); }
    } else {
      await pausa(300);
      t = await ler();
      if (t.tela.aviso === "varios-produtos" && !escolheu) { await escolherCartao(t); t = await ler(); }
      // NÃO dar Enter de novo se o termo continuar na busca: no PDV+ 20.6.0 a busca às vezes fica aberta com o
      // código mesmo depois de o produto entrar (trilha de 10/12 13:47, comanda 4) — o 2º Enter lançaria 2 vezes.
      if (t.tela.tela === "aviso") return avisoDaBusca(t);
      if (t.tela.tela === "quantidade") {
        // produto que pede quantidade (não deveria, para bebida): confirma 1
        const conf = acharTexto(t, "CONFIRMAR");
        if (conf) await clicar(conf.cx, conf.cy); else await teclas("enter");
        await pausa(200);
        t = await esperarTela((x) => x.tela.tela === "comanda", 3000, 120) || t;
      }
      if (conta.total != null && passo.valor > 0 && t.tela.tela === "comanda") {
        let r = await esperarTotal(t, conta.total);
        // total parado e o termo ainda na busca = o Enter se perdeu (o produto NÃO entrou): Enter de novo, uma vez.
        // Só com o total como prova: sem ele, um 2º Enter lançaria 2 vezes (a busca às vezes fica aberta, ver acima)
        if (!escolheu && r.total != null && r.total < conta.total + 0.005 && naComanda(r.t, numero) && apareceu(r.t)) {
          anotar("enter-de-novo", { termo: passo.termo, total: r.total });
          await teclas("enter");
          await pausa(300);
          const t2 = await ler();
          if (t2.tela.tela === "aviso") return avisoDaBusca(t2);
          r = await esperarTotal(t2, conta.total);
        }
        t = r.t;
        if (t.tela.tela === "aviso") return avisoDaBusca(t);
        await conferirTotal(r, passo, conta);
      }
    }
    return t;
  }

  return {
    nome: "pdv",
    usaTela: true,
    /** O robô está clicando com o mouse de verdade (e não por mensagem)? Aí o quiosque tem que deixar o clique passar. */
    get cliqueReal() { return modoClique !== "msg"; },
    /** Sai do que estiver aberto SEM SALVAR e volta para a lista de Comandas. true = está na lista. */
    async limpar() {
      try {
        const r = await aj.cmd({ cmd: "janela" });
        if (!r.ok) return false;
        await aj.cmd({ cmd: "frente" });
        const t = await ler();
        if (t.tela.tela === "lista") return true;
        anotar("limpar", { de: t.tela.tela + (t.tela.aviso ? " " + t.tela.aviso : "") });
        const ok = await descartar();
        return ok && (await ler()).tela.tela === "lista";
      } catch { return false; }
    },
    /** Modo da tela neste lançamento: no "fundo" o quiosque fica por cima e o clique de verdade cairia nele. */
    prepararTela(modo) { cliqueRealPermitido = modo !== "fundo"; },
    ultimaTrilha() { return trilha.slice(-80); },
    get aoProgresso() { return aoProgresso; },
    set aoProgresso(fn) { aoProgresso = fn; },
    async lancar(pedido) {
      trilha = []; fotografou = false;
      anotar("inicio", { comanda: pedido.comanda, itens: passosDoPedido(pedido).map((p) => p.termo + (p.kg != null ? " " + p.mostra + "kg" : "")).join(", ") });
      salvou = false;
      try { await this._lancar(pedido); anotar("fim-ok"); }
      catch (e0) {
        let e = e0;
        anotar("erro", { msg: e.message });
        const foto = await fotografar("erro");
        if (!(e instanceof ErroRobo) && !salvou) {
          // erro inesperado antes do CTRL+S: nada foi gravado no PDV+; sai da comanda sem salvar
          const limpo = await descartar();
          e = new ErroRobo(`Erro no robô: ${e0.message}.` + (limpo ? " Nada foi lançado." : " Não consegui sair da comanda sem salvar: confira o PDV+."), { nadaLancado: limpo, pausar: !limpo });
        }
        e.trilha = trilha.slice(); e.foto = e.foto || foto;
        throw e;
      }
    },
    /** Só olha: traz o PDV+ para frente, lê a tela e tira uma foto. Não clica nem digita. */
    async diagnosticar() {
      trilha = []; fotografou = false;
      const j = await aj.cmd({ cmd: "janela" });
      if (!j.ok) return { ok: false, erro: j.erro || "O PDV+ não está aberto.", trilha };
      const f = await aj.cmd({ cmd: "frente" });
      await pausa(400);
      const t = await ler();
      const foto = await fotografar("diagnostico");
      return { ok: true, janela: j, naFrente: !!f.ok, tela: t.tela, textos: (t.linhas || []).map((l) => l.t), foto, trilha };
    },
    /**
     * TESTE DAS COMANDAS (0.3.4, Painel > Teste): abre a comanda como num lançamento (campo, Enter, título) e sai
     * SEM SALVAR. Não digita produto nem aperta Salvar. Devolve como conferiu e quanto tempo levou.
     */
    async testarComanda(numero) {
      trilha = []; fotografou = false; salvou = false;
      const t0 = Date.now();
      anotar("teste-inicio", { comanda: numero });
      try {
        let r = await aj.cmd({ cmd: "janela" });
        if (!r.ok) throw new ErroRobo("O PDV+ não está aberto neste computador.", { nadaLancado: true, pausar: true });
        if (r.elevado && !r.euElevado) throw new ErroRobo("O PDV+ está aberto como ADMINISTRADOR e o Windows bloqueia o robô. Feche o PDV+ e abra de novo pelo ícone da Área de Trabalho.", { nadaLancado: true, pausar: true });
        r = await aj.cmd({ cmd: "frente" });
        if (!r.ok) throw new ErroRobo("Não consegui trazer o PDV+ para frente.", { nadaLancado: true, pausar: true });
        await pausa(120);
        let t = await irParaLista();
        comandaAberta = null;
        t = await abrirComanda(Number(numero), t);
        modoTecla = "real";
        const abriuEm = Date.now() - t0;
        if (!(await descartar())) throw new ErroRobo(`Abri a comanda ${numero}, mas não consegui sair sem salvar: confira o PDV+.`, { nadaLancado: true, pausar: true });
        const passos = trilha.map((p) => p.passo);
        return {
          ok: true, numero: Number(numero), ms: Date.now() - t0, abriuEm,
          campo: passos.includes("enter-sem-ver") ? "título" : "campo",
          repeticoes: passos.filter((p) => ["numero-nao-apareceu", "abriu-errado", "enter-sem-efeito"].includes(p)).length,
          trilha: trilha.slice(),
        };
      } catch (e) {
        anotar("erro", { msg: e.message });
        const foto = await fotografar("teste-comanda");
        let limpo = true;
        if (!(e instanceof ErroRobo)) limpo = await descartar();
        return { ok: false, numero: Number(numero), ms: Date.now() - t0, erro: e.message, parar: !!e.pausar || !limpo, trilha: trilha.slice(), foto };
      }
    },
    async _lancar(pedido) {
      const numero = Number(pedido.comanda);
      const passos = passosDoPedido(pedido);
      if (!numero || !passos.length) throw new ErroRobo("Pedido sem comanda ou sem itens.", { nadaLancado: true });
      progresso(0.06, "trazendo o PDV+ para frente");
      let r;
      try {
        r = await aj.cmd({ cmd: "janela" });
        if (!r.ok) throw new ErroRobo("O PDV+ não está aberto neste computador.", { nadaLancado: true, pausar: true });
        if (r.elevado && !r.euElevado) throw new ErroRobo("O PDV+ está aberto como ADMINISTRADOR (acontece quando ele é aberto pelo instalador depois de uma atualização) e o Windows bloqueia o robô. Feche o PDV+ e abra de novo pelo ícone da Área de Trabalho.", { nadaLancado: true, pausar: true });
        r = await aj.cmd({ cmd: "frente" });
        if (!r.ok) throw new ErroRobo("Não consegui trazer o PDV+ para frente.", { nadaLancado: true });
      } catch (e) {
        if (e instanceof ErroRobo) throw e;
        throw new ErroRobo(e.message, { nadaLancado: true, pausar: true });
      }
      await pausa(120);
      let t;
      try { t = await irParaLista(); }
      catch (e) { if (e instanceof ErroRobo) throw e; throw new ErroRobo("Não consegui ler a tela do PDV+: " + e.message, { nadaLancado: true }); }

      // abrir a comanda: clica no campo, digita, CONFERE no campo, Enter e confere o título (abrirComanda)
      progresso(0.14, "digitando o número da comanda");
      comandaAberta = null;
      t = await abrirComanda(numero, t);
      modoTecla = "real";                     // dentro da comanda (busca, peso, salvar): só teclas de verdade

      progresso(0.25, "comanda aberta");
      // categoria "Todos" (a busca só procura na categoria marcada)
      const todos = acharTexto(t, "Todos");
      if (todos) { await clicar(todos.cx, todos.cy); await pausa(150); }

      // total da comanda ao abrir: cada item tem que somar o valor dele (ver conferirTotal)
      const conta = { total: totalDaTela(t) };
      anotar("total-inicial", { total: conta.total });
      try {
        for (let k = 0; k < passos.length; k++) {
          progresso(0.28 + 0.52 * k / passos.length, `lançando ${passos[k].nome}${passos[k].kg != null ? " " + passos[k].mostra + " kg" : ""} (${k + 1}/${passos.length})`);
          t = await lancarPasso(passos[k], numero, t, false, conta);   // reaproveita a última leitura (não lê a tela de novo à toa)
        }
      } catch (e) {
        if (e instanceof ErroRobo) throw e;
        await falharAntesDeSalvar("Erro no robô: " + e.message + ".");
      }

      // salvar
      progresso(0.84, "salvando a comanda");
      salvou = true;
      {
        // clica no botão "CTRL+S - Salvar" da tela (sem Ctrl), com a posição da última leitura da comanda;
        // só se não achar o botão usa o Ctrl+S
        let tt = t && t.tela && t.tela.tela === "comanda" ? t : await ler();
        let b = acharTexto(tt, "Salvar") || acharTexto(tt, "CTRL+S");
        if (!b && tt === t) { tt = await ler(); b = acharTexto(tt, "Salvar") || acharTexto(tt, "CTRL+S"); }
        if (b) { anotar("salvar", { como: "botão" }); await clicar(b.cx, b.cy); }
        else { anotar("salvar", { como: "ctrl+s" }); await teclas("ctrl+s"); }
      }
      await pausa(200);
      t = await esperarTela((x) => x.tela.tela === "lista" || x.tela.tela === "atendente" || x.tela.tela === "aviso", 8000, 150);
      if (t && t.tela.tela === "atendente") t = await escolherAtendente(t, numero);
      if (t && t.tela.tela === "aviso") await avisoAoSalvar(t, numero);
      if (!t) {
        // salvar leva ≤ 1 s (trilhas de 10/12). Ainda na MESMA comanda 8 s depois, com o botão Salvar na tela e
        // sem "salvando/aguarde" = o clique se perdeu: clica de novo, uma vez. O banco confere depois (se tivesse
        // salvado 2 vezes, a conferência acusa e o pedido fica em dúvida).
        const ainda = await ler();
        const b = acharTexto(ainda, "Salvar") || acharTexto(ainda, "CTRL+S");
        if (naComanda(ainda, numero) && b && !acharTexto(ainda, "Salvando") && !acharTexto(ainda, "Aguarde") && !acharTexto(ainda, "Carregando")) {
          anotar("salvar-de-novo", {});
          await clicar(b.cx, b.cy);
          await pausa(200);
          t = await esperarTela((x) => x.tela.tela === "lista" || x.tela.tela === "atendente", 8000, 150);
          if (t && t.tela.tela === "atendente") t = await escolherAtendente(t, numero);
        } else if (ainda.tela.tela === "atendente") t = await escolherAtendente(ainda, numero);
        else if (ainda.tela.tela === "aviso") await avisoAoSalvar(ainda, numero);
      }
      if (!t) throw new ErroRobo(`Apertei CTRL+S na comanda ${numero}, mas o PDV+ não voltou para a lista. Confira a comanda.`, { nadaLancado: false, pausar: true });
      registrar("robo-pdv", { comanda: numero, passos: passos.length });
    },
    parar() { aj.parar(); },
  };
}
