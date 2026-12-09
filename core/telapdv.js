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
        if (!l) continue;
        let j; try { j = JSON.parse(l); } catch { continue; }
        if (j.pronto) { this._prontoOk?.(j); continue; }
        const f = this.fila.get(j.id);
        if (f) { this.fila.delete(j.id); clearTimeout(f.t); f.ok(j); }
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

/** Em que tela o PDV+ está. */
export function reconhecer(tela) {
  const j = tela.janela || { x: 0, y: 0, escala: 1 };
  const topo = j.y + 110 * (j.escala || 1);
  const tem = (t, o) => acharTexto(tela, t, o);
  if (tem("Comanda não encontrada")) return { tela: "aviso", aviso: "comanda-nao-encontrada" };
  if (tem("Nenhum produto encontrado")) return { tela: "aviso", aviso: "produto-nao-encontrado" };
  if (tem("Balança etiquetadora")) return { tela: "aviso", aviso: "etiquetadora" };
  if (tem("Descartar e sair")) return { tela: "descartar" };
  if (tem("Quantidade") && tem("CONFIRMAR")) return { tela: "quantidade" };
  for (const l of tela.linhas || []) {
    // o OCR às vezes troca dígito por letra parecida (6 vira G, 0 vira O, 1 vira l...) ou cola "Comanda6"
    // "COMANDAS" (título da lista) não pode virar "Comanda 5": colado ao título só vale se começar com dígito
    const m = norm(l.t).match(/^COMANDA(?: ([0-9OQDILTZSGB|]{1,5})|([0-9][0-9OQDILTZSGB|]{0,4}))(?![A-Z0-9])/);
    if (m && l.p?.[0] && l.p[0].y < topo) {
      const numero = Number(digitosOcr(m[1] || m[2]));
      if (numero > 0) return { tela: "comanda", numero, titulo: acharTexto(tela, "Comanda") || { x: l.p[0].x, cy: Math.round(l.p[0].y + l.p[0].h / 2) } };
    }
  }
  const titulo = tem("Comandas", { acima: topo });
  if (titulo && (tem("Identificador") || tem("Buscar"))) {
    // o campo fica na mesma altura do botão "Buscar" (com texto digitado, o rótulo "Identificador" sobe)
    const b = tem("Buscar"), r = tem("Identificador");
    const campo = b ? { cx: Math.round(j.x + (j.w || 1200) * 0.4), cy: b.cy } : r;
    return { tela: "lista", titulo, campo };
  }
  if (tem("Vendas") && tem("Totais") && tem("Comandas")) return { tela: "inicio", atalho: tem("Comandas") };
  return { tela: "desconhecida" };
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
    passos.push({ termo: termoBusca(pedido.prato.codigo, pedido.prato.nome), nome: pedido.prato.nome, kg, gramas: String(Math.round(kg * 1000)), mostra: kg.toFixed(3).replace(".", ",") });
  }
  for (const b of pedido.bebidas || []) {
    for (let i = 0; i < b.qtd; i++) passos.push({ termo: termoBusca(b.lido || b.codigo, b.nome), nome: b.nome });
  }
  return passos;
}

/* ---------------- a receita ---------------- */
export function executorTelaPdv({ ajudante = new AjudanteTela(), registrar = () => {}, fator = 1, pastaDiag = null } = {}) {
  const aj = ajudante;
  const pausa = (ms) => espera(ms * fator);   // fator < 1 só nos testes
  // TRILHA: passo a passo do lançamento atual (o que o robô fez e o que viu), para o relatório do suporte
  let trilha = [];
  let fotografou = false;
  let salvou = false;
  // "msg" = mensagem direto na janela do PDV+ (não passa pelo quiosque); "real" = mouse de verdade.
  // O robô aprende qual funciona neste computador ao digitar a comanda e passa a usar esse.
  let modoClique = "msg";
  const anotar = (passo, extra = {}) => { trilha.push({ em: new Date().toISOString().slice(11, 23), passo, ...extra }); if (trilha.length > 200) trilha.shift(); };
  const ler = async () => {
    let r = await aj.cmd({ cmd: "ocr" });
    if (!r.ok && /minimizada/i.test(r.erro || "")) {
      anotar("pdv-minimizado", {});
      await aj.cmd({ cmd: "frente" });
      await pausa(600);
      r = await aj.cmd({ cmd: "ocr" });
    }
    if (!r.ok) { anotar("ocr-falhou", { erro: r.erro }); throw new Error(r.erro); }
    r.tela = reconhecer(r);
    anotar("leu", { tela: r.tela.tela + (r.tela.numero ? " " + r.tela.numero : "") + (r.tela.aviso ? " " + r.tela.aviso : ""), textos: (r.linhas || []).slice(0, 14).map((l) => l.t).join(" | ").slice(0, 400) });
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
  const esperarTela = async (pred, ms = 6000) => {
    const fim = Date.now() + ms * Math.max(fator, 0.05);
    let t = null;
    while (Date.now() < fim) {
      t = await ler();
      if (pred(t)) return t;
      await pausa(250);
    }
    return null;
  };
  const clicar = async (x, y, modo = modoClique) => {
    const r = await aj.cmd({ cmd: "clicar", x: Math.round(x), y: Math.round(y), modo });
    anotar("clicar", { x: Math.round(x), y: Math.round(y), modo, alvo: r.alvo });
    if (!r.ok) throw new Error(r.erro);
  };
  const teclas = async (...lista) => { anotar("teclas", { lista: lista.join(" ") }); const r = await aj.cmd({ cmd: "teclas", lista }); if (!r.ok) throw new Error(r.erro); };
  const texto = async (t) => { anotar("texto", { t }); const r = await aj.cmd({ cmd: "texto", t }); if (!r.ok) throw new Error(r.erro); };

  /** Os avisos do PDV+ ("Ops!") só fecham clicando em OK (o Enter não fecha). */
  async function fecharAviso(t) {
    const ok = acharTexto(t, "OK", { abaixo: (acharTexto(t, "Ops") || { cy: -Infinity }).cy });
    if (ok) { await clicar(ok.cx, ok.cy); await pausa(450); }
    const d = await ler();
    if (d.tela.tela === "aviso" && ok) { await clicar(ok.cx, ok.cy, modoClique === "msg" ? "real" : "msg"); await pausa(450); }
    else if (d.tela.tela === "aviso") { await teclas("esc"); await pausa(400); }
  }

  /** Sai da comanda sem salvar. true = voltou para a lista de Comandas. */
  async function descartar() {
    try {
      for (let tentativa = 0; tentativa < 4; tentativa++) {
        const t = await ler();
        const s = t.tela;
        if (s.tela === "lista") return true;
        if (s.tela === "aviso") { await fecharAviso(t); continue; }
        if (s.tela === "quantidade") { await teclas("esc"); await pausa(400); continue; }
        if (s.tela === "descartar") { const b = acharTexto(t, "Descartar e sair"); await clicar(b.cx, b.cy); await pausa(800); continue; }
        if (s.tela === "comanda") {
          const e = t.janela.escala || 1;
          await clicar(s.titulo.x - 45 * e, s.titulo.cy);   // seta voltar, à esquerda do título
          await pausa(700);
          continue;
        }
        await teclas("esc"); await pausa(400);
      }
      return (await ler()).tela.tela === "lista";
    } catch { return false; }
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
    if (["aviso", "comanda", "quantidade", "descartar"].includes(t.tela.tela)) {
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

  async function lancarPasso(passo, numero) {
    let t = await ler();
    if (t.tela.tela !== "comanda" || t.tela.numero !== numero) await falharAntesDeSalvar(`Saí da comanda ${numero} sem querer.`);
    const e = t.janela.escala || 1;
    const titulo = t.tela.titulo;
    const lupa = { x: titulo.x - 45 * e, y: titulo.cy + 47 * e };
    // busca fechada mostra o botão "1x"; aberta, o campo ocupa a linha
    const fechada = acharTexto(t, "1x", { acima: lupa.y + 25 * e, abaixo: lupa.y - 25 * e });
    if (fechada) await clicar(lupa.x, lupa.y);
    else await clicar(lupa.x + 300 * e, lupa.y);
    await pausa(400);
    await teclas("ctrl+a");
    await texto(passo.termo);
    await pausa(700);
    await teclas("enter");
    await pausa(900);
    t = await ler();
    if (t.tela.tela === "aviso") await falharAntesDeSalvar(t.tela.aviso === "etiquetadora" ? `O PDV+ recusou o código ${passo.termo} (etiqueta de balança).` : `O PDV+ não encontrou o produto "${passo.termo}".`);
    if (passo.kg != null) {
      if (t.tela.tela !== "quantidade") t = await esperarTela((x) => x.tela.tela === "quantidade", 3000);
      if (!t) await falharAntesDeSalvar(`O teclado de peso do ${passo.nome} não abriu.`);
      await teclas(...Array(8).fill("back"), ...passo.gramas.split(""));
      await pausa(400);
      t = await ler();
      if (!acharTexto(t, passo.mostra)) await falharAntesDeSalvar(`O peso ${passo.mostra} kg não apareceu certo no PDV+.`);
      await teclas("enter");
      await pausa(800);
      t = await ler();
      if (t.tela.tela !== "comanda") await falharAntesDeSalvar(`O PDV+ não aceitou o peso do ${passo.nome}.`);
    } else if (t.tela.tela === "quantidade") {
      // produto que pede quantidade (não deveria, para bebida): confirma 1
      await teclas("enter"); await pausa(600);
    }
  }

  return {
    nome: "pdv",
    usaTela: true,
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
    async _lancar(pedido) {
      const numero = Number(pedido.comanda);
      const passos = passosDoPedido(pedido);
      if (!numero || !passos.length) throw new ErroRobo("Pedido sem comanda ou sem itens.", { nadaLancado: true });
      let r;
      try {
        r = await aj.cmd({ cmd: "janela" });
        if (!r.ok) throw new ErroRobo("O PDV+ não está aberto neste computador.", { nadaLancado: true, pausar: true });
        r = await aj.cmd({ cmd: "frente" });
        if (!r.ok) throw new ErroRobo("Não consegui trazer o PDV+ para frente.", { nadaLancado: true });
      } catch (e) {
        if (e instanceof ErroRobo) throw e;
        throw new ErroRobo(e.message, { nadaLancado: true, pausar: true });
      }
      await pausa(300);
      let t;
      try { t = await irParaLista(); }
      catch (e) { if (e instanceof ErroRobo) throw e; throw new ErroRobo("Não consegui ler a tela do PDV+: " + e.message, { nadaLancado: true }); }

      // abrir a comanda: clica no campo, digita e CONFERE que o número apareceu no campo antes do Enter
      let digitou = false;
      const jeitos = [[modoClique, "campo"], [modoClique === "msg" ? "real" : "msg", "campo"], ["msg", "rotulo"], ["real", "rotulo"]];
      for (let tentativa = 0; tentativa < jeitos.length && !digitou; tentativa++) {
        const [modo, onde] = jeitos[tentativa];
        const alvo = onde === "campo" ? t.tela.campo : (acharTexto(t, "Identificador") || t.tela.campo);
        await clicar(alvo.cx, alvo.cy, modo);
        await pausa(350);
        await teclas("ctrl+a", "back");
        await texto(String(numero));
        await pausa(400);
        const v = await ler();
        const b = acharTexto(v, "Buscar");
        digitou = (v.linhas || []).some((l) => (l.p || []).some((p) => digitosOcr(p.t) === String(numero) && (!b || Math.abs(p.y + p.h / 2 - b.cy) < 40 * (v.janela.escala || 1))));
        if (!digitou) anotar("numero-nao-apareceu", { tentativa, modo });
        else if (modo !== modoClique) { anotar("modo-clique", { de: modoClique, para: modo }); modoClique = modo; }
        t = v;
      }
      if (!digitou) throw new ErroRobo(`Digitei a comanda ${numero}, mas o número não apareceu no campo Identificador do PDV+.`, { nadaLancado: true });
      await teclas("enter");
      t = await esperarTela((x) => (x.tela.tela === "comanda" && x.tela.numero === numero) || x.tela.tela === "aviso", 6000);
      if (!t) await falharAntesDeSalvar(`A comanda ${numero} não abriu.`);
      if (t.tela.tela === "aviso") { await fecharAviso(t); await falharAntesDeSalvar(`O PDV+ diz que a comanda ${numero} não existe.`); }

      // categoria "Todos" (a busca só procura na categoria marcada)
      const todos = acharTexto(t, "Todos");
      if (todos) { await clicar(todos.cx, todos.cy); await pausa(400); }

      try {
        for (const p of passos) await lancarPasso(p, numero);
      } catch (e) {
        if (e instanceof ErroRobo) throw e;
        await falharAntesDeSalvar("Erro no robô: " + e.message + ".");
      }

      // salvar
      salvou = true;
      await teclas("ctrl+s");
      t = await esperarTela((x) => x.tela.tela === "lista", 8000);
      if (!t) throw new ErroRobo(`Apertei CTRL+S na comanda ${numero}, mas o PDV+ não voltou para a lista. Confira a comanda.`, { nadaLancado: false, pausar: true });
      registrar("robo-pdv", { comanda: numero, passos: passos.length });
    },
    parar() { aj.parar(); },
  };
}
