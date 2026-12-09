// Testes do Aliber Autopesagem (rodam no Linux, sem balança nem PDV+):  node testes/rodar.js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Balanca, parsearToledo } from "../core/balanca.js";
import { Prato } from "../core/prato.js";
import { Fluxo, classificar } from "../core/fluxo.js";
import { Fila } from "../core/fila.js";
import { Robo, ErroRobo, confere, esperado, conferenciaPdv } from "../core/robo.js";
import { MontadorTeclado, separarCodigos } from "../core/leitor.js";
import { lerCatalogo, itensDaComanda } from "../core/pdv.js";
import { executorTelaPdv, reconhecer, termoBusca, passosDoPedido } from "../core/telapdv.js";
import { PdvFalso } from "./pdvfalso.js";
import { gerarRelatorio } from "../core/relatorio.js";

let falhas = 0, ok = 0;
const testes = [];
const teste = (nome, fn) => testes.push([nome, fn]);

// relógio controlado: Date.now() só anda quando o teste manda
let agora = Date.parse("2026-12-08T12:00:00Z");
const DateNowReal = Date.now;
Date.now = () => agora;
const andar = (ms) => { agora += ms; };

const pasta = () => fs.mkdtempSync(path.join(os.tmpdir(), "autopesagem-teste-"));

/* Balança "de mentira": recebe leituras como a de verdade (usa a classe real, sem porta serial). */
function balancaFalsa() {
  const b = new Balanca();
  b.cfg = { origem: "teste", capacidadeKg: 15 };
  return b;
}
/** Manda leituras de `kg` a cada 300 ms por `ms`. kg null = balança vazia (quadro em branco). */
function pesar(b, fluxo, kg, ms) {
  for (let t = 0; t < ms; t += 300) {
    b.atualizar(kg == null ? { estado: "vazia", kg: null } : { estado: "ok", kg });
    fluxo.tick();
    andar(300);
  }
  b.atualizar(kg == null ? { estado: "vazia", kg: null } : { estado: "ok", kg });
  return fluxo.tick();
}

function montar(extra = {}) {
  const b = balancaFalsa();
  const prato = new Prato(b, { acomodacaoMs: 500, estabilidadeMs: 1500, minLeituras: 3 });
  const fila = [], pendentes = [];
  const cat = {
    produtos: new Map([["7894900011517", { codigo: "900", nome: "COCA-COLA LATA", preco: 6 }], ["7891991000833", { codigo: "901", nome: "GUARANA LATA", preco: 5.5 }]]),
    kg: { codigo: "500", nome: "SELF SERVICE KG", preco: 69.9 },
  };
  const fluxo = new Fluxo({
    prato, cfg: { inatividadeS: 20, ...extra },
    catalogo: { produto: (c) => cat.produtos.get(c) || null, comanda: (n) => n <= 100, produtoKg: () => cat.kg },
    enfileirar: (p) => { fila.push(p); return "F" + fila.length; },
    guardarPendente: (p) => { pendentes.push(p); return "P" + pendentes.length; },
  });
  return { b, prato, fluxo, fila, pendentes, cat };
}

/* ---------------- balança e leitor ---------------- */
teste("Toledo: ENQ e contínuo Prix 3", () => {
  const r = parsearToledo(Buffer.from("\x0200352\x03"), 3);
  assert.equal(r.leituras[0].kg, 0.352);
  const sw = String.fromCharCode(0x35) + String.fromCharCode(0x20) + String.fromCharCode(0x20);
  const r2 = parsearToledo(Buffer.from("\x02" + sw + "000512000000\r"), 3);
  assert.equal(r2.leituras[0].estado, "ok"); assert.equal(r2.leituras[0].kg, 0.512);
  assert.equal(parsearToledo(Buffer.from("\x02IIIII\x03"), 3).leituras[0].estado, "instavel");
});

teste("Leitor no modo teclado separa leitor de digitação humana", () => {
  const m = new MontadorTeclado();
  let t = 0, cod = null;
  for (const k of "7894900011517") cod = m.tecla(k, (t += 10)) || cod;
  assert.equal(m.tecla("Enter", t + 10), "7894900011517");
  m.tecla("1", 1000); m.tecla("2", 1500);            // alguém digitando devagar
  assert.equal(m.tecla("Enter", 1600), "2");          // sobra só a última tecla (a lenta foi descartada)
});

teste("Leitor serial: códigos terminados em CR/LF", () => {
  const r = separarCodigos("123\r\n7894900011517\r45");
  assert.deepEqual(r.codigos, ["123", "7894900011517"]); assert.equal(r.resto, "45");
});

teste("Classificar: número curto = comanda, EAN = produto", () => {
  assert.deepEqual(classificar("12"), { tipo: "comanda", numero: 12, texto: "12" });
  assert.equal(classificar("7894900011517").tipo, "produto");
  assert.equal(classificar("CMD0012", { comandaPrefixo: "CMD", comandaMaxDigitos: 4 }).numero, 12);
  assert.equal(classificar("0").tipo, "invalido");
});

/* ---------------- fluxo do quiosque ---------------- */
teste("Prato > comanda", () => {
  const { b, fluxo, fila } = montar();
  assert.equal(fluxo.tick().fase, "inicio");
  let e = pesar(b, fluxo, 0.512, 600);
  assert.equal(e.fase, "pesando");
  e = pesar(b, fluxo, 0.512, 2500);
  assert.equal(e.fase, "retire");
  assert.equal(e.prato.liquidoKg, 0.512); assert.equal(e.prato.valor, 35.79);
  e = pesar(b, fluxo, null, 300);
  assert.equal(e.fase, "comanda");
  e = fluxo.codigo("27");
  assert.equal(e.fase, "concluido"); assert.equal(e.comanda, 27);
  assert.equal(fila.length, 1); assert.equal(fila[0].comanda, 27); assert.equal(fila[0].prato.codigo, "500");
  andar(5000); assert.equal(fluxo.tick().fase, "inicio");
});

teste("Prato > bebidas > comanda (bebida repetida soma)", () => {
  const { b, fluxo, fila } = montar();
  pesar(b, fluxo, 0.4, 3500); pesar(b, fluxo, null, 300);
  fluxo.codigo("7894900011517"); fluxo.codigo("7894900011517"); fluxo.codigo("7891991000833");
  const e = fluxo.estado();
  assert.equal(e.bebidas.length, 2); assert.equal(e.bebidas[0].qtd, 2);
  assert.equal(e.total, Math.round((0.4 * 69.9 + 12 + 5.5) * 100) / 100);
  fluxo.codigo("5");
  assert.equal(fila[0].bebidas.length, 2); assert.equal(fila[0].comanda, 5);
});

teste("Bebida > comanda (começa pela tela inicial)", () => {
  const { fluxo, fila } = montar();
  let e = fluxo.codigo("7894900011517");
  assert.equal(e.fase, "comanda");
  e = fluxo.codigo("8");
  assert.equal(e.fase, "concluido"); assert.equal(fila[0].prato, null); assert.equal(fila[0].bebidas[0].codigo, "900");
});

teste("Comanda primeiro: não aceita", () => {
  const { fluxo, fila } = montar();
  const e = fluxo.codigo("10");
  assert.equal(e.fase, "inicio"); assert.match(e.frase, /Primeiro/); assert.equal(fila.length, 0);
});

teste("Comanda inexistente e produto desconhecido avisam e não perdem o pedido", () => {
  const { b, fluxo, fila } = montar();
  pesar(b, fluxo, 0.3, 3500); pesar(b, fluxo, null, 300);
  let e = fluxo.codigo("999");
  assert.match(e.frase, /não encontrada/); assert.equal(fila.length, 0); assert.ok(e.prato);
  e = fluxo.codigo("1234567890123");
  assert.match(e.frase, /Produto não encontrado/);
  e = fluxo.codigo("12"); assert.equal(fila.length, 1);
});

teste("Comanda bipada com o prato ainda na balança: registra quando retirar", () => {
  const { b, fluxo, fila } = montar();
  pesar(b, fluxo, 0.45, 3500);
  let e = fluxo.codigo("33");
  assert.equal(e.fase, "retire"); assert.match(e.detalhe, /comanda 33/); assert.equal(fila.length, 0);
  e = pesar(b, fluxo, null, 300);
  assert.equal(e.fase, "concluido"); assert.equal(fila[0].comanda, 33);
});

teste("Inatividade sem comanda: prato vira pendente, bebida solta é descartada", () => {
  const { b, fluxo, fila, pendentes } = montar({ inatividadeS: 10 });
  pesar(b, fluxo, 0.6, 3500); pesar(b, fluxo, null, 300);
  fluxo.codigo("7894900011517");
  andar(11000);
  let e = fluxo.tick();
  assert.equal(e.fase, "inicio"); assert.equal(pendentes.length, 1); assert.equal(pendentes[0].bebidas.length, 1); assert.equal(fila.length, 0);
  fluxo.codigo("7894900011517"); andar(11000); e = fluxo.tick();
  assert.equal(e.fase, "inicio"); assert.equal(pendentes.length, 1);
});

teste("Mesmo prato parado não é pesado duas vezes; dois pratos iguais = dois pedidos", () => {
  const { b, fluxo, fila } = montar();
  pesar(b, fluxo, 0.5, 3500); fluxo.codigo("1");          // comanda com prato ainda na balança
  pesar(b, fluxo, 0.5, 5000);                              // continua parado lá
  assert.equal(fila.length, 0);
  pesar(b, fluxo, null, 300); assert.equal(fila.length, 1);
  andar(5000); fluxo.tick();
  pesar(b, fluxo, 0.5, 3500); pesar(b, fluxo, null, 300); fluxo.codigo("2");
  assert.equal(fila.length, 2); assert.equal(fila[1].prato.liquidoKg, 0.5);
});

teste("Prato novo com o anterior esperando comanda: bloqueia até bipar", () => {
  const { b, fluxo, fila } = montar();
  pesar(b, fluxo, 0.5, 3500); pesar(b, fluxo, null, 300);
  let e = pesar(b, fluxo, 0.7, 3500);
  assert.equal(e.fase, "comanda"); assert.match(e.frase, /prato anterior/);
  e = fluxo.codigo("4");                                   // resolve o anterior
  assert.equal(fila[0].prato.liquidoKg, 0.5);
  andar(5000);
  e = pesar(b, fluxo, 0.7, 3500);
  assert.equal(e.fase, "retire"); assert.equal(e.prato.liquidoKg, 0.7);
});

teste("Tirou o prato antes de estabilizar: nada é registrado", () => {
  const { b, fluxo, fila } = montar();
  pesar(b, fluxo, 0.5, 600);
  const e = pesar(b, fluxo, null, 300);
  assert.equal(e.fase, "inicio"); assert.equal(fila.length, 0);
});

teste("Balança com problema ou sem produto do quilo: nunca registra", () => {
  const { b, fluxo, cat } = montar();
  b.atualizar({ estado: "sobrecarga", kg: null });
  let e = fluxo.tick();
  assert.equal(e.cor, "erro"); assert.equal(e.prato, null);
  cat.kg = null;
  e = pesar(b, fluxo, 0.5, 3500);
  assert.match(e.frase, /atendente/); assert.equal(e.prato, null);
});

/* ---------------- fila ---------------- */
teste("Fila: grava em disco, sobrevive a reinício e marca dúvida se caiu no meio", () => {
  const p = pasta();
  const f = new Fila(p);
  const id = f.adicionar({ comanda: 3, prato: null, bebidas: [{ codigo: "900", qtd: 1 }] });
  f.marcar(id, "lancando");
  const f2 = new Fila(p);
  assert.equal(f2.get(id).status, "duvida");
  f2.repetir(id); assert.equal(f2.proximo().id, id);
  const pid = f2.guardarPendente({ prato: { liquidoKg: 0.3 }, bebidas: [] });
  assert.throws(() => f2.resolverPendente(pid, "abc"));
  f2.resolverPendente(pid, "15");
  assert.equal(f2.get(pid).comanda, 15); assert.equal(f2.get(pid).status, "aguardando");
});

/* ---------------- robô ---------------- */
const pedidoTeste = { comanda: 7, prato: { codigo: "500", liquidoKg: 0.512 }, bebidas: [{ codigo: "900", qtd: 2 }] };

teste("Conferência: itens novos certos na comanda", () => {
  assert.deepEqual(esperado(pedidoTeste), [{ codigo: "500", qtd: 0.512 }, { codigo: "900", qtd: 2 }]);
  const antes = { itens: [{ id: "a", codigo: "900", qtd: 1 }] };
  const depois = { itens: [...antes.itens, { id: "b", codigo: "500", qtd: 0.512 }, { id: "c", codigo: "900", qtd: 1 }, { id: "d", codigo: "900", qtd: 1 }] };
  assert.equal(confere(antes, depois, pedidoTeste).ok, true);
  assert.equal(confere(antes, { itens: [...antes.itens, { id: "b", codigo: "500", qtd: 0.51 }] }, pedidoTeste).ok, false);
});

async function rodarRobo(executor, conferencia) {
  const f = new Fila(pasta());
  const id = f.adicionar({ ...pedidoTeste });
  const r = new Robo({ fila: f, executor, conferencia });
  await r.ciclo();
  return { f, id, r };
}

teste("Robô: lançou e o banco confirmou", async () => {
  const { f, id } = await rodarRobo({ async lancar() {} }, { async antes() { return { itens: [] }; }, async depois() { return { ok: true, faltam: [] }; } });
  assert.equal(f.get(id).status, "conferido");
});

teste("Robô: parou antes de lançar = erro seguro, tenta de novo sozinho", async () => {
  let n = 0;
  const { f, id, r } = await rodarRobo({ async lancar() { if (n++ === 0) throw new ErroRobo("Janela do PDV+ não encontrada", { nadaLancado: true }); } },
    { async antes() { return { itens: [] }; }, async depois() { return { ok: true, faltam: [] }; } });
  assert.equal(f.get(id).status, "erro");
  andar(31000); await r.ciclo();
  assert.equal(f.get(id).status, "conferido"); assert.equal(f.get(id).tentativas, 2);
});

teste("Robô: modo vidro liga só durante o lançamento na tela e desliga mesmo com erro", async () => {
  const f = new Fila(pasta()); f.adicionar({ ...pedidoTeste }); f.adicionar({ ...pedidoTeste });
  const log = [];
  const vidro = { ligar: () => log.push("ligou"), desligar: () => log.push("desligou") };
  let n = 0;
  const r = new Robo({ fila: f, vidro, executor: { usaTela: true, async lancar() { log.push("lancou"); if (n++ === 1) throw new ErroRobo("x", { nadaLancado: true }); } },
    conferencia: { async antes() { return { itens: [] }; }, async depois() { return { ok: true }; } } });
  await r.ciclo(); await r.ciclo();
  assert.deepEqual(log, ["ligou", "lancou", "desligou", "ligou", "lancou", "desligou"]);
});

teste("Robô: com o quiosque ocupado, o robô de tela espera", async () => {
  const f = new Fila(pasta()); const id = f.adicionar({ ...pedidoTeste });
  let livre = false, lancou = 0;
  const r = new Robo({ fila: f, podeUsarTela: () => livre, executor: { usaTela: true, async lancar() { lancou++; } },
    conferencia: { async antes() { return { itens: [] }; }, async depois() { return { ok: true }; } } });
  await r.ciclo(); assert.equal(lancou, 0); assert.equal(f.get(id).status, "aguardando");
  livre = true; await r.ciclo(); assert.equal(lancou, 1); assert.equal(f.get(id).status, "conferido");
});

teste("Robô: falhou no meio = dúvida e o robô pausa", async () => {
  const { f, id, r } = await rodarRobo({ async lancar() { throw new Error("tela inesperada"); } }, { async antes() { return { itens: [] }; }, async depois() { return { ok: true }; } });
  assert.equal(f.get(id).status, "duvida"); assert.ok(r.pausado);
  andar(60000); await r.ciclo();
  assert.equal(f.get(id).status, "duvida");               // nunca repete sozinho
});

teste("Robô: banco não confirmou = dúvida", async () => {
  const { f, id } = await rodarRobo({ async lancar() {} }, { async antes() { return { itens: [] }; }, async depois() { return { ok: false, faltam: [{ codigo: "500", qtd: 0.512 }] }; } });
  assert.equal(f.get(id).status, "duvida"); assert.match(f.get(id).erro, /500/);
});

teste("Robô: comanda em fechamento no caixa = espera (nada lançado)", async () => {
  let lancou = false;
  const conf = conferenciaPdv(() => "x", { ler: async () => ({ aberta: true, emFechamento: true, itens: [] }) });
  const { f, id } = await rodarRobo({ async lancar() { lancou = true; } }, conf);
  assert.equal(f.get(id).status, "erro"); assert.equal(lancou, false); assert.equal(f.get(id).nadaLancado, true);
});

/* ---------------- robô na tela do PDV+ (com o PDV+ de mentira) ---------------- */
const PRODUTOS = [
  { nome: "ALMOÇO", barras: "2000000000017", kg: true, categoria: "Geral" },
  { nome: "FANTA 2L - R$17", barras: "7894900031201", categoria: "Bebidas" },
  { nome: "COCA-COLA 1L - R$13", barras: "7894900011517", categoria: "Bebidas" },
];
const pedidoPdv = (extra = {}) => ({ comanda: 5, prato: { codigo: "2000000000017", nome: "ALMOÇO", liquidoKg: 0.452 }, bebidas: [{ codigo: "120", lido: "7894900031201", nome: "FANTA 2L - R$17", qtd: 2 }], ...extra });
async function comTempoReal(fn) { Date.now = DateNowReal; try { return await fn(); } finally { Date.now = () => agora; } }

teste("Tela PDV+: termo de busca (código de barras, etiqueta de balança vira nome)", () => {
  assert.equal(termoBusca("7894900031201", "FANTA"), "7894900031201");
  assert.equal(termoBusca("2000000000017", "ALMOÇO"), "ALMOÇO");
  assert.equal(termoBusca("37", "ALMOÇO"), "ALMOÇO");
  const ps = passosDoPedido(pedidoPdv());
  assert.equal(ps.length, 3); assert.equal(ps[0].gramas, "452"); assert.equal(ps[0].mostra, "0,452");
});

teste("Tela PDV+: reconhece lista, comanda, quantidade e avisos", () => {
  const pdv = new PdvFalso({ produtos: PRODUTOS });
  const t = () => reconhecer({ janela: { y: 41, escala: 1 }, linhas: pdv.ocr() });
  assert.equal(t().tela, "lista");
  pdv.tela = "comanda"; pdv.numero = 12; assert.deepEqual([t().tela, t().numero], ["comanda", 12]);
  pdv.tela = "quantidade"; assert.equal(t().tela, "quantidade");
  pdv.tela = "comanda"; pdv.aviso("Comanda não encontrada."); assert.equal(t().aviso, "comanda-nao-encontrada");
  pdv.tela = "inicio"; assert.equal(t().tela, "inicio");
  // OCR trocando dígito por letra
  const tit = (txt) => reconhecer({ janela: { y: 41, escala: 1 }, linhas: [{ t: txt, p: [{ t: txt.split(" ")[0], x: 90, y: 60, w: 70, h: 16 }] }] });
  assert.equal(tit("Comanda G").numero, 6); assert.equal(tit("Comanda 1O Aberta").numero, 10); assert.equal(tit("Comanda6").numero, 6);
  assert.notEqual(tit("Comandas").tela, "comanda");
});

teste("Robô PDV+: prato (kg) + 2 bebidas, começando na tela inicial, salva na comanda certa", async () => {
  const pdv = new PdvFalso({ produtos: PRODUTOS, tela: "inicio" });
  pdv.categoria = "Bebidas";   // categoria errada marcada: o robô tem que voltar para "Todos"
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  await comTempoReal(() => ex.lancar(pedidoPdv()));
  assert.deepEqual(pdv.salvos[5], [{ nome: "ALMOÇO", qtd: 0.452 }, { nome: "FANTA 2L - R$17", qtd: 1 }, { nome: "FANTA 2L - R$17", qtd: 1 }]);
  assert.equal(pdv.tela, "lista");
  assert.ok(pdv.log.includes("texto ALMOÇO"), "ALMOÇO tem código de etiqueta de balança: busca pelo nome");
});

teste("Robô PDV+: comanda que não existe no PDV+ = nada lançado, volta para a lista", async () => {
  const pdv = new PdvFalso({ produtos: PRODUTOS });
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  const e = await comTempoReal(() => ex.lancar(pedidoPdv({ comanda: 77 })).then(() => null, (x) => x));
  assert.ok(e instanceof ErroRobo); assert.equal(e.nadaLancado, true);
  assert.equal(pdv.tela, "lista"); assert.deepEqual(pdv.salvos, {});
});

teste("Robô PDV+: produto que o PDV+ não acha = descarta a comanda sem salvar", async () => {
  const pdv = new PdvFalso({ produtos: PRODUTOS });
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  const ped = pedidoPdv({ bebidas: [{ codigo: "9", lido: "7890000000000", nome: "SUCO", qtd: 1 }] });
  const e = await comTempoReal(() => ex.lancar(ped).then(() => null, (x) => x));
  assert.ok(e instanceof ErroRobo); assert.equal(e.nadaLancado, true); assert.match(e.message, /não encontrou/);
  assert.equal(pdv.tela, "lista"); assert.deepEqual(pdv.salvos, {});
});

teste("Robô PDV+: caso do relatório — bipada caiu no PDV+ (comanda 8 aberta, aviso '008') = limpa sem salvar e lança", async () => {
  const pdv = new PdvFalso({ produtos: PRODUTOS, comandas: [5, 8], tela: "comanda" });
  pdv.numero = 8; pdv.busca = { aberta: true, texto: "008" }; pdv.foco = "busca"; pdv.itens = [{ nome: "LIXO", qtd: 1 }];
  pdv.aviso("Nenhum produto encontrado com o código de barras: '008'");
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  await comTempoReal(() => ex.lancar(pedidoPdv()));
  assert.equal(pdv.salvos[8], undefined, "nada salvo na comanda 8");
  assert.equal(pdv.salvos[5].length, 3); assert.equal(pdv.tela, "lista");
});

teste("Robô PDV+: erro inesperado antes do CTRL+S = sai sem salvar e conta como nada lançado", async () => {
  const pdv = new PdvFalso({ produtos: PRODUTOS });
  const aj = pdv.ajudante();
  const cmd = aj.cmd;
  aj.cmd = async (c) => { if (c.cmd === "texto" && c.t === "ALMOÇO") throw new Error("ajudante caiu"); return cmd(c); };
  const ex = executorTelaPdv({ ajudante: aj, fator: 0.01 });
  const e = await comTempoReal(() => ex.lancar(pedidoPdv()).then(() => null, (x) => x));
  assert.ok(e instanceof ErroRobo); assert.equal(e.nadaLancado, true); assert.ok(e.trilha.length > 3);
  assert.equal(pdv.tela, "lista"); assert.deepEqual(pdv.salvos, {});
});

teste("Robô: \"Lançar agora\" passa na frente da espera pelo quiosque livre", async () => {
  const f = new Fila(pasta()); const a = f.adicionar({ ...pedidoTeste }); const b = f.adicionar({ ...pedidoTeste, comanda: 9 });
  let lancou = [];
  const r = new Robo({ fila: f, podeUsarTela: () => false, motivoOcupado: () => "balança não está vazia", executor: { usaTela: true, async lancar(i) { lancou.push(i.comanda); } },
    conferencia: { async antes() { return { itens: [] }; }, async depois() { return { ok: true }; } } });
  await r.ciclo(); assert.equal(r.estado().motivoEspera, "balança não está vazia"); assert.deepEqual(lancou, []);
  r.lancarAgora(b); await r.ciclo(); assert.deepEqual(lancou, [9]); assert.equal(f.get(a).status, "aguardando");
});

teste("Robô PDV+: PDV+ fechado = para e avisa", async () => {
  const pdv = new PdvFalso({ aberto: false });
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  const e = await comTempoReal(() => ex.lancar(pedidoPdv()).then(() => null, (x) => x));
  assert.ok(e instanceof ErroRobo); assert.match(e.message, /não está aberto/); assert.equal(e.pausar, true);
});

teste("Relatório para o suporte: resumo com erro, passo a passo e fotos", async () => {
  const p = pasta();
  const f = new Fila(p);
  const id = f.adicionar({ ...pedidoPdv() });
  f.marcar(id, "erro", { erro: "O PDV+ não encontrou o produto", tentativas: 2, diagnostico: { trilha: [{ em: "10:00:00.000", passo: "leu", tela: "comanda 5" }], foto: path.join(p, "diagnostico", "x.png") } });
  fs.mkdirSync(path.join(p, "diagnostico")); fs.writeFileSync(path.join(p, "diagnostico", "x.png"), "png");
  fs.writeFileSync(path.join(p, "registro-2026-12.log"), "{}\n");
  const cfg = { pastaPdv: "C:\\PDV+", produtoKg: "2000000000017", robo: { modo: "pdv" }, balanca: { origem: "serial", porta: "COM3", baud: 9600 }, leitor: { modo: "teclado" }, fluxo: { inatividadeS: 20, comandaMaxDigitos: 4 } };
  const painel = { quiosque: { frase: "x" }, balanca: { estado: "ok" }, robo: { ultimoErro: "e" }, catalogo: null, contagem: { erro: 1 }, produtoKg: null };
  const dir = gerarRelatorio({ pastaDados: p, destino: pasta(), versao: "0.2.3", cfg, painel, fila: f });
  const txt = fs.readFileSync(path.join(dir, "relatorio.txt"), "utf8");
  assert.match(txt, /não encontrou o produto/); assert.match(txt, /passo a passo/); assert.match(txt, /diagnostico\/x\.png/);
  assert.ok(fs.existsSync(path.join(dir, "diagnostico", "x.png"))); assert.ok(fs.existsSync(path.join(dir, "registro-2026-12.log")));
});

/* ---------------- banco real (só se o backup estiver na máquina) ---------------- */
const BANCO = process.env.BANCO_PDV || "/home/claude/galpao_zip/ext/backup_20261208_202554.db";
teste("PDV+: catálogo e comandas do backup do Galpão (somente leitura)", async () => {
  if (!fs.existsSync(BANCO)) return console.log("   (pulado: backup não está nesta máquina)");
  const antes = fs.statSync(BANCO).mtimeMs;
  Date.now = DateNowReal;
  try {
    const c = await lerCatalogo(BANCO);
    assert.ok(c.totalProdutos > 100); assert.ok(c.comandas.has(1));
    const r = await itensDaComanda(BANCO, 1);
    assert.equal(typeof r.aberta, "boolean");
  } finally { Date.now = () => agora; }
  assert.equal(fs.statSync(BANCO).mtimeMs, antes, "o banco original não pode ser alterado");
});

for (const [nome, fn] of testes) {
  try { await fn(); ok++; console.log("ok  ", nome); }
  catch (e) { falhas++; console.log("FALHOU", nome, "\n   ", e.message.replace(/\n/g, " ").slice(0, 300), (e.stack.split("\n").find((l) => l.includes("rodar.js")) || "").trim()); }
}
console.log(`\n${ok} ok, ${falhas} falha(s)`);
process.exit(falhas ? 1 : 0);
