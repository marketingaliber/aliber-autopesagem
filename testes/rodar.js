// Testes do Aliber Autopesagem (rodam no Linux, sem balança nem PDV+):  node testes/rodar.js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Balanca, parsearToledo } from "../core/balanca.js";
import { Prato } from "../core/prato.js";
import { Fluxo, classificar, PADRAO_FLUXO } from "../core/fluxo.js";
import { Fila } from "../core/fila.js";
import { Robo, ErroRobo, confere, esperado, conferenciaPdv, executorSimulado } from "../core/robo.js";
import { MontadorTeclado, separarCodigos } from "../core/leitor.js";
import { lerCatalogo, itensDaComanda, tipoImagem } from "../core/pdv.js";
import { executorTelaPdv, reconhecer, termoBusca, passosDoPedido, botoesQuantidade, normalizarOcr, numeroNoCampo, textoDoCampo, totalDaTela, termoInteiro, cartaoDoProduto, atendenteNoDialogo, AjudanteTela } from "../core/telapdv.js";
import { PdvFalso } from "./pdvfalso.js";
import { gerarRelatorio } from "../core/relatorio.js";
import { Servico, ganchoDeveLigar } from "../core/servico.js";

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

function montar(extra = {}, { pedidoDaComanda } = {}) {
  const b = balancaFalsa();
  const prato = new Prato(b, { acomodacaoMs: 500, estabilidadeMs: 1500, minLeituras: 3 });
  const fila = [], pendentes = [], registro = [];
  const cat = {
    produtos: new Map([["7894900011517", { codigo: "900", nome: "COCA-COLA LATA", preco: 6 }], ["7891991000833", { codigo: "901", nome: "GUARANA LATA", preco: 5.5 }]]),
    kg: { codigo: "500", nome: "SELF SERVICE KG", preco: 69.9 },
  };
  const fluxo = new Fluxo({
    prato, cfg: { inatividadeS: 20, ...extra },
    catalogo: { produto: (c) => cat.produtos.get(c) || null, comanda: (n) => n <= 100, produtoKg: () => cat.kg },
    enfileirar: (p) => { fila.push(p); return "F" + fila.length; },
    guardarPendente: (p) => { pendentes.push(p); return "P" + pendentes.length; },
    pedidoDaComanda: pedidoDaComanda || (() => null),
    registrar: (ev, d) => registro.push([ev, d]),
  });
  return { b, prato, fluxo, fila, pendentes, cat, registro };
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
  fluxo.codigo("7894900011517"); andar(1300); fluxo.codigo("7894900011517"); andar(1300); fluxo.codigo("7891991000833");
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

teste("Bebida bipada: foto grande 'Adicionado!' por 3 s; aviso, peso e 'Registrado!' têm prioridade", () => {
  const { b, fluxo } = montar();
  let e = fluxo.codigo("7894900011517");
  assert.equal(e.fase, "comanda");
  assert.deepEqual(e.adicionado, { seq: e.adicionado.seq, codigo: "900", nome: "COCA-COLA LATA", qtd: 1 });
  const s1 = e.adicionado.seq;
  andar(2000); assert.ok(fluxo.estado().adicionado);
  andar(1100); assert.equal(fluxo.estado().adicionado, null, "passou de 3 s: some");
  e = fluxo.codigo("7894900011517");                                   // a mesma de novo: 2x e bipada nova
  assert.equal(e.adicionado.qtd, 2); assert.ok(e.adicionado.seq > s1);
  e = fluxo.codigo("7891000100103");                                   // produto desconhecido: aviso no lugar da foto
  assert.equal(e.frase, "Produto não encontrado"); assert.equal(e.adicionado, null);
  e = fluxo.codigo("7891991000833");                                   // bebida certa depois do aviso: foto volta
  assert.equal(e.adicionado.codigo, "901"); assert.notEqual(e.frase, "Produto não encontrado");
  e = pesar(b, fluxo, 0.5, 600);                                       // prato na balança: barra do peso, sem foto
  assert.equal(e.fase, "pesando"); assert.equal(e.adicionado, null);
  e = pesar(b, fluxo, 0.5, 2400);                                      // estabilizou ("Retire o prato"): não volta
  assert.equal(e.fase, "retire"); assert.equal(e.adicionado, null);
  pesar(b, fluxo, null, 900);
  e = fluxo.codigo("12");                                              // comanda: "Registrado!" sem foto
  assert.equal(e.fase, "concluido"); assert.equal(e.adicionado, null);
});

teste("Gancho de teclado (Galpão 10/12): bipada segurada fora do quiosque entra no pedido e fica no registro", async () => {
  // regra de ligar
  assert.equal(ganchoDeveLigar({ leitor: { modo: "teclado" } }, true), true);
  assert.equal(ganchoDeveLigar({ leitor: {} }, true), true, "padrão: modo teclado e segurar ligado");
  assert.equal(ganchoDeveLigar({ leitor: { modo: "serial" } }, true), false, "leitor serial não digita: sem gancho");
  assert.equal(ganchoDeveLigar({ leitor: { modo: "teclado", segurarBipadas: false } }, true), false, "desmarcado no Técnico");
  assert.equal(ganchoDeveLigar({ leitor: { modo: "teclado" } }, false), false, "modo técnico / quiosque fechado");
  // ajudante: linha de evento vai para aoEvento, "pronto" para aoPronto, resposta para quem pediu
  const aj = new AjudanteTela(); const eventos = []; let prontos = 0;
  aj.aoEvento = (j) => eventos.push(j); aj.aoPronto = () => prontos++;
  aj.receber('{"pronto":true,"ocr":true}'); aj.receber('{"evento":"codigo","texto":"78908901"}'); aj.receber("lixo"); aj.receber("");
  let resposta = null; aj.fila.set(7, { ok: (j) => (resposta = j), falha: () => {}, t: null });
  aj.receber('{"id":7,"ok":true,"gancho":"ok"}');
  assert.equal(prontos, 1); assert.deepEqual(eventos, [{ evento: "codigo", texto: "78908901" }]); assert.equal(resposta.gancho, "ok");
  // serviço com o robô do PDV+: o evento do ajudante vira bebida no quiosque
  const dir = pasta();
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ robo: { modo: "pdv" }, produtoKg: "1" }));
  Date.now = DateNowReal;
  const srv = new Servico({ pasta: dir, lerCat: async () => null });
  try {
    srv.cat = { produtos: new Map([["7894900530001", { codigo: "129", nome: "Coca-Cola 1,5L", preco: 12 }]]), comandas: new Set([2]), lidoEm: Date.now() };
    srv.ajudante.receber('{"evento":"codigo","texto":"7894900530001"}');
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(srv.fluxo.estado().bebidas.map((b) => [b.codigo, b.qtd]), [["129", 1]]);
    const reg = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((f) => f.startsWith("registro-"))), "utf8");
    assert.match(reg, /"evento":"bipada-segurada","dados":\{"texto":"7894900530001"\}/);
    assert.equal(await srv.gancho({ hwnd: "123", ligado: true }), false, "fora do Windows não chama o ajudante");
  } finally { srv.robo.parar?.(); srv.ajudante?.parar(); Date.now = () => agora; }
});

teste("Quiosque recebe o endereço da foto do PDV+ (o pedido da fila não leva foto)", () => {
  const dir = pasta(), arq = path.join(dir, "fotos", "abc-0123456789.png");
  const ctx = { cat: { produtos: new Map([["7894900011517", { codigo: "900", foto: arq }], ["900", { codigo: "900", foto: arq }], ["901", { codigo: "901" }]]) } };
  const bebidas = [{ codigo: "900", nome: "COCA", qtd: 1 }, { codigo: "901", nome: "GUARANA", qtd: 1 }];
  const e = Servico.prototype.comFotos.call(ctx, { bebidas, adicionado: { seq: 1, codigo: "900", nome: "COCA", qtd: 1 } });
  assert.match(e.bebidas[0].foto, /^file:\/\/.*\/fotos\/abc-0123456789\.png$/);
  assert.equal(e.bebidas[1].foto, null);
  assert.equal(e.adicionado.foto, e.bebidas[0].foto);
  assert.equal(bebidas[0].foto, undefined, "não mexe no pedido original");
  assert.deepEqual(Servico.prototype.comFotos.call({ cat: null }, { bebidas: [], adicionado: null }), { bebidas: [], adicionado: null });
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
  e = fluxo.codigo("7891000100103");                   // EAN-13 válido que não está no PDV+
  assert.match(e.frase, /Produto não encontrado/);
  e = fluxo.codigo("1234567890123");                   // 13 números com o dígito verificador errado (digitado)
  assert.match(e.frase, /Código não aceito/);
  e = fluxo.codigo("12"); assert.equal(fila.length, 1);
});

teste("Bebida só entra por EAN-13 (pedido do dono, 10/12); EAN-8 só com a opção; produto de quilo é recusado", () => {
  assert.equal(classificar("7894900011517").tipo, "produto");
  assert.equal(classificar("78908901").tipo, "naoEan", "EAN-8 (Coca mini) recusado por padrão");
  assert.equal(classificar("78908901", { ...PADRAO_FLUXO, aceitarEan8: true }).tipo, "produto", "com a opção, EAN-8 entra");
  for (const c of ["20000000000017", "2000000000017", "1234567890123", "12345", "ABC123", "789490001151"]) assert.equal(classificar(c).tipo, "naoEan", c);
  assert.equal(classificar("008").tipo, "comanda"); assert.equal(classificar("11").tipo, "comanda");
  const { fluxo } = montar();
  let e = fluxo.codigo("78908901");
  assert.equal(e.frase, "Código não aceito"); assert.match(e.detalhe, /13 números/); assert.equal(e.bebidas.length, 0);
  e = fluxo.codigo("20000000000017");                  // etiqueta do ALMOÇO (14 dígitos)
  assert.equal(e.frase, "Código não aceito"); assert.equal(e.bebidas.length, 0);
  // produto de quilo com EAN-13 válido também não entra como unidade
  const m = montar(); m.cat.produtos.set("7891000100103", { codigo: "500", nome: "SELF SERVICE KG", preco: 69.9, unidade: "KG" });
  e = m.fluxo.codigo("7891000100103");
  assert.equal(e.frase, "Esse produto é vendido por quilo"); assert.equal(e.bebidas.length, 0);
  e = fluxo.codigo("7894900011517"); assert.equal(e.bebidas.length, 1, "EAN-13 do cadastro entra normal");
});

teste("Cliente fazendo errado (10/12): leitura dupla do leitor conta 1 vez; bipar de novo de verdade conta 2", () => {
  const { fluxo, registro } = montar();
  fluxo.codigo("7894900011517"); andar(150); fluxo.codigo("7894900011517");        // leitor leu 2 vezes
  assert.equal(fluxo.estado().bebidas[0].qtd, 1);
  assert.ok(registro.some(([ev]) => ev === "bipada-repetida"));
  andar(1300); fluxo.codigo("7894900011517");                                        // 2ª lata de verdade
  assert.equal(fluxo.estado().bebidas[0].qtd, 2);
  fluxo.codigo("12"); andar(100); const e = fluxo.codigo("12");                     // comanda bipada 2 vezes seguidas
  assert.equal(e.fase, "concluido"); assert.equal(e.comanda, 12);
});

teste("Cliente fazendo errado (10/12): bipa a comanda de novo depois de registrar = mostra como está o pedido dela", () => {
  let situacao = "aguardando";
  const { b, fluxo, fila } = montar({}, { pedidoDaComanda: (n) => (n === 1 && fila.length ? { status: situacao } : null) });
  pesar(b, fluxo, 0.3, 3500); pesar(b, fluxo, null, 300);
  let e = fluxo.codigo("001");
  assert.equal(e.fase, "concluido"); assert.equal(fila.length, 1);
  andar(1500); e = fluxo.codigo("001");                        // ainda no "Registrado!"
  assert.equal(e.cor, "ok"); assert.match(e.frase, /Comanda 1 já registrada/); assert.match(e.detalhe, /sendo lançado/);
  assert.equal(fila.length, 1, "não cria pedido novo");
  situacao = "erro"; andar(5000); e = fluxo.codigo("001");
  assert.equal(e.cor, "aviso"); assert.match(e.frase, /pedido recebido/); assert.match(e.detalhe, /atendente/);
  situacao = "conferido"; andar(5000); e = fluxo.codigo("001");
  assert.match(e.frase, /já registrada/); assert.match(e.detalhe, /ANTES da comanda/);
  andar(5000); e = fluxo.codigo("7");                           // outra comanda sem pedido recente: regra de sempre
  assert.equal(e.frase, "Primeiro pese o prato");
});

teste("Cliente fazendo errado (10/12): comanda bipada com o peso estabilizando = guarda e fecha quando o peso registra", () => {
  const { b, fluxo, fila } = montar();
  let e = pesar(b, fluxo, 0.45, 600);
  assert.equal(e.fase, "pesando");
  e = fluxo.codigo("9");
  // 0.3.8: a mensagem da pesagem não muda (nada de comanda misturado nela); a comanda fica no quadro do pedido
  assert.equal(e.frase, "Aguarde o sinal"); assert.equal(e.comandaGuardada, 9); assert.equal(e.pesagem.estado, "pesando"); assert.equal(fila.length, 0);
  assert.equal(e.som.tipo, "bip");
  e = pesar(b, fluxo, 0.45, 2500);
  assert.equal(e.fase, "concluido"); assert.equal(fila.length, 1); assert.equal(fila[0].comanda, 9); assert.equal(fila[0].prato.liquidoKg, 0.45);
  andar(5000); e = pesar(b, fluxo, 0.45, 300);
  assert.equal(e.frase, "Retire o prato da balança", "prato registrado continua travado até sair");
  e = pesar(b, fluxo, null, 300); assert.equal(e.fase, "inicio"); assert.equal(fila.length, 1);
  // tirou o prato antes do peso: a comanda guardada não vale (nada é lançado)
  andar(5000); fluxo.tick();
  const m = montar();
  pesar(m.b, m.fluxo, 0.5, 600); m.fluxo.codigo("9");
  e = pesar(m.b, m.fluxo, null, 300);
  assert.equal(e.fase, "inicio"); assert.equal(m.fila.length, 0); assert.match(e.frase, /saiu antes de pesar/);
  m.fluxo.codigo("7894900011517"); andar(1000); e = m.fluxo.codigo("10");          // depois: bebida + comanda normal
  assert.equal(e.fase, "concluido"); assert.equal(m.fila[0].comanda, 10); assert.equal(m.fila[0].prato, null);
});

teste("Cliente fazendo errado (10/12): bipou a comanda e não tirou o prato = vai para a comanda (não vira pendente)", () => {
  const { b, fluxo, fila, pendentes } = montar();
  pesar(b, fluxo, 0.6, 3500);
  let e = fluxo.codigo("15");
  assert.equal(e.fase, "concluido");
  e = pesar(b, fluxo, 0.6, 21000);                              // 21 s parado com o prato em cima
  assert.equal(pendentes.length, 0); assert.equal(fila.length, 1); assert.equal(fila[0].comanda, 15);
  andar(5000); e = pesar(b, fluxo, 0.6, 600);
  assert.equal(e.frase, "Retire o prato da balança", "o mesmo prato não é pesado de novo");
  assert.equal(fila.length, 1);
});

teste("Comanda bipada com o prato ainda na balança: fecha na hora; bebida do próximo da fila não entra nela", () => {
  // backtest de 10/12 (semente 186): o pedido só fechava quando o prato saía e a bebida bipada pelo próximo
  // cliente nesse meio tempo ia para a comanda de quem já tinha bipado
  const { b, fluxo, fila } = montar();
  pesar(b, fluxo, 0.45, 3500);
  let e = fluxo.codigo("33");
  assert.equal(e.fase, "concluido"); assert.equal(fila.length, 1); assert.equal(fila[0].comanda, 33);
  andar(500); e = fluxo.codigo("7894900011517");            // próximo cliente bipa uma bebida (prato ainda em cima)
  assert.equal(fila[0].bebidas.length, 0, "a bebida NÃO entra na comanda 33");
  e = pesar(b, fluxo, null, 300); andar(1000); e = fluxo.codigo("40");
  assert.equal(fila.length, 2); assert.equal(fila[1].comanda, 40); assert.equal(fila[1].bebidas[0].codigo, "900");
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
  pesar(b, fluxo, 0.5, 3500); fluxo.codigo("1");          // comanda com prato ainda na balança: fecha na hora
  pesar(b, fluxo, 0.5, 5000);                              // continua parado lá: não pesa de novo
  assert.equal(fila.length, 1);
  pesar(b, fluxo, null, 300); assert.equal(fila.length, 1);
  andar(5000); fluxo.tick();
  pesar(b, fluxo, 0.5, 3500); pesar(b, fluxo, null, 300); fluxo.codigo("2");
  assert.equal(fila.length, 2); assert.equal(fila[1].prato.liquidoKg, 0.5);
});

teste("Prato novo com o anterior esperando comanda: bloqueia até bipar", () => {
  const { b, fluxo, fila } = montar();
  pesar(b, fluxo, 0.5, 3500); pesar(b, fluxo, null, 300);
  let e = pesar(b, fluxo, 0.7, 3500);
  assert.equal(e.fase, "comanda"); assert.match(e.frase, /prato anterior/i); assert.match(e.detalhe, /0,500 kg é seu\?/);
  e = fluxo.codigo("4");                                   // resolve o anterior
  assert.equal(fila[0].prato.liquidoKg, 0.5);
  andar(5000);
  e = pesar(b, fluxo, 0.7, 3500);
  assert.equal(e.fase, "retire"); assert.equal(e.prato.liquidoKg, 0.7);
});

teste("Cliente fazendo errado (10/12): saiu sem bipar e o próximo pôs o prato = em 8 s o anterior vai para o atendente", () => {
  // antes: o próximo da fila via "Bipe a comanda do prato anterior", bipava a DELE e pagava o prato do outro
  const { b, fluxo, fila, pendentes } = montar();
  pesar(b, fluxo, 0.5, 3500); pesar(b, fluxo, null, 300);  // cliente A pesou, tirou e foi embora sem bipar
  let e = pesar(b, fluxo, 0.8, 5000);                       // cliente B põe o prato
  assert.equal(e.fase, "comanda"); assert.match(e.detalhe, /Não é\? Aguarde/); assert.ok(e.restanteS <= 8);
  e = pesar(b, fluxo, 0.8, 4000);                           // passou dos 8 s
  assert.equal(pendentes.length, 1); assert.equal(pendentes[0].prato.liquidoKg, 0.5);
  e = pesar(b, fluxo, 0.8, 3500);
  assert.equal(e.fase, "retire"); assert.equal(e.prato.liquidoKg, 0.8);
  pesar(b, fluxo, null, 300); e = fluxo.codigo("22");
  assert.equal(fila.length, 1); assert.equal(fila[0].comanda, 22); assert.equal(fila[0].prato.liquidoKg, 0.8, "B paga só o prato dele");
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


/* ---------- Prix 3 do Galpão (balanca.log de 09/12/2026) ----------
   Manda o peso ~10x por segundo enquanto ele está PARADO; fica MUDA quando o prato sai (não manda zero) e também
   por alguns segundos quando o peso treme (0,456 ↔ 0,458). */
function silencio(fluxo, ms) { let e; for (let t = 0; t < ms; t += 250) { andar(250); e = fluxo.tick(); } return e; }
/** Quadros a cada 100 ms, como a Prix 3 do Galpão. */
function transmitir(b, fluxo, kg, ms) { let e; for (let t = 0; t < ms; t += 100) { b.atualizar({ estado: "ok", kg }); e = fluxo.tick(); andar(100); } return e; }

teste("Prix 3 do Galpão: tirou o prato (balança muda, sem zero) = o peso sai da tela e a trava solta", () => {
  const { b, prato, fluxo } = montar();
  b.cfg.origem = "serial";
  let e = transmitir(b, fluxo, 0.458, 3500);
  assert.equal(e.fase, "retire"); assert.equal(prato.travada, true);
  e = silencio(fluxo, 3000);                                     // tirou: não chega mais nada
  assert.equal(b.status().semLeitura, true); assert.notEqual(b.status().estado, "sem-resposta");
  assert.equal(e.pesoKg, null, "o peso some da tela");
  assert.equal(prato.travada, false); assert.notEqual(e.cor, "erro");
  e = silencio(fluxo, 60000);
  assert.notEqual(e.cor, "erro", "nunca 'desligada ou cabo solto'"); assert.equal(b.mandaVazio, false);
});

teste("Prix 3 do Galpão: tirou e recolocou o MESMO prato (mesmo peso) = pesa de novo (sem trava escondida)", () => {
  const { b, prato, fluxo, pendentes } = montar();
  b.cfg.origem = "serial";
  transmitir(b, fluxo, 0.458, 3500);
  silencio(fluxo, 25000);                                         // tirou; o primeiro vira pendente
  assert.equal(pendentes.length, 1); assert.equal(prato.travada, false);
  transmitir(b, fluxo, 0.458, 1500); silencio(fluxo, 3000);       // recolocou rápido e tirou de novo antes de estabilizar
  const e = transmitir(b, fluxo, 0.458, 3500);                   // recolocou: registra (dois pratos iguais = dois pratos)
  assert.equal(e.fase, "retire"); assert.equal(e.prato.liquidoKg, 0.458);
});

teste("Prix 3 do Galpão: prato novo com o mesmo peso depois de 15 s de balança vazia = outro prato", () => {
  const { b, fluxo, pendentes } = montar();
  b.cfg.origem = "serial";
  transmitir(b, fluxo, 0.458, 3500);
  silencio(fluxo, 25000);                                         // tirou e ficou vazia; o primeiro vira pendente
  assert.equal(pendentes.length, 1);
  const e = transmitir(b, fluxo, 0.458, 3500);
  assert.equal(e.fase, "retire"); assert.equal(e.prato.liquidoKg, 0.458);
});

teste("Programa reaberto com o prato na balança: até 10 min trava e pede para retirar; depois disso pesa normal", () => {
  const { b, prato, fluxo } = montar();
  b.cfg.origem = "serial";
  prato.restaurarTrava(Date.now() - 3 * 60000, 0.458);
  let e = transmitir(b, fluxo, 0.458, 5000);
  assert.equal(prato.travada, true); assert.equal(e.fase, "inicio");
  assert.equal(e.frase, "Retire o prato da balança", "não pode dizer 'Coloque seu prato' com o prato em cima");
  silencio(fluxo, 3000);
  assert.equal(prato.travada, false);
  e = fluxo.tick(); assert.equal(e.frase, "Coloque seu prato na balança e aguarde o sinal");
  const outro = montar(); outro.b.cfg.origem = "serial";
  outro.prato.restaurarTrava(Date.now() - 40 * 60000, 0.458);
  e = transmitir(outro.b, outro.fluxo, 0.458, 3500);              // mais de 10 min: mesmo peso registra
  assert.equal(e.fase, "retire");
});

teste("Programa abre com a balança vazia (muda): fica 'vazia', não 'desconectada' nem 'Chame um atendente'", () => {
  const { b, fluxo } = montar();
  b.cfg.origem = "serial";
  b.proc = {};                                                    // porta aberta pelo script
  b.linhaScript("OPEN");
  let e = fluxo.tick();
  silencio(fluxo, 3000);
  e = fluxo.tick();
  assert.equal(b.status().estado, "vazia"); assert.equal(b.status().semLeitura, true);
  assert.notEqual(e.cor, "erro"); assert.equal(e.frase, "Coloque seu prato na balança e aguarde o sinal");
  b.atualizar({ estado: "erro", kg: null }); b.diag.aberta = false; // a leitura caiu e reabriu, balança ainda vazia
  e = fluxo.tick(); assert.equal(e.cor, "erro");                  // enquanto a porta está fechada: problema
  b.linhaScript("OPEN"); silencio(fluxo, 3000); e = fluxo.tick();
  assert.notEqual(e.cor, "erro"); assert.equal(b.status().estado, "vazia");
});

teste("Balança que transmite sem parar com o prato vazio: silêncio = cabo solto; voltou igual = desaprende", () => {
  const { b, fluxo } = montar();
  b.cfg.origem = "serial";
  pesar(b, fluxo, 0, 3000);
  assert.equal(b.mandaVazio, false, "3 s de zeros ainda não provam nada");
  pesar(b, fluxo, 0, 9000);
  assert.equal(b.mandaVazio, true);
  const e = silencio(fluxo, 10000);
  assert.equal(b.status().estado, "sem-resposta"); assert.equal(e.cor, "erro");
  pesar(b, fluxo, 0, 600);                                        // voltou com a mesma leitura: só estava quieta
  assert.equal(b.mandaVazio, false);
});

teste("Prix 3 do PC do dono (15/12): resto de 0,002 kg mandado sem parar NÃO ensina 'transmite vazia'", () => {
  // aprendia com 0,002; quando a balança zerou e calou (normal na Prix 3), virava "cabo solto" e reabria a porta
  // a cada 10 s com o quiosque pedindo atendente
  const { b, fluxo } = montar();
  b.cfg.origem = "serial";
  pesar(b, fluxo, 0.002, 15000);
  assert.equal(b.mandaVazio, false);
  const e = silencio(fluxo, 12000);
  assert.notEqual(e.cor, "erro"); assert.notEqual(b.status().estado, "sem-resposta");
});

teste("Detectar velocidade: porta que o programa já lê com sucesso = responde na hora; senão libera a porta, testa e reabre", async () => {
  const chamadas = [];
  const b = { proc: {}, diag: { reconhecidas: 12 }, ultima: { estado: "ok", kg: 0.458 },
    pausarParaDetectar() { chamadas.push("pausar"); }, iniciar() { chamadas.push("iniciar"); } };
  const ctx = { cfg: { balanca: { ativa: true, origem: "serial", porta: "COM3", baud: 9600 }, leitor: { modo: "teclado", porta: "COM3" } }, balanca: b };
  const det = Servico.prototype.detectarBalanca;
  const ja = await comTempoReal(() => det.call(ctx, "com3", async () => { chamadas.push("detectar"); return { ok: false }; }));
  assert.equal(ja.ok, true); assert.equal(ja.jaLendo, true); assert.equal(ja.baud, 9600); assert.deepEqual(chamadas, []);
  b.diag.reconhecidas = 0;                                        // porta aberta mas nada reconhecido (velocidade errada?)
  const r = await comTempoReal(() => det.call(ctx, "COM3", async () => { chamadas.push("detectar"); return { ok: true, baud: 4800 }; }));
  assert.equal(r.baud, 4800); assert.deepEqual(chamadas, ["pausar", "detectar", "iniciar"]);
  ctx.cfg.leitor = { modo: "serial", porta: "COM3" };
  const l = await comTempoReal(() => det.call(ctx, "COM3", async () => ({ ok: true })));
  assert.equal(l.ok, false); assert.match(l.motivo, /LEITOR/);
});

/* ---------------- fila ---------------- */
teste("Fila: descartar todas as pendências (ou todos os erros/conferir) de uma vez, nunca o que está aguardando/lançando", () => {
  const f = new Fila(pasta());
  const p1 = f.guardarPendente({ prato: { liquidoKg: 0.4 }, bebidas: [] });
  f.guardarPendente({ prato: { liquidoKg: 0.5 }, bebidas: [] });
  const a = f.adicionar({ comanda: 3, prato: { liquidoKg: 0.3 }, bebidas: [] });
  const e = f.adicionar({ comanda: 4, prato: { liquidoKg: 0.6 }, bebidas: [] }); f.marcar(e, "erro", { erro: "x" });
  const l = f.adicionar({ comanda: 5, prato: { liquidoKg: 0.7 }, bebidas: [] }); f.marcar(l, "lancando");
  assert.equal(f.descartarTodos(["pendente"], "teste"), 2);
  assert.equal(f.get(p1).status, "descartado"); assert.equal(f.get(a).status, "aguardando"); assert.equal(f.get(e).status, "erro");
  assert.equal(f.descartarTodos(["erro", "duvida", "aguardando", "lancando"], "teste"), 1);   // só o erro
  assert.equal(f.get(e).status, "descartado"); assert.equal(f.get(a).status, "aguardando"); assert.equal(f.get(l).status, "lancando");
  const f2 = new Fila(f.arquivo.replace(/fila\.json$/, ""));                                    // gravou em disco
  assert.equal(f2.get(p1).status, "descartado");
});

teste("Robô espera no modo técnico e com o atendente mexendo no painel", () => {
  const ctx = { fluxo: { fase: "inicio", sit: { estado: "vazia" }, ultimaAtividade: Date.now() - 10000 }, balanca: { status: () => ({}) }, modoDurante: () => "aguarde" };
  const motivo = () => Servico.prototype.motivoOcupado.call(ctx);
  assert.equal(motivo(), null);
  ctx.modoTecnico = { ligado: true }; assert.match(motivo(), /modo técnico/);
  ctx.modoTecnico = null; ctx.painelEmUso = () => true; assert.match(motivo(), /painel/);
  ctx.painelEmUso = () => false; assert.equal(motivo(), null);
});

teste("0.3.2: robô lança EM SEGUNDO PLANO (sem tela Aguarde) só com a bipada protegida; senão volta para o Aguarde", async () => {
  const cfg = (leitor, durante = "fundo") => ({ leitor: { modo: leitor, segurarBipadas: true }, robo: { modo: "pdv", quiosqueDurante: durante } });
  const ctx = (c, extra = {}) => ({ cfg: c, ganchoQuer: true, ganchoAtivo: false, robo: { forcarAguarde: false, executor: { cliqueReal: false } }, ...extra });
  const modo = (x) => Servico.prototype.modoDurante.call(x);
  assert.equal(modo(ctx(cfg("serial"))), "fundo", "leitor serial: bipada nem passa pelo teclado");
  assert.equal(modo(ctx(cfg("teclado"))), "aguarde", "gancho não confirmado");
  assert.equal(modo(ctx(cfg("teclado"), { ganchoAtivo: true })), "fundo", "gancho confirmado");
  assert.equal(modo(ctx({ ...cfg("teclado"), leitor: { modo: "teclado", segurarBipadas: false } }, { ganchoAtivo: true })), "aguarde", "opção de segurar bipadas desmarcada");
  assert.equal(modo(ctx(cfg("serial", "aguarde"))), "aguarde"); assert.equal(modo(ctx(cfg("serial", "esconder"))), "esconder");
  assert.equal(modo(ctx(cfg("serial"), { robo: { forcarAguarde: true, executor: {} } })), "aguarde", "fundo falhou: próxima no Aguarde");
  assert.equal(modo(ctx(cfg("serial"), { robo: { forcarAguarde: false, executor: { cliqueReal: true } } })), "aguarde", "clique de mouse de verdade");
  // em segundo plano o robô não espera o cliente terminar
  const ocupado = { ...ctx(cfg("serial")), fluxo: { fase: "pesando", sit: { estado: "estabilizando" }, ultimaAtividade: Date.now() }, balanca: { status: () => ({}) }, modoDurante: () => "fundo" };
  assert.equal(Servico.prototype.motivoOcupado.call(ocupado), null);
  ocupado.modoDurante = () => "aguarde"; assert.match(Servico.prototype.motivoOcupado.call(ocupado), /cliente usando/);
  ocupado.modoTecnico = { ligado: true }; ocupado.modoDurante = () => "fundo"; assert.match(Servico.prototype.motivoOcupado.call(ocupado), /modo técnico/);
  // robô: avisa o vidro do modo; falhou sem lançar em fundo = próxima tentativa no Aguarde; deu certo no Aguarde = volta
  const f = new Fila(pasta());
  f.adicionar({ comanda: 3, prato: null, bebidas: [{ codigo: "1", qtd: 1 }] });
  const vidros = []; let falhar = true;
  const robo = new Robo({ fila: f, conferencia: conferenciaSimuladaTeste(), vidro: { ligar: (m) => vidros.push("ligar " + m), desligar: (m) => vidros.push("desligar " + m) },
    executor: { usaTela: true, async lancar() { if (falhar) throw new ErroRobo("Digitei a comanda 3, mas...", { nadaLancado: true }); } } });
  robo.modoTela = () => (robo.forcarAguarde ? "aguarde" : "fundo");
  await robo.ciclo();
  assert.deepEqual(vidros, ["ligar fundo", "desligar fundo"]); assert.equal(robo.forcarAguarde, true);
  andar(31000); falhar = false; await robo.ciclo();
  assert.deepEqual(vidros.slice(2), ["ligar aguarde", "desligar aguarde"]); assert.equal(robo.forcarAguarde, false);
  // config antiga "vidro" vira "fundo"
  const d = pasta();
  fs.writeFileSync(path.join(d, "config.json"), JSON.stringify({ robo: { modo: "pdv", quiosqueDurante: "vidro" } }));
  const dadosMod = await import("../core/dados.js");
  dadosMod.iniciar(d);
  assert.equal(dadosMod.config().robo.quiosqueDurante, "fundo");
  assert.equal(dadosMod.config().robo.modo, "pdv", "leu mesmo o arquivo");
});

teste("Comanda 16 do teste do dono (15/12): tirou e PÔS DE VOLTA o mesmo prato antes da comanda = cobra 1 vez", () => {
  const { b, fluxo, fila, pendentes, registro } = montar();
  pesar(b, fluxo, 0.434, 3500); fluxo.codigo("7894900011517");     // prato + bebida
  pesar(b, fluxo, null, 300);                                       // tirou...
  let e = pesar(b, fluxo, 0.434, 3500);                             // ...e pôs de volta (mesmo peso)
  assert.equal(e.frase, "Este prato já foi pesado"); assert.ok(registro.some(([ev]) => ev === "prato-voltou"));
  e = fluxo.codigo("016");
  assert.equal(fila.length, 1); assert.equal(fila[0].prato.liquidoKg, 0.434); assert.equal(fila[0].bebidas[0].qtd, 1);
  andar(1000); e = fluxo.codigo("016");                             // bipou de novo
  andar(5000); e = pesar(b, fluxo, 0.434, 3000); pesar(b, fluxo, null, 300); andar(30000); fluxo.tick();
  assert.equal(fila.length, 1, "nenhum 2º pedido"); assert.equal(pendentes.length, 0, "nem pendente duplicado");
  // DEPOIS da comanda, pôr o mesmo prato de novo é prato novo (o teste com um prato só continua funcionando)
  e = pesar(b, fluxo, 0.434, 3500); assert.equal(e.fase, "retire");
  // peso diferente com o anterior esperando a comanda continua sendo "prato anterior sem comanda"
  const m = montar();
  pesar(m.b, m.fluxo, 0.5, 3500); pesar(m.b, m.fluxo, null, 300);
  e = pesar(m.b, m.fluxo, 0.7, 3500); assert.match(e.frase, /prato anterior/i);
});

/* ---------------- voz (0.3.3) ---------------- */
function ouvir(fluxo) {
  // guarda cada fala nova (o quiosque fala quando fala.seq muda)
  const ouvido = []; let seq = 0;
  const pegar = () => { const f = fluxo.estado().fala; if (f && f.seq !== seq) { seq = f.seq; ouvido.push(f.texto); } };
  const orig = fluxo.tick.bind(fluxo), origCod = fluxo.codigo.bind(fluxo);
  fluxo.tick = () => { const e = orig(); pegar(); return e; };
  fluxo.codigo = (t) => { const e = origCod(t); pegar(); return e; };
  return ouvido;
}

teste("Voz: prato, bebidas e comanda falam nos momentos certos (e não enquanto pesa)", () => {
  const { b, fluxo } = montar();
  const ouvido = ouvir(fluxo);
  b.atualizar({ estado: "ok", kg: 0.45 }); fluxo.tick(); andar(300); fluxo.tick();
  assert.deepEqual(ouvido, [], "pesando = calado");
  pesar(b, fluxo, 0.45, 3500);
  assert.deepEqual(ouvido, ["Peso registrado. Retire o prato e bipe sua comanda."]);
  pesar(b, fluxo, null, 300);
  andar(1000); fluxo.codigo("7894900011517"); andar(1500); fluxo.codigo("7894900011517");
  assert.deepEqual(ouvido.slice(1), ["Bebida adicionada.", "Bebida adicionada."], "cada bebida fala (mesma frase de novo)");
  andar(1000); fluxo.codigo("016");
  assert.equal(ouvido.at(-1), "Comanda 16 registrada. Obrigado!");
  const n = ouvido.length;
  for (let i = 0; i < 20; i++) { andar(300); fluxo.tick(); }
  assert.equal(ouvido.length, n, "tela de concluído não repete");
});

teste("Voz: avisos sem códigos/parênteses, aviso de bipada repete, aviso da balança fala 1 vez", () => {
  const { b, fluxo, cat } = montar();
  const ouvido = ouvir(fluxo);
  fluxo.codigo("1234567890123");               // EAN com verificador errado
  assert.equal(ouvido.at(-1), "Código não aceito. Bipe o código de barras da embalagem.");
  andar(1500); fluxo.codigo("1234567890124");
  assert.equal(ouvido.length, 2, "bipou errado de novo = ouve de novo");
  andar(1500); fluxo.codigo("7891000100103");  // EAN válido mas não cadastrado
  assert.equal(ouvido.at(-1), "Produto não encontrado. Chame um atendente.");
  andar(1500); fluxo.codigo("5");
  assert.equal(ouvido.at(-1), "Primeiro pese o prato, ou bipe a bebida. A comanda vem por último.");
  andar(1500); fluxo.codigo("7891991000833"); andar(1500); fluxo.codigo("500");
  assert.match(ouvido.at(-1), /^Comanda 500 não encontrada\. Confira o cartão ou chame um atendente\.$/);
  // self sem preço: o aviso volta a cada leitura da balança, mas fala 1 vez
  cat.kg = { codigo: "500", nome: "SELF", preco: 0 };
  const antes = ouvido.length;
  pesar(b, fluxo, 0.3, 6000);
  assert.equal(ouvido.length, antes + 1); assert.match(ouvido.at(-1), /^Chame um atendente\. O produto do self-service não está configurado\.$/);
});

teste("Voz: prato posto de volta fala 'já foi pesado' (sem a frase do prato anterior antes)", () => {
  const { b, fluxo } = montar();
  const ouvido = ouvir(fluxo);
  pesar(b, fluxo, 0.434, 3500); pesar(b, fluxo, null, 300);
  pesar(b, fluxo, 0.434, 3500);
  assert.deepEqual(ouvido, ["Peso registrado. Retire o prato e bipe sua comanda.", "Este prato já foi pesado. Bipe a comanda para registrar."]);
  // prato DIFERENTE: avisa do prato anterior 1 vez
  const m = montar(); const o2 = ouvir(m.fluxo);
  pesar(m.b, m.fluxo, 0.5, 3500); pesar(m.b, m.fluxo, null, 300); pesar(m.b, m.fluxo, 0.7, 4000);
  assert.equal(o2.filter((t) => /prato anterior sem comanda/.test(t)).length, 1);
  // voz desligada não muda o fluxo: quem decide falar é a tela (config voz.ligada)
});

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
  // o banco mostra só PARTE do pedido: não dá para resolver sozinho
  const { f, id, r } = await rodarRobo({ async lancar() { throw new Error("tela inesperada"); } }, { async antes() { return { itens: [] }; }, async depois() { return { ok: false, faltam: [{ codigo: "500", qtd: 0.512 }], novos: [{ id: 9 }] }; } });
  assert.equal(f.get(id).status, "duvida"); assert.ok(r.pausado);
  andar(60000); await r.ciclo();
  assert.equal(f.get(id).status, "duvida");               // nunca repete sozinho
});

teste("Robô: banco não confirmou = dúvida", async () => {
  const { f, id } = await rodarRobo({ async lancar() {} }, { async antes() { return { itens: [] }; }, async depois() { return { ok: false, faltam: [{ codigo: "500", qtd: 0.512 }] }; } });
  assert.equal(f.get(id).status, "duvida"); assert.match(f.get(id).erro, /500/);
});

teste("Backtest (10/12): as sementes que acharam furos continuam sem violação + 200 cenários do quiosque", async () => {
  const { simularQuiosque } = await import("./backtest.js");
  const nowAntes = Date.now;
  try {
    // 46: troca rápida de prato na Prix 3 (prato novo nunca pesado) | 186: bebida do próximo na comanda de quem
    // já bipou | 51299/301928: quadro do prato saindo virava "pesando" | 401577: quadro velho depois de soltar a trava
    for (const s of [46, 186, 51299, 301928, 401577, ...Array.from({ length: 200 }, (_, i) => 900000 + i)]) {
      const r = simularQuiosque(s);
      assert.deepEqual(r.v, [], `semente ${s}`);
    }
  } finally { Date.now = nowAntes; }
});

teste("Robô: erro seguro tenta 5 vezes (30 s, 30 s, 2 min, 5 min) e pausa de PDV+ fechado se desfaz sozinha", async () => {
  const f = new Fila(pasta());
  const id = f.adicionar({ comanda: 3, prato: null, bebidas: [{ codigo: "1", qtd: 1 }] });
  let n = 0, pausar = true;
  const robo = new Robo({ fila: f, conferencia: conferenciaSimuladaTeste(), executor: { async lancar() { n++; throw new ErroRobo("O PDV+ não está aberto neste computador.", { nadaLancado: true, pausar }); } } });
  await robo.ciclo();
  assert.equal(n, 1); assert.equal(f.get(id).status, "erro"); assert.ok(robo.pausado);
  assert.ok(robo.estado().retomaEmS > 0, "mostra quando tenta de novo");
  andar(61000); pausar = false;
  await robo.ciclo();                                            // retomou sozinho e já repetiu (passou 30 s)
  assert.equal(robo.pausado, null); assert.equal(n, 2);
  for (const espera of [31000, 121000, 301000]) { andar(espera); await robo.ciclo(); }
  assert.equal(n, 5); assert.equal(f.get(id).tentativas, 5);
  andar(3600000); await robo.ciclo();
  assert.equal(n, 5, "depois de 5 tentativas só o atendente"); assert.equal(f.get(id).status, "erro");
  // dúvida (pode ter lançado) NUNCA se desfaz sozinha
  const f2 = new Fila(pasta());
  f2.adicionar({ comanda: 4, prato: null, bebidas: [{ codigo: "1", qtd: 1 }] });
  const r2 = new Robo({ fila: f2, conferencia: { async antes() { return { itens: [] }; }, async depois() { return { ok: false, faltam: [{ codigo: "1", qtd: 1 }], novos: [], semLeitura: true }; } },
    executor: { async lancar() { throw new ErroRobo("parou no meio", { nadaLancado: false }); }, async limpar() { return true; } } });
  await r2.ciclo(); andar(3600000); await r2.ciclo();
  assert.ok(r2.pausado); assert.equal(r2.estado().retomaEmS, null);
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
const conferenciaSimuladaTeste = () => ({ async antes() { return { itens: [] }; }, async depois() { return { ok: true, faltam: [], novos: [] }; } });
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

teste("Robô PDV+ 20.5.2 (Galpão): OCR não lê o '1x' e lê o cursor como '|' = abre a busca e lança mesmo assim", async () => {
  const pdv = new PdvFalso({ produtos: PRODUTOS });
  pdv.semUmX = true; pdv.cursorNoOcr = true;
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  await comTempoReal(() => ex.lancar(pedidoPdv()));
  assert.deepEqual(pdv.salvos[5], [{ nome: "ALMOÇO", qtd: 0.452 }, { nome: "FANTA 2L - R$17", qtd: 1 }, { nome: "FANTA 2L - R$17", qtd: 1 }]);
  assert.equal(pdv.tela, "lista");
});

teste("Teclado de quantidade: acha os botões pelo rótulo 'Quantidade' ou, se ele não for lido, pelo CANCELAR", () => {
  const w = (t, cx, cy) => ({ t, x: cx - 30, y: cy - 8, w: 60, h: 16 });
  const comRotulo = { janela: { escala: 1 }, linhas: [{ t: "Quantidade", p: [w("Quantidade", 800, 262)] }, { t: "CANCELAR CONFIRMAR", p: [w("CANCELAR", 836, 639), w("CONFIRMAR", 938, 639)] }] };
  const semRotulo = { janela: { escala: 1 }, linhas: [{ t: "CANCELAR CONFIRMAR", p: [w("CANCELAR", 836, 639), w("CONFIRMAR", 938, 639)] }] };
  const a = botoesQuantidade(comRotulo), b = botoesQuantidade(semRotulo);
  assert.deepEqual(a[4], { x: 691, y: 429 }); assert.deepEqual(a.back, { x: 908, y: 565 });
  assert.deepEqual(b, a);
  assert.equal(reconhecer(semRotulo).tela, "quantidade");
});

teste("Robô PDV+ (Galpão 09/12): cursor lido como '1' e outra janela por cima numa leitura = lança certo, sem 'modo mensagem'", async () => {
  const pdv = new PdvFalso({ produtos: PRODUTOS, comandas: [8] });
  pdv.cursorComoUm = true; pdv.semUmX = true; pdv.qtdSemTeclado = true;
  const aj = pdv.ajudante(); const cmd0 = aj.cmd; let n = 0;
  aj.cmd = async (c) => { if (c.cmd === "ocr" && ++n === 3) pdv.coberto = 1; return cmd0(c); };   // 3ª leitura: janela do Claude por cima
  const ex = executorTelaPdv({ ajudante: aj, fator: 0.01 });
  await comTempoReal(() => ex.lancar(pedidoPdv({ comanda: 8 })));
  assert.deepEqual(pdv.salvos[8], [{ nome: "ALMOÇO", qtd: 0.452 }, { nome: "FANTA 2L - R$17", qtd: 1 }, { nome: "FANTA 2L - R$17", qtd: 1 }]);
  await comTempoReal(() => ex.lancar(pedidoPdv({ comanda: 8, bebidas: [] })));                     // 2º lançamento também
  assert.equal(pdv.salvos[8].length, 4);
  // sem Esc e sem Ctrl+A (com Ctrl preso o Esc vira Ctrl+Esc = Iniciar do Windows); salvar pelo botão da tela
  assert.ok(!pdv.log.some((l) => /^tecla (esc|ctrl\+a|ctrl\+s)$/.test(l)), pdv.log.filter((l) => l.startsWith("tecla")).join(", "));
});

teste("Robô PDV+ (Galpão 10/12 10h): nome na busca colado na lupa e 2ª tentativa sem fechar a busca", async () => {
  // erro real: 'A busca de produto do PDV+ não abriu (procurando "ALMOÇO DIA DE SEMANA")' — o texto estava no
  // campo, mas a 1ª palavra (logo depois da lupa) ficava fora do limite; e a 2ª tentativa clicava no X e FECHAVA
  const casos = [
    { nome: "texto colado na lupa + X", ajustar: (pdv) => { pdv.buscaColada = true; pdv.xNaBusca = true; } },
    { nome: "OCR não pega o texto 2 vezes (o X mostra que está aberta)", ajustar: (pdv) => { pdv.xNaBusca = true; pdv.buscaSomeNaLeitura = 2; } },
  ];
  for (const c of casos) {
    const pdv = new PdvFalso({ produtos: PRODUTOS, comandas: [3] });
    pdv.semUmX = true; pdv.qtdSemTeclado = true; c.ajustar(pdv);
    const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
    await comTempoReal(() => ex.lancar(pedidoPdv({ comanda: 3 })));
    assert.deepEqual(pdv.salvos[3], [{ nome: "ALMOÇO", qtd: 0.452 }, { nome: "FANTA 2L - R$17", qtd: 1 }, { nome: "FANTA 2L - R$17", qtd: 1 }], c.nome);
  }
});

teste("Robô PDV+ (Galpão 09/12 21h): comanda 11 com o '1' lido como 'I' ('11|' = 'III') é lançada", async () => {
  // erro real: "Digitei a comanda 11, mas o número não apareceu no campo Identificador do PDV+" — o número
  // estava no campo, mas a conferência tirava TODOS os I/l/| do fim e "III" virava ""
  for (const n of [11, 1, 21, 10]) {
    const pdv = new PdvFalso({ produtos: PRODUTOS, comandas: [n] });
    pdv.umComoI = true; pdv.cursorComoUm = true; pdv.semUmX = true; pdv.qtdSemTeclado = true;
    const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
    await comTempoReal(() => ex.lancar(pedidoPdv({ comanda: n })));
    assert.deepEqual(pdv.salvos[n], [{ nome: "ALMOÇO", qtd: 0.452 }, { nome: "FANTA 2L - R$17", qtd: 1 }, { nome: "FANTA 2L - R$17", qtd: 1 }], `comanda ${n}`);
    assert.ok(!ex.ultimaTrilha().some((p) => p.passo === "numero-nao-apareceu"), `comanda ${n}: conferiu na 1ª leitura`);
  }
  // casos lidos no PC e os que NÃO podem passar
  const p = (...ts) => ts.map((t, i) => ({ t, x: i * 10 }));
  assert.ok(numeroNoCampo(p("III"), 11)); assert.ok(numeroNoCampo(p("II"), 11)); assert.ok(numeroNoCampo(p("Il"), 1));
  assert.ok(numeroNoCampo(p("6I"), 6)); assert.ok(numeroNoCampo(p("81"), 8)); assert.ok(numeroNoCampo(p("8|"), 8));
  assert.ok(numeroNoCampo(p("Identificador", "IO|", "Buscar"), 10)); assert.ok(numeroNoCampo(p("II", "|"), 11));
  assert.ok(!numeroNoCampo(p("II III"), 11), "lixo no campo ('1111' + cursor)"); assert.ok(!numeroNoCampo(p("II", "III"), 11));
  assert.ok(!numeroNoCampo(p("1111"), 11)); assert.ok(!numeroNoCampo(p("Identificador", "Buscar"), 11)); assert.ok(!numeroNoCampo(p("6"), 8));
  assert.ok(!numeroNoCampo(p("[Identificador]", "+", "[Enter]"), 1));
  // título da comanda aberta depois do Enter: "Comanda 11" pode sair "Comanda II", "Comanda Il" ou "Comanda 1 1"
  const titulo = (t) => reconhecer({ janela: { x: 0, y: 0, escala: 1 }, linhas: [{ t, p: [{ t, x: 72, y: 15, w: 120, h: 22 }] }] });
  for (const t of ["Comanda 11", "Comanda II", "Comanda Il", "Comanda 1 1", "Comanda ll", "Comanda 11 Aberta"]) assert.equal(titulo(t).numero, 11, t);
  assert.equal(titulo("Comanda 6 Bar").numero, 6); assert.equal(titulo("Comanda 1").numero, 1);
  assert.notEqual(titulo("COMANDAS").tela, "comanda", "título da lista não é comanda");
});

const AGUA = { nome: "Água Mineral sem gás - R$5", barras: "7894900530001", categoria: "Águas" };
const tresAguas = (comanda) => ({ comanda, prato: null, bebidas: [{ codigo: "129", lido: AGUA.barras, nome: AGUA.nome, qtd: 3 }] });
const aguas = (n) => Array.from({ length: n }, () => ({ nome: AGUA.nome, qtd: 1 }));
const galpao = (pdv) => { pdv.umComoI = true; pdv.cursorComoUm = true; pdv.semUmX = true; pdv.qtdSemTeclado = true; return pdv; };

teste("Robô PDV+ (Galpão 10/12 13:47): comanda 1 — o '1' sozinho no campo não sai no OCR = Enter conferido pelo título", async () => {
  // erro real: "Digitei a comanda 1, mas o número não apareceu no campo Identificador do PDV+." O "1" ESTAVA no
  // campo (traço fino + cursor = nada no OCR: "Identificador | Buscar"); na reserva por mensagem virava "11"
  const casos = [
    { nome: "1 some sempre (Enter sem ver, título confere)", aj: (p) => { p.umSozinhoSome = true; }, cegas: true },
    { nome: "1 aparece na foto 3x", aj: (p) => { p.umSozinhoSome = true; p.umVisivelEm = 3; }, cegas: false },
    { nome: "1 some + robo.ps1 antigo dobrando por mensagem", aj: (p) => { p.umSozinhoSome = true; p.msgDobra = true; }, cegas: true },
    { nome: "1 some + título 'Comanda' sem número (lido em 3x)", aj: (p) => { p.umSozinhoSome = true; p.umTituloSome = true; }, cegas: true },
    { nome: "SendInput não chega: só por mensagem (sem dobrar)", aj: (p) => { p.umSozinhoSome = true; p.semInput = true; }, cegas: true, semInput: true },
  ];
  for (const c of casos) {
    const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [1, 2, 3, 4, 11] }));
    c.aj(pdv);
    const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
    if (c.semInput) {
      // por mensagem só o número da comanda entra: a busca de produto precisa de tecla de verdade (para com segurança)
      const e = await comTempoReal(() => ex.lancar(tresAguas(1)).then(() => null, (x) => x));
      assert.ok(e instanceof ErroRobo && e.nadaLancado, c.nome); assert.deepEqual(pdv.salvos, {}, c.nome); assert.equal(pdv.tela, "lista", c.nome);
      assert.ok(ex.ultimaTrilha().some((p) => p.passo === "enter-sem-ver"), c.nome + ": abriu a comanda 1 por mensagem");
      continue;
    }
    await comTempoReal(() => ex.lancar(tresAguas(1)));
    assert.deepEqual(pdv.salvos, { 1: aguas(3) }, c.nome);
    assert.equal(ex.ultimaTrilha().some((p) => p.passo === "enter-sem-ver"), c.cegas, c.nome + ": Enter sem ver");
    assert.equal(pdv.tela, "lista", c.nome);
  }
  // robo.ps1 antigo dobrando + SendInput bloqueado: nunca abre comanda errada, para com segurança
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [1, 11, 111] }));
  pdv.umSozinhoSome = true; pdv.msgDobra = true; pdv.semInput = true;
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  const e = await comTempoReal(() => ex.lancar(tresAguas(1)).then(() => null, (x) => x));
  assert.ok(e instanceof ErroRobo); assert.equal(e.nadaLancado, true); assert.deepEqual(pdv.salvos, {});
  assert.match(e.message, /Digitei a comanda 1, mas o número não apareceu/);
  // conferência do campo: zeros na frente valem ("008" do cartão = 8), cursor no fim continua valendo
  const p = (...ts) => ts.map((t, i) => ({ t, x: i * 10 }));
  assert.ok(numeroNoCampo(p("001"), 1)); assert.ok(numeroNoCampo(p("OOI"), 1)); assert.ok(numeroNoCampo(p("008|"), 8)); assert.ok(numeroNoCampo(p("0081"), 8));
  assert.ok(!numeroNoCampo(p("00"), 1)); assert.ok(!numeroNoCampo(p("0"), 1)); assert.equal(textoDoCampo(p("Identificador", "Buscar")), "");
  // título: "ComandaI" colado = 1; "Comanda" sem número dentro da comanda (botão Salvar) = comanda sem número;
  // "Comanda" sem o Salvar = título da lista com o "s" comido
  const tela = (...ls) => reconhecer({ janela: { x: 0, y: 0, escala: 1 }, linhas: ls.map(([t, y]) => ({ t, p: [{ t: t.split(" ")[0], x: 72, y, w: 120, h: 22 }] })) });
  assert.equal(tela(["ComandaI", 15], ["CTRL+S - Salvar", 600]).numero, 1);
  assert.equal(tela(["Comandal", 15], ["CTRL+S - Salvar", 600]).numero, 1);
  assert.deepEqual([tela(["Comanda", 15], ["CTRL+S - Salvar", 600]).tela, tela(["Comanda", 15], ["CTRL+S - Salvar", 600]).semNumero], ["comanda", true]);
  assert.equal(tela(["Comanda", 15], ["Identificador", 60], ["Buscar", 60]).tela, "lista");
  assert.equal(tela(["COMANDAS", 15], ["Identificador", 60]).tela, "lista");
  assert.notEqual(tela(["Comanda Lista", 15], ["CTRL+S - Salvar", 600]).numero, 1);
});

teste("Robô PDV+: tecla perdida no número (11 virou 1) = abre a comanda errada, sai SEM salvar e lança na certa", async () => {
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [1, 11] }));
  pdv.umSozinhoSome = true;
  const aj = pdv.ajudante(); const cmd0 = aj.cmd; let perdeu = false;
  // 1ª vez que o robô digita "1 1" no campo, o Flutter perde um "1"
  aj.cmd = async (c) => { if (!perdeu && c.cmd === "teclas" && c.lista.join("").endsWith("11")) { perdeu = true; return cmd0({ ...c, lista: c.lista.slice(0, -1) }); } return cmd0(c); };
  const ex = executorTelaPdv({ ajudante: aj, fator: 0.01 });
  await comTempoReal(() => ex.lancar(tresAguas(11)));
  assert.deepEqual(pdv.salvos, { 11: aguas(3) }, "nada na comanda 1");
  assert.ok(ex.ultimaTrilha().some((p) => p.passo === "abriu-errado"));
});

teste("Robô PDV+: sobra de bipada no campo Identificador (13 números) = apaga tudo na 1ª tentativa", async () => {
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [4] }));
  pdv.campo = "7894900530001";
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  await comTempoReal(() => ex.lancar(tresAguas(4)));
  assert.deepEqual(pdv.salvos, { 4: aguas(3) });
  assert.ok(!ex.ultimaTrilha().some((p) => p.passo === "numero-nao-apareceu"), "conferiu de primeira");
});

teste("Robô PDV+: cliques perdidos (Todos, CONFIRMAR do peso, Salvar) = repete com segurança, sem lançar 2 vezes", async () => {
  const perder = (pdv, aj, quando) => { const cmd0 = aj.cmd; const ja = new Set(); aj.cmd = async (c) => { const k = quando(c); if (k && !ja.has(k)) { ja.add(k); pdv.log.push("perdido " + k); return { ok: true }; } return cmd0(c); }; return aj; };
  // CONFIRMAR do teclado de peso (x 768) e o botão Salvar (y 676)
  for (const [nome, quando] of [["CONFIRMAR", (c) => c.cmd === "clicar" && Math.abs(c.x - 768) < 30 && Math.abs(c.y - 606) < 30 && "confirmar"],
    ["Salvar", (c) => c.cmd === "clicar" && c.y > 660 && c.y < 692 && c.x > 790 && "salvar"]]) {
    const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [5] }));
    const ex = executorTelaPdv({ ajudante: perder(pdv, pdv.ajudante(), quando), fator: 0.01 });
    await comTempoReal(() => ex.lancar(pedidoPdv()));
    assert.deepEqual(pdv.salvos[5], [{ nome: "ALMOÇO", qtd: 0.452 }, { nome: "FANTA 2L - R$17", qtd: 1 }, { nome: "FANTA 2L - R$17", qtd: 1 }], nome);
    assert.ok(pdv.log.some((l) => l.startsWith("perdido ")), nome + ": o clique foi mesmo perdido");
  }
  // clique em "Todos" perdido com a categoria "Bebidas" marcada: ALMOÇO não aparece na busca -> clica em Todos e repete
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [5] }));
  pdv.categoria = "Bebidas";
  const ex = executorTelaPdv({ ajudante: perder(pdv, pdv.ajudante(), (c) => c.cmd === "clicar" && Math.abs(c.x - 92) < 25 && Math.abs(c.y - 170) < 25 && "todos"), fator: 0.01 });
  await comTempoReal(() => ex.lancar(pedidoPdv()));
  assert.deepEqual(pdv.salvos[5], [{ nome: "ALMOÇO", qtd: 0.452 }, { nome: "FANTA 2L - R$17", qtd: 1 }, { nome: "FANTA 2L - R$17", qtd: 1 }]);
  assert.ok(ex.ultimaTrilha().some((p) => p.passo === "produto-nao-achado-repete"));
});

teste("Robô PDV+ 20.6.0: busca continua aberta com o código depois que a bebida entra = não lança 2 vezes", async () => {
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [4] }));
  pdv.buscaFicaAberta = true;
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  await comTempoReal(() => ex.lancar({ comanda: 4, prato: { codigo: "130", nome: "ALMOÇO", liquidoKg: 1.506 }, bebidas: [{ codigo: "129", lido: AGUA.barras, nome: AGUA.nome, qtd: 2 }] }));
  assert.deepEqual(pdv.salvos[4], [{ nome: "ALMOÇO", qtd: 1.506 }, ...aguas(2)]);
});

teste("Robô PDV+: o TOTAL da comanda confere cada item (Enter perdido = Enter de novo; entrou 2 vezes = sai sem salvar)", async () => {
  const COM_PRECO = [{ ...PRODUTOS[0], preco: 59.9 }, { ...AGUA, preco: 5 }];
  const ped = { comanda: 4, prato: { codigo: "130", nome: "ALMOÇO", liquidoKg: 0.5, valor: 29.95 }, bebidas: [{ codigo: "129", lido: AGUA.barras, nome: AGUA.nome, preco: 5, qtd: 2 }] };
  // 1) o Flutter perde o Enter da busca da 2ª água: o total não sobe -> o robô dá o Enter de novo (uma vez)
  {
    const pdv = galpao(new PdvFalso({ produtos: COM_PRECO, comandas: [4] }));
    pdv.buscaFicaAberta = true;
    const aj = pdv.ajudante(); const cmd0 = aj.cmd; let enters = 0;
    aj.cmd = async (c) => { if (c.cmd === "teclas" && c.lista.length === 1 && c.lista[0] === "enter" && pdv.tela === "comanda" && pdv.busca.texto === AGUA.barras && ++enters === 2) { pdv.log.push("enter perdido"); return { ok: true }; } return cmd0(c); };
    const ex = executorTelaPdv({ ajudante: aj, fator: 0.01 });
    await comTempoReal(() => ex.lancar(ped));
    assert.deepEqual(pdv.salvos[4], [{ nome: "ALMOÇO", qtd: 0.5 }, ...aguas(2)]);
    assert.ok(ex.ultimaTrilha().some((p) => p.passo === "enter-de-novo"));
  }
  // 2) o PDV+ registra o Enter 2 vezes: o total sobe o dobro -> sai sem salvar (nada lançado, tenta de novo depois)
  {
    const pdv = galpao(new PdvFalso({ produtos: COM_PRECO, comandas: [4] }));
    pdv.enterDobra = 1;
    const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
    const e = await comTempoReal(() => ex.lancar(ped).then(() => null, (x) => x));
    assert.ok(e instanceof ErroRobo); assert.equal(e.nadaLancado, true); assert.match(e.message, /mais de uma vez/);
    assert.deepEqual(pdv.salvos, {}); assert.equal(pdv.tela, "lista");
  }
  // 3) sem total na tela (ou item sem preço): segue como antes
  {
    const pdv = galpao(new PdvFalso({ produtos: COM_PRECO, comandas: [4] }));
    pdv.semTotal = true;
    const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
    await comTempoReal(() => ex.lancar(ped));
    assert.deepEqual(pdv.salvos[4], [{ nome: "ALMOÇO", qtd: 0.5 }, ...aguas(2)]);
  }
  // termo da busca inteiro: letra trocada pelo OCR passa, letra perdida (tecla) não
  assert.ok(termoInteiro("ALMOCODIADESEMANAI", "ALMOCODIADESEMANA")); assert.ok(termoInteiro("ALMOCOOIADESEMANA", "ALMOCODIADESEMANA"));
  assert.ok(!termoInteiro("ALMOODIADESEMANA", "ALMOCODIADESEMANA")); assert.ok(!termoInteiro("ALMOCODIADESMAA", "ALMOCODIADESEMANA"));
  assert.ok(termoInteiro("78949005300011", "7894900530001")); assert.ok(!termoInteiro("789490053001", "7894900530001"));
  // leitura do total como o OCR do PC lê (Subtotal não confunde)
  const w = (t, x, y) => ({ t, x, y, w: t.length * 9, h: 16 });
  const tela = (...ps) => ({ janela: { escala: 1 }, linhas: ps.map((p) => ({ t: p.t, p: [p] })) });
  assert.equal(totalDaTela(tela(w("Subtotal", 914, 663), w("RS", 1515, 663), w("9,00", 1540, 663), w("Total", 914, 726), w("R$", 1512, 726), w("0,00", 1540, 726))), 0);
  assert.equal(totalDaTela(tela(w("Total", 914, 726), w("RS", 1500, 726), w("90,21", 1530, 726))), 90.21);
  assert.equal(totalDaTela(tela(w("Total", 914, 726), w("R$", 1490, 726), w("1.234,56", 1515, 726))), 1234.56);
  assert.equal(totalDaTela(tela(w("Total", 914, 726), w("0.00", 1540, 727))), 0);
  assert.equal(totalDaTela(tela(w("Subtotal", 914, 663), w("9,00", 1540, 663))), null);
});

teste("Robô PDV+ (PC do dono 15/12): 'Mais de um produto encontrado' (TESTE e TESTE 2) = escolhe o cartão com o nome exato", async () => {
  const P = [{ nome: "TESTE", barras: "99", kg: true, categoria: "Salgadinhos", preco: 59.9 }, { nome: "TESTE 2", barras: "7896569405737", categoria: "Bebidas", preco: 9.99 }];
  const ped = { comanda: 7, prato: { codigo: "60", nome: "TESTE", liquidoKg: 0.436, valor: 26.12 }, bebidas: [{ codigo: "61", nome: "TESTE 2", lido: "7896569405737", preco: 9.99, qtd: 1 }] };
  for (const [nome, aj] of [["só o aviso", () => {}], ["tela ainda entrando (14:14)", (p) => { p.entrando = 2; }], ["com as manias do Galpão", (p) => { p.entrando = 3; galpao(p); p.buscaFicaAberta = true; }]]) {
    const pdv = new PdvFalso({ produtos: P, comandas: [7] }); aj(pdv);
    const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
    await comTempoReal(() => ex.lancar(ped));
    assert.deepEqual(pdv.salvos[7], [{ nome: "TESTE", qtd: 0.436 }, { nome: "TESTE 2", qtd: 1 }], nome);
    assert.ok(pdv.log.includes("cartao TESTE"), nome);
  }
  // sem cartão com o nome exato (dois "TESTE"): para sem lançar
  const pdv = new PdvFalso({ produtos: [...P, { nome: "TESTE", barras: "98", kg: true, categoria: "Geral", preco: 1 }], comandas: [7] });
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  const e = await comTempoReal(() => ex.lancar(ped).then(() => null, (x) => x));
  assert.ok(e instanceof ErroRobo && e.nadaLancado); assert.match(e.message, /mais de um produto/); assert.deepEqual(pdv.salvos, {});
  // cartão: nome inteiro (não pega "TESTE 2" para "TESTE"), abaixo das categorias e fora do painel de itens
  const w = (t, x, y) => ({ t, x, y, w: t.length * 9, h: 16 });
  const tela = { janela: { escala: 1 }, linhas: [{ t: "X TESTE", p: [w("X", 20, 68), w("TESTE", 48, 68)] }, { t: "Todos", p: [w("Todos", 52, 122)] },
    { t: "TESTE TESTE 2", p: [w("TESTE", 88, 259), w("TESTE", 266, 259), w("2", 318, 259)] }, { t: "Itens vendidos", p: [w("Itens", 785, 29), w("vendidos", 835, 29)] }, { t: "TESTE 2", p: [w("TESTE", 785, 59), w("2", 837, 59)] }] };
  assert.deepEqual(cartaoDoProduto(tela, "TESTE"), { cx: 111, cy: 267 });
  assert.deepEqual(cartaoDoProduto(tela, "TESTE 2"), { cx: 297, cy: 267 });
});

teste("Robô PDV+ (Galpão 09/12 15h): 'Carregando atendimento' (1 linha) depois do Enter não quebra o robô", async () => {
  // erro real: "object is not iterable (cannot read property Symbol(Symbol.iterator))" — o ajudante mandava a
  // única linha da tela como objeto (o PowerShell desembrulha) e o reconhecimento da tela quebrava
  const pdv = new PdvFalso({ produtos: PRODUTOS, comandas: [6] });
  pdv.carregando = 3; pdv.desembrulha = true; pdv.semUmX = true; pdv.qtdSemTeclado = true;
  const aj = pdv.ajudante(); const cmd0 = aj.cmd; let ampliou = 0;
  aj.cmd = async (c) => { if (c.cmd === "ocr" && c.escala === 2) ampliou++; return cmd0(c); };
  const ex = executorTelaPdv({ ajudante: aj, fator: 0.01 });
  await comTempoReal(() => ex.lancar(pedidoPdv({ comanda: 6 })));
  assert.deepEqual(pdv.salvos[6], [{ nome: "ALMOÇO", qtd: 0.452 }, { nome: "FANTA 2L - R$17", qtd: 1 }, { nome: "FANTA 2L - R$17", qtd: 1 }]);
  assert.ok(ex.ultimaTrilha().some((p) => p.passo === "leu" && p.tela === "carregando"), "a trilha deve mostrar a tela de carregamento");
  assert.equal(ampliou, 0, "tela de carregamento não deve ser relida em 2x (perde tempo)");
  // a resposta do OCR sempre vira lista, venha como vier
  assert.deepEqual(normalizarOcr({ linhas: null }).linhas, []);
  assert.deepEqual(normalizarOcr({ linhas: { t: "A", p: { t: "A", x: 1 } } }).linhas, [{ t: "A", p: [{ t: "A", x: 1 }] }]);
});

teste("Robô PDV+ 20.5.2: peso que não entra = cancela pelo botão CANCELAR (sem Esc) e sai sem salvar", async () => {
  const pdv = new PdvFalso({ produtos: PRODUTOS });
  pdv.qtdSemTeclado = true;
  const aj = pdv.ajudante(); const cmd0 = aj.cmd;
  aj.cmd = async (c) => ((c.cmd === "cliques" || (c.cmd === "clicar" && c.y < 560)) && pdv.tela === "quantidade" ? { ok: true } : cmd0(c));   // botões de número "não funcionam"
  const ex = executorTelaPdv({ ajudante: aj, fator: 0.01 });
  const e = await comTempoReal(() => ex.lancar(pedidoPdv()).then(() => null, (x) => x));
  assert.ok(e instanceof ErroRobo); assert.equal(e.nadaLancado, true); assert.match(e.message, /peso/);
  assert.equal(pdv.tela, "lista"); assert.deepEqual(pdv.salvos, {});
  assert.ok(!pdv.log.some((l) => l === "tecla esc"));
});

teste("Barrinha: o robô informa o andamento do lançamento (cresce até salvar) e o último resultado", async () => {
  const pdv = new PdvFalso({ produtos: PRODUTOS });
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  const andamento = [];
  ex.aoProgresso = (p) => andamento.push(p);
  await comTempoReal(() => ex.lancar(pedidoPdv()));
  assert.ok(andamento.length >= 6, "vários passos");
  for (let i = 1; i < andamento.length; i++) assert.ok(andamento[i].fracao >= andamento[i - 1].fracao, "nunca volta para trás");
  assert.ok(andamento.some((p) => /ALMOÇO 0,452 kg \(1\/3\)/.test(p.texto)));
  assert.ok(andamento.some((p) => /salvando/.test(p.texto)));
});

teste("Barrinha: resumo do robô (pronto, esperando com motivo, lançando com %, erro, técnico)", () => {
  const base = (robo, cont = {}) => ({ robo: { estado: () => ({ ocupado: false, pausado: null, esperandoQuiosque: false, ...robo }) }, fila: { contagem: () => cont } });
  const res = (ctx) => Servico.prototype.resumoRobo.call(ctx);
  assert.equal(res(base({})).estado, "pronto");
  let r = res(base({ esperandoQuiosque: true, motivoEspera: "balança não está vazia" }, { aguardando: 1 }));
  assert.equal(r.estado, "esperando"); assert.match(r.texto, /balança não está vazia/); assert.equal(r.fila, 1);
  r = res(base({ ocupado: true, progresso: { fracao: 0.5, texto: "Comanda 8: lançando ALMOÇO" } }, { lancando: 1 }));
  assert.equal(r.estado, "lancando"); assert.equal(r.fracao, 0.5);
  r = res(base({ ultimo: { ok: false, texto: "Comanda 8: deu ruim", em: Date.now() } }, { erro: 1 }));
  assert.equal(r.estado, "erro"); assert.equal(r.erros, 1);
  r = res(base({ pausado: "Pedido ficou em dúvida" }));
  assert.equal(r.estado, "erro"); assert.match(r.texto, /parado/);
  const t = base({ ocupado: true }); t.modoTecnico = { ligado: true };
  assert.equal(res(t).estado, "tecnico");
});

teste("Robô: andamento enquanto lança e 'último' depois (ok e erro)", async () => {
  const f = new Fila(pasta());
  let visto = null;
  const executor = { nome: "teste", usaTela: false, async lancar() { this.aoProgresso?.({ fracao: 0.5, texto: "meio" }); visto = robo.estado().progresso; } };
  const robo = new Robo({ fila: f, executor, conferencia: conferenciaSimuladaTeste() });
  f.adicionar({ comanda: 3, prato: { liquidoKg: 0.3 }, bebidas: [] });
  await robo.ciclo();
  assert.equal(visto.fracao, 0.5); assert.match(visto.texto, /Comanda 3: meio/);
  assert.equal(robo.estado().progresso, null); assert.equal(robo.estado().ultimo.ok, true);
  executor.lancar = async () => { throw new ErroRobo("travou", { nadaLancado: true }); };
  f.adicionar({ comanda: 4, prato: { liquidoKg: 0.4 }, bebidas: [] });
  await robo.ciclo();
  assert.equal(robo.estado().ultimo.ok, false); assert.match(robo.estado().ultimo.texto, /Comanda 4: travou/);
});

teste("Robô PDV+: teclas de verdade (SendInput) não chegam no PDV+ = para com segurança, nada lançado", async () => {
  const pdv = new PdvFalso({ produtos: PRODUTOS });
  pdv.semInput = true;
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  const e = await comTempoReal(() => ex.lancar(pedidoPdv()).then(() => null, (x) => x));
  assert.ok(e instanceof ErroRobo); assert.equal(e.nadaLancado, true);
  assert.deepEqual(pdv.salvos, {}); assert.equal(pdv.tela, "lista");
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

teste("Comanda 53 do Galpão (16/12): '53|' lido 'sal' no campo = Enter e confere pelo título (antes: 15 tentativas sem Enter)", async () => {
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [5, 3, 53] }));
  pdv.campoIlegivel = true;
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  await comTempoReal(() => ex.lancar(tresAguas(53)));
  assert.deepEqual(pdv.salvos, { 53: aguas(3) }); assert.equal(pdv.tela, "lista");
  const sv = ex.ultimaTrilha().find((p) => p.passo === "enter-sem-ver");
  assert.ok(sv, "Enter sem ver"); assert.equal(sv.campo, "ilegivel"); assert.equal(sv.tentativa, 0, "já na 1ª tentativa");
  assert.ok(!ex.ultimaTrilha().some((p) => p.passo === "numero-nao-apareceu"));
});

teste("Campo ilegível em TODAS as comandas 1-80 (com as manias do Galpão): abre a certa e nunca salva em outra", async () => {
  const nums = Array.from({ length: 80 }, (_, i) => i + 1);
  for (const ilegivel of [true, false]) {
    const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: nums }));
    pdv.campoIlegivel = ilegivel;
    const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
    for (const n of nums) {
      const r = await comTempoReal(() => ex.testarComanda(n));
      assert.ok(r.ok, `comanda ${n} (ilegível ${ilegivel}): ${r.erro}`);
      assert.equal(pdv.tela, "lista", `comanda ${n}: voltou para a lista`);
    }
    assert.deepEqual(pdv.salvos, {}, "o teste nunca salva nada");
  }
});

teste("Campo ilegível + teclas perdidas (sementes): abre a comanda certa ou para; comanda errada nunca é salva", async () => {
  let abriu = 0;
  for (let s = 1; s <= 40; s++) {
    // abrir a comanda com 15% das teclas perdidas (o "5" ou o "3" some: comanda 3 ou 5 abre e o título acusa)
    const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [3, 5, 35, 53, 55, 33], semente: s }));
    pdv.campoIlegivel = true; pdv.perdeTecla = 0.15;
    const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
    const r = await comTempoReal(() => ex.testarComanda(53));
    if (r.ok) abriu++;
    assert.equal(pdv.tela, "lista", `semente ${s}`); assert.deepEqual(pdv.salvos, {}, `semente ${s}`);
    // lançamento inteiro com 5% perdidas: nunca salva em outra comanda (a busca do produto pode falhar: para sem lançar)
    const pdv2 = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [3, 5, 35, 53, 55, 33], semente: s }));
    pdv2.campoIlegivel = true; pdv2.perdeTecla = 0.05;
    const ex2 = executorTelaPdv({ ajudante: pdv2.ajudante(), fator: 0.01 });
    const e = await comTempoReal(() => ex2.lancar(tresAguas(53)).then(() => null, (x) => x));
    for (const k of Object.keys(pdv2.salvos)) assert.equal(k, "53", `semente ${s}: salvou na comanda ${k}`);
    if (e) assert.ok(e instanceof ErroRobo && e.nadaLancado, `semente ${s}: ${e.message}`);
  }
  assert.ok(abriu >= 36, `abriu a 53 em ${abriu}/40`);
});

teste("Teste das comandas (Painel): abre e sai sem salvar; PDV+ fechado = para", async () => {
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [7, 21] }));
  pdv.salvos = { 21: aguas(1) };                       // comanda em uso continua igual
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  let r = await comTempoReal(() => ex.testarComanda(21));
  assert.ok(r.ok); assert.equal(r.campo, "campo"); assert.deepEqual(pdv.salvos, { 21: aguas(1) }); assert.equal(pdv.tela, "lista");
  r = await comTempoReal(() => ex.testarComanda(99));
  assert.equal(r.ok, false); assert.match(r.erro, /não existe/); assert.equal(pdv.tela, "lista");
  pdv.aberto = false;
  r = await comTempoReal(() => ex.testarComanda(7));
  assert.equal(r.ok, false); assert.equal(r.parar, true); assert.match(r.erro, /não está aberto/);
});

teste("Teste das comandas no serviço: robô espera, banco conferido, para se o PDV+ guardar algo, vai para o relatório", async () => {
  await comTempoReal(async () => {
    const nums = [1, 2, 3, 4, 5, 6];
    const montarSrv = ({ guarda = false, abertasAntes = [], modo = "pdv" } = {}) => {
      const dir = pasta();
      fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ robo: { modo }, produtoKg: "1" }));
      const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: nums }));
      pdv.campoIlegivel = true;
      for (const n of abertasAntes) pdv.salvos[n] = aguas(1);
      const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
      // retrato do "banco": comanda aberta = tem itens salvos (ou, com `guarda`, foi aberta pelo teste)
      const lerRetrato = async () => Object.fromEntries(nums.map((n) => [n, { aberta: !!pdv.salvos[n] || (guarda && (pdv.abertas || []).includes(n)), itens: (pdv.salvos[n] || []).map((x) => x.nome).join(",") }]));
      const vidros = [];
      const srv = new Servico({ pasta: dir, lerCat: async () => null, executor: ex, conferencia: conferenciaSimuladaTeste(), lerRetrato, vidro: { ligar: (m) => vidros.push("ligar " + m), desligar: (m) => vidros.push("desligar " + m), porCima() {} } });
      srv.cat = { produtos: new Map(), comandas: new Set(nums), lidoEm: Date.now() };
      return { srv, pdv, dir, vidros };
    };
    // normal: todas abrem (pelo título: campo ilegível), nada muda no banco
    let { srv, pdv, dir, vidros } = montarSrv();
    let r = await srv.iniciarTesteComandas();
    assert.deepEqual(r, { iniciado: true, total: 6 });
    assert.match(srv.motivoOcupado(), /teste das comandas/);
    // "Lançar agora" do atendente também espera o teste (os dois mexeriam na tela do PDV+ ao mesmo tempo)
    const idF = srv.fila.adicionar({ comanda: 4, prato: null, bebidas: [{ codigo: "129", lido: AGUA.barras, nome: AGUA.nome, qtd: 1 }] });
    srv.robo.lancarAgora(idF); await srv.robo.ciclo();
    assert.equal(srv.fila.get(idF).status, "aguardando"); assert.match(srv.robo.motivoEspera, /teste das comandas/);
    await assert.rejects(() => srv.iniciarTesteComandas(), /já está rodando/);
    await srv.testeRodando;
    let t = srv.resumoTeste();
    assert.equal(t.motivoFim, "concluído"); assert.equal(t.ok, 6); assert.equal(t.falhas, 0); assert.equal(t.peloTitulo, 3, "3, 4 e 6 ilegíveis (1, 2 e 5 o OCR ainda decodifica)"); assert.deepEqual(t.mudancas, []);
    assert.deepEqual(pdv.abertas, nums); assert.deepEqual(pdv.salvos, {}); assert.equal(pdv.tela, "lista");
    // terminou o teste: o pedido que esperava vai
    await srv.robo.ciclo(); assert.equal(srv.fila.get(idF).status, "conferido", JSON.stringify(srv.fila.get(idF).historico) + srv.fila.get(idF).ultimoErro); assert.deepEqual(pdv.salvos, { 4: aguas(1) }); pdv.salvos = {};
    assert.equal(vidros.length, 14, "6 comandas + o pedido que esperava, liga e desliga cada"); assert.equal(srv.motivoOcupado()?.includes("teste") ?? false, false);
    assert.ok(fs.existsSync(path.join(dir, "teste-comandas.json")));
    assert.equal(srv.painel().testeComandas.ok, 6);
    const pastaRel = srv.relatorio(dir, "0.3.4");
    assert.match(fs.readFileSync(path.join(pastaRel, "relatorio.txt"), "utf8"), /TESTE DAS COMANDAS[\s\S]*6 de 6 abriram certo/);
    // resultado salvo é lido de novo depois de reabrir o programa
    const srv2 = new Servico({ pasta: dir, lerCat: async () => null, executor: executorSimulado() });
    assert.equal(srv2.resumoTeste().ok, 6);
    // comandas abertas antes: pede confirmação; confirmado, testa e não mexe nos itens delas
    ({ srv, pdv } = montarSrv({ abertasAntes: [2, 5] }));
    r = await srv.iniciarTesteComandas();
    assert.deepEqual(r, { confirmar: true, abertas: [2, 5], total: 6 });
    r = await srv.iniciarTesteComandas({ confirmar: true }); await srv.testeRodando;
    t = srv.resumoTeste();
    assert.equal(t.ok, 6); assert.deepEqual(t.mudancas, []); assert.deepEqual(Object.keys(pdv.salvos), ["2", "5"]);
    // PDV+ guarda algo ao abrir e sair: para depois das 3 primeiras
    ({ srv, pdv } = montarSrv({ guarda: true }));
    await srv.iniciarTesteComandas(); await srv.testeRodando;
    t = srv.resumoTeste();
    assert.equal(t.feitos, 3); assert.match(t.motivoFim, /guardou alguma coisa/); assert.deepEqual(t.mudancas.map((m) => m.numero), [1, 2, 3]);
    // PDV+ fechado: para na 1ª
    ({ srv, pdv } = montarSrv());
    pdv.aberto = false;
    await srv.iniciarTesteComandas(); await srv.testeRodando;
    t = srv.resumoTeste();
    assert.equal(t.feitos, 1); assert.match(t.motivoFim, /não está aberto/);
    // parar no meio
    ({ srv, pdv } = montarSrv());
    await srv.iniciarTesteComandas(); srv.pararTesteComandas(); await srv.testeRodando;
    assert.match(srv.resumoTeste().motivoFim, /parado pelo técnico/);
    // robô em simulação: não testa
    ({ srv } = montarSrv({ modo: "simulacao" }));
    await assert.rejects(() => srv.iniciarTesteComandas(), /SIMULAÇÃO/);
  });
});

/* ---------------- "Selecione o atendente" (Galpão 17/12) ---------------- */
// palavras na posição da foto de 17/12 (janela 1600 x 829)
const pal = (t, x, y, h = 16) => { let cx = x; return t.split(" ").map((w) => { const p = { t: w, x: cx, y, w: w.length * 9, h }; cx += w.length * 9 + 6; return p; }); };
const lin = (t, x, y) => ({ t, p: pal(t, x, y) });
function telaAtendente17() {
  return { janela: { x: 0, y: 0, w: 1600, h: 829, escala: 1 }, linhas: [
    lin("Comanda 21", 72, 20), lin("Itens vendidos", 914, 30), lin("ALMOÇO DIA DE SEMANA", 914, 60), lin("RS 5,00 UN", 66, 290),
    lin("ALMOÇO DIA DE", 393, 248), lin("G", 538, 268), lin("Selecione o atendente", 574, 280), lin("G", 604, 346),
    lin("Geilson", 642, 338), lin("Geilson", 642, 359), lin("J", 606, 410), lin("Julia", 642, 402), lin("Julia", 642, 423),
    lin("E", 546, 408), lin("L", 605, 474), lin("Luyla", 642, 466), lin("Luyla", 642, 487), lin("CANCELAR", 957, 546),
    lin("RS25", 603, 589), lin("RS 25,00 UN", 580, 610), lin("Subtotal", 914, 663), lin("Total RS 32,32", 914, 726),
  ] };
}

teste("Atendente: a tela da foto de 17/12 é o diálogo; acha Geilson (nome e usuário = 1 linha), Julia, Luyla", () => {
  const t = telaAtendente17();
  const s = reconhecer(t);
  assert.equal(s.tela, "atendente"); assert.ok(s.cancelar);
  let r = atendenteNoDialogo(t, "Geilson");
  assert.deepEqual(r.nomes, ["Geilson", "Julia", "Luyla"]);
  assert.equal(r.achado.t, "Geilson"); assert.ok(r.achado.cy > 340 && r.achado.cy < 350, "clica na 1ª linha (nome)"); assert.equal(r.ambiguo, false);
  assert.equal(atendenteNoDialogo(t, "geilson").achado.t, "Geilson", "maiúscula/minúscula");
  assert.equal(atendenteNoDialogo(t, "Julia").achado.cy, 410);
  // OCR troca 1 letra: "Geilsom" ainda é o Geilson; "Gei" não
  t.linhas[8] = lin("Geilsom", 642, 338); t.linhas[9] = lin("Geilsom", 642, 359);
  assert.equal(atendenteNoDialogo(t, "Geilson").achado.t, "Geilsom");
  assert.equal(atendenteNoDialogo(t, "Gei").achado, null);
  assert.equal(atendenteNoDialogo(t, "Maria").achado, null);
  // o diálogo da quantidade (CANCELAR + CONFIRMAR) continua sendo quantidade
  assert.equal(reconhecer({ linhas: [lin("Quantidade", 600, 200), lin("CANCELAR CONFIRMAR", 650, 590)] }).tela, "quantidade");
});

function pdvComAtendentes(extra = {}) {
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [21, 53], ...extra }));
  pdv.atendentes = ["Geilson", "Julia", "Luyla"];
  return pdv;
}

teste("Atendente: depois do Salvar escolhe o Geilson e o PDV+ salva (Galpão 17/12: antes ficava em dúvida)", async () => {
  const pdv = pdvComAtendentes();
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01, atendente: () => "Geilson" });
  await comTempoReal(() => ex.lancar(tresAguas(21)));
  assert.deepEqual(pdv.salvos, { 21: aguas(3) }); assert.equal(pdv.atendenteUsado, "Geilson"); assert.equal(pdv.tela, "lista");
  assert.ok(ex.ultimaTrilha().some((p) => p.passo === "atendente-ok"));
  // nome lido com 1 letra trocada e 1º clique perdido: escolhe de novo, salva 1 vez só
  const p2 = pdvComAtendentes(); p2.atendenteOcr = { Geilson: "Geilsom" }; p2.atendentePerdeClique = 1;
  const e2 = executorTelaPdv({ ajudante: p2.ajudante(), fator: 0.01, atendente: "Geilson" });
  await comTempoReal(() => e2.lancar(tresAguas(53)));
  assert.deepEqual(p2.salvos, { 53: aguas(3) }); assert.equal(p2.atendenteUsado, "Geilson");
});

teste("Atendente: nome que não está na lista, vazio ou repetido = CANCELAR, sai sem salvar, nada lançado (robô pausa)", async () => {
  for (const [nome, lista, msg] of [["Maria", null, /não achei "Maria" na lista \(Geilson, Julia, Luyla\)/], ["", null, /nenhum está configurado/], ["Julia", ["Geilson", "Julia", "Julia"], /mais de uma vez/]]) {
    const pdv = pdvComAtendentes();
    if (lista) pdv.atendentes = lista;
    const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01, atendente: () => nome });
    const e = await comTempoReal(() => ex.lancar(tresAguas(21)).then(() => null, (x) => x));
    assert.ok(e instanceof ErroRobo, nome); assert.match(e.message, msg); assert.match(e.message, /Nada foi lançado/);
    assert.equal(e.nadaLancado, true); assert.equal(e.pausar, true);
    assert.deepEqual(pdv.salvos, {}); assert.equal(pdv.tela, "lista"); assert.ok(pdv.log.includes("atendente cancelar"));
  }
  // sem usuários no PDV+ (outros clientes): não aparece diálogo e nada muda
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [21] }));
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01, atendente: () => "" });
  await comTempoReal(() => ex.lancar(tresAguas(21)));
  assert.deepEqual(pdv.salvos, { 21: aguas(3) });
});

teste("Atendente: PDV+ largado no diálogo (dúvida de 17/12) = cancela e sai sem salvar antes do próximo lançamento", async () => {
  const pdv = pdvComAtendentes();
  pdv.tela = "atendente"; pdv.numero = 21; pdv.itens = [{ nome: "LIXO NÃO SALVO", qtd: 1 }];
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01, atendente: () => "Geilson" });
  await comTempoReal(() => ex.lancar(tresAguas(53)));
  assert.deepEqual(pdv.salvos, { 53: aguas(3) }, "o lixo da 21 não foi salvo");
  assert.ok(ex.ultimaTrilha().some((p) => p.passo === "recuperando" && /atendente/.test(p.de)));
});

teste("Atendente + manias do Galpão + cliques perdidos (sementes): salva 1 vez na comanda certa ou não salva", async () => {
  let ok = 0;
  for (let s = 1; s <= 40; s++) {
    const pdv = pdvComAtendentes({ semente: s });
    pdv.perdeClique = 0.15;
    const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01, atendente: () => "Geilson" });
    const e = await comTempoReal(() => ex.lancar(tresAguas(21)).then(() => null, (x) => x));
    for (const [k, v] of Object.entries(pdv.salvos)) { assert.equal(k, "21", `semente ${s}`); assert.deepEqual(v, aguas(3), `semente ${s}: salvou 1 vez só`); }
    if (!e) { ok++; assert.equal(pdv.atendenteUsado, "Geilson"); }
    else if (e.nadaLancado) assert.deepEqual(pdv.salvos, {}, `semente ${s}: ${e.message}`);
  }
  assert.ok(ok >= 30, `lançou ${ok}/40`);
});

/* ---------------- comanda 45 (Galpão 17/12): clique de verdade no segundo plano ---------------- */
teste("Comanda 45 (17/12): campo lido '431' NÃO troca para o clique de verdade; no segundo plano ele nunca é usado", async () => {
  // o que aconteceu: "45|" lido "431" → 2ª tentativa com clique REAL → abriu → o robô "aprendeu" o clique real → no
  // segundo plano o quiosque está por cima e pegou os cliques da lupa e da seta → busca não abriu, não saiu (dúvida)
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [43, 45, 431] }));
  pdv.campoTroca = { 5: "3" }; pdv.quiosquePorCima = true;
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  ex.prepararTela("fundo");
  await comTempoReal(() => ex.lancar(tresAguas(45)));
  assert.deepEqual(pdv.salvos, { 45: aguas(3) }); assert.equal(pdv.tela, "lista");
  assert.ok(!pdv.log.some((l) => l.startsWith("clique real no quiosque")), "nenhum clique caiu no quiosque");
  assert.equal(ex.cliqueReal, false, "continua no clique por mensagem");
  assert.ok(!ex.ultimaTrilha().some((p) => p.passo === "modo-clique"));
  // de novo, em sequência (antes o modo errado ficava guardado para os próximos)
  await comTempoReal(() => ex.lancar(tresAguas(43)));
  assert.deepEqual(pdv.salvos, { 45: aguas(3), 43: aguas(3) });
  // com a tela "Aguarde" (clique real permitido) e o mesmo OCR: também não troca sem prova
  const p2 = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [45] })); p2.campoTroca = { 5: "3" };
  const e2 = executorTelaPdv({ ajudante: p2.ajudante(), fator: 0.01 }); e2.prepararTela("aguarde");
  await comTempoReal(() => e2.lancar(tresAguas(45)));
  assert.deepEqual(p2.salvos, { 45: aguas(3) }); assert.equal(e2.cliqueReal, false);
});

teste("Clique por mensagem que não chega: aprende o clique de verdade só quando pode (tela Aguarde) e com prova", async () => {
  // tela Aguarde: campo vazio com mensagem, texto aparece com o clique real → aprende e lança
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [45] })); pdv.msgCliqueNaoChega = true;
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 }); ex.prepararTela("aguarde");
  await comTempoReal(() => ex.lancar(tresAguas(45)));
  assert.deepEqual(pdv.salvos, { 45: aguas(3) }); assert.equal(ex.cliqueReal, true);
  assert.ok(ex.ultimaTrilha().some((p) => p.passo === "modo-clique" && p.para === "real"));
  // segundo plano no mesmo PC: o clique real é bloqueado (cairia no quiosque) → para SEM lançar; o Robo repete na tela Aguarde
  const p2 = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [45] })); p2.msgCliqueNaoChega = true; p2.quiosquePorCima = true;
  const e2 = executorTelaPdv({ ajudante: p2.ajudante(), fator: 0.01 }); e2.prepararTela("fundo");
  const e = await comTempoReal(() => e2.lancar(tresAguas(45)).then(() => null, (x) => x));
  assert.ok(e instanceof ErroRobo && e.nadaLancado, e?.message); assert.deepEqual(p2.salvos, {});
  assert.ok(!p2.log.some((l) => l.startsWith("clique real no quiosque")));
});

/* ---------------- comanda aberta em outro aparelho / dúvida resolvida pelo banco (Galpão 23/12) ---------------- */
// banco "de mentira" que lê o que o PdvFalso gravou (itens novos = gravados depois do "antes")
const conferenciaDoFalso = (pdv) => ({
  async antes(p) { return { itens: (pdv.salvos[p.comanda] || []).slice() }; },
  async depois(p, antes) {
    const novos = (pdv.salvos[p.comanda] || []).slice(antes.itens.length);
    const qtd = (p.bebidas || []).reduce((a, b) => a + b.qtd, 0) + (p.prato ? 1 : 0);
    const ok = novos.length === qtd;
    return { ok, faltam: ok ? [] : [{ codigo: "?", qtd: qtd - novos.length }], novos };
  },
});

/* ---------------- 0.3.8: faixa da balança sempre na tela, sinal, cores da logo ---------------- */
teste("Balança na tela (0.3.8): a barra existe em TODOS os momentos e nunca some ao bipar a comanda", () => {
  const { b, fluxo, fila } = montar();
  let e = pesar(b, fluxo, null, 300);
  assert.equal(e.frase, "Coloque seu prato na balança e aguarde o sinal"); assert.equal(e.detalhe, "ou bipe sua bebida");
  assert.deepEqual([e.pesagem.estado, e.pesagem.progresso], ["livre", 0]);
  e = pesar(b, fluxo, 0.45, 600);
  assert.equal(e.fase, "pesando"); assert.equal(e.frase, "Aguarde o sinal"); assert.equal(e.pesagem.estado, "pesando");
  const antes = e.pesagem.progresso; assert.ok(antes > 0 && antes < 1, String(antes));
  // comanda bipada no meio da pesagem: a faixa continua "pesando" e a frase continua a da pesagem
  e = fluxo.codigo("12");
  assert.equal(e.pesagem.estado, "pesando"); assert.ok(e.pesagem.progresso >= antes); assert.equal(e.frase, "Aguarde o sinal");
  assert.doesNotMatch(e.frase + " " + e.detalhe, /comanda/i, "nada de comanda misturado com a pesagem");
  for (let i = 0; i < 3; i++) { e = pesar(b, fluxo, 0.45, 300); if (e.fase === "pesando") { assert.equal(e.pesagem.estado, "pesando"); assert.doesNotMatch(e.frase, /comanda/i); } }
  e = pesar(b, fluxo, 0.45, 2500);
  // o sinal: peso registrado; a comanda guardada fecha o pedido DEPOIS
  assert.equal(e.fase, "concluido"); assert.equal(fila[0].comanda, 12);
  assert.deepEqual([e.pesagem.estado, e.pesagem.progresso], ["registrado", 1]); assert.equal(e.som.tipo, "sinal");
  assert.equal(e.detalhe, "Retire o prato. Bom apetite!");
  e = pesar(b, fluxo, null, 600);
  assert.equal(e.pesagem.estado, "livre");
});

teste("Balança na tela: retire (sinal) > comanda; prato anterior sem comanda = 'espera'; problema e tara aparecem na faixa", () => {
  const { b, fluxo } = montar();
  let e = pesar(b, fluxo, 0.5, 3500);
  assert.equal(e.fase, "retire"); assert.equal(e.pesagem.estado, "registrado"); assert.equal(e.som.tipo, "sinal");
  const seq = e.som.seq;
  e = pesar(b, fluxo, null, 900);
  assert.equal(e.fase, "comanda"); assert.equal(e.frase, "Bipe sua comanda"); assert.equal(e.pesagem.estado, "livre");
  e = pesar(b, fluxo, 0.7, 1200);                                   // outro prato com o anterior esperando a comanda
  assert.equal(e.pesagem.estado, "espera"); assert.match(e.pesagem.texto, /prato anterior/);
  assert.equal(e.som.seq, seq, "não toca o sinal sem registrar");
  const m = montar();
  m.b.atualizar({ estado: "erro", kg: null, erro: "COM1" }); e = m.fluxo.tick();
  assert.equal(e.pesagem.estado, "problema"); assert.match(e.pesagem.texto, /Balança/);
  const t = montar();
  t.b.atualizar({ estado: "negativo", kg: -0.2 }); e = t.fluxo.tick();
  assert.equal(e.pesagem.estado, "tara");
});

teste("Modo PADARIA (0.3.8): tela e voz falam de pão e produto; nada de prato, bebida ou self-service", async () => {
  const { termosDoModo, MODOS } = await import("../core/termos.js");
  // todos os modos têm todas as frases do restaurante (frase esquecida = undefined na tela)
  for (const [m, t] of Object.entries(MODOS)) for (const k of Object.keys(MODOS.restaurante)) assert.ok(typeof t[k] === "string" && t[k], `${m}.${k}`);
  assert.equal(termosDoModo("xyz"), MODOS.restaurante, "modo desconhecido = restaurante");
  const { b, fluxo, fila, pendentes } = montar({ modo: "padaria" });
  const vistos = [];
  const olhar = (e) => { vistos.push(e.frase, e.detalhe, e.fala?.texto, e.pesagem?.texto, e.termos?.item); return e; };
  let e = olhar(pesar(b, fluxo, null, 300));
  assert.equal(e.frase, "Pese seu pão e aguarde o sinal"); assert.equal(e.detalhe, "ou bipe seu produto"); assert.equal(e.termos.item, "Pão");
  olhar(fluxo.codigo("12"));                                          // comanda antes de tudo
  assert.equal(fluxo.estado().frase, "Primeiro pese o pão"); assert.equal(fluxo.estado().detalhe, "ou bipe o produto. A comanda vem por último.");
  olhar(pesar(b, fluxo, null, 3600));                                // o aviso passa
  e = olhar(pesar(b, fluxo, 0.32, 600)); assert.equal(e.detalhe, "Não toque no pão");
  e = olhar(pesar(b, fluxo, 0.32, 3000)); assert.equal(e.fase, "retire"); assert.equal(e.frase, "Retire o pão");
  assert.equal(e.fala.texto, "Peso registrado. Retire o pão e bipe sua comanda."); assert.equal(e.pesagem.texto, "Peso registrado · retire o pão");
  e = olhar(pesar(b, fluxo, null, 900)); assert.equal(e.frase, "Bipe sua comanda"); assert.equal(e.detalhe, "Mais algum produto? Bipe antes da comanda");
  e = olhar(fluxo.codigo("7894900011517")); assert.equal(e.fala.texto, "Produto adicionado.");
  e = olhar(pesar(b, fluxo, 0.5, 1200)); assert.equal(e.frase, "Pão anterior sem comanda"); assert.match(e.detalhe, /^O pão de 0,320 kg é seu\?/);
  e = olhar(pesar(b, fluxo, null, 900));
  e = olhar(fluxo.codigo("12")); assert.equal(e.frase, "Registrado!"); assert.equal(e.detalhe, "Obrigado! Volte sempre");
  assert.equal(fila.length, 1);
  // pão posto e tirado antes de pesar; pão de volta depois de pesado
  e = olhar(pesar(b, fluxo, 0.4, 600)); e = olhar(pesar(b, fluxo, null, 2500)); vistos.push(fluxo.estado().frase, fluxo.estado().detalhe);
  e = olhar(pesar(b, fluxo, 0.41, 3200)); e = olhar(pesar(b, fluxo, null, 900)); e = olhar(pesar(b, fluxo, 0.41, 2600));
  assert.equal(fluxo.estado().frase, "Este pão já foi pesado");
  // produto de quilo bipado e produto do quilo sem preço
  const m2 = montar({ modo: "padaria" });
  m2.fluxo.catalogo.produtoKg = () => null;
  olhar(pesar(m2.b, m2.fluxo, 0.3, 3200)); vistos.push(m2.fluxo.estado().detalhe);
  assert.match(m2.fluxo.estado().detalhe, /vendido por quilo/);
  const ruim = vistos.filter((x) => x && /prato|bebida|self-service|apetite/i.test(x));
  assert.deepEqual(ruim, [], "texto de restaurante no modo padaria");
  // restaurante continua igual
  const r = montar();
  assert.equal(pesar(r.b, r.fluxo, null, 300).frase, "Coloque seu prato na balança e aguarde o sinal");
});

teste("Cores da logo (0.3.8): acha a cor da marca, ignora o fundo branco do JPG e o tema tem contraste", async () => {
  const { extrairPaleta, placaDaLogo, corSugerida, temaDaCor, contraste, corValida } = await import("../core/cores.js");
  // logo 60x40: fundo BRANCO (JPG), um círculo laranja grande e texto preto pequeno
  const w = 60, h = 40, px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    let c = [255, 255, 255];
    if ((x - 20) ** 2 + (y - 20) ** 2 < 15 ** 2) c = [232, 115, 28];
    else if (x > 40 && x < 56 && y > 16 && y < 24) c = [20, 20, 20];
    px.set([c[0] - (x % 3), c[1], c[2] - (y % 2), 255], i);           // ruído de JPG
  }
  const p = extrairPaleta(px, w, h);
  assert.equal(p.transparente, false); assert.ok(p.fundo && contraste(p.fundo, "#ffffff") < 1.1, p.fundo);
  const sug = corSugerida(p);
  assert.ok(contraste(sug, "#e8731c") < 1.15, `sugeriu ${sug}`);
  assert.ok(!p.cores.some((c) => contraste(c.hex, "#ffffff") < 1.1), "o branco do fundo não vira cor");
  assert.equal(placaDaLogo(p), p.fundo, "logo com fundo próprio ganha um cartão dessa cor");
  // PNG transparente com letras pretas: placa branca para não sumir no fundo escuro
  const t = new Uint8Array(w * h * 4);
  for (let y = 10; y < 30; y++) for (let x = 5; x < 55; x++) t.set([15, 15, 15, 255], (y * w + x) * 4);
  const pt = extrairPaleta(t, w, h);
  assert.equal(pt.transparente, true); assert.equal(pt.escura, true); assert.equal(placaDaLogo(pt), "#ffffff");
  // tema: fundo escuro, destaque legível, letras claras; cor inválida = cores da Aliber (null)
  for (const cor of ["#e8731c", "#c41e3a", "#1b52a4", "#000000", "#ffffff", "#f5c400", "#2e7d32"]) {
    const tm = temaDaCor(cor);
    assert.ok(contraste(tm["--destaque"], tm["--bg"]) >= 4.5, cor);
    assert.ok(contraste(tm["--fg"], tm["--painel"]) >= 7, cor);
    assert.ok(contraste(tm["--mut"], tm["--bg"]) >= 4.5, cor);
  }
  assert.equal(temaDaCor("laranja"), null); assert.equal(corValida("#12ab9z"), false);
});

teste("Marca no serviço (0.3.8): logo gravada com nome pelo conteúdo, vai para o quiosque só depois de salvar", async () => {
  const dir = pasta();
  const srv = new Servico({ pasta: dir, lerCat: async () => ({ produtos: new Map(), comandas: new Set(), lidoEm: Date.now() }) });
  assert.deepEqual(srv.estadoQuiosque().marca, { logo: null, placa: "", boasvindas: "", tema: null });
  const w = 4, h = 4, px = new Uint8Array(w * h * 4).fill(0);
  for (let i = 5; i < 11; i++) px.set([200, 30, 40, 255], i * 4);
  const r = srv.prepararLogo({ png: Buffer.from("png-de-teste"), px, w, h });
  assert.match(r.arquivo, /^logo-[0-9a-f]{10}\.png$/); assert.match(r.dados, /^data:image\/png;base64,/);
  assert.ok(fs.existsSync(path.join(dir, "marca", r.arquivo)));
  assert.equal(srv.estadoQuiosque().marca.logo, null, "escolher não muda o quiosque; só salvar");
  srv.configurar({ marca: { logo: r.arquivo, cor: r.cor, placa: r.placa, boasvindas: "Bem-vindo!" } });
  const m = srv.estadoQuiosque().marca;
  assert.match(m.logo, /^file:.*logo-[0-9a-f]{10}\.png$/); assert.equal(m.boasvindas, "Bem-vindo!"); assert.ok(m.tema["--bg"]);
  assert.equal(srv.logoAtual(), r.dados);
  // outra logo escolhida e salva: a velha sai da pasta
  const r2 = srv.prepararLogo({ png: Buffer.from("outra"), px, w, h });
  srv.configurar({ marca: { logo: r2.arquivo } });
  assert.deepEqual(fs.readdirSync(path.join(dir, "marca")), [r2.arquivo]);
  // nome estranho na config (mexeram no arquivo) não vira caminho
  srv.configurar({ marca: { logo: "../config.json" } });
  assert.equal(srv.estadoQuiosque().marca.logo, null);
  srv.configurar({ marca: { logo: "", cor: "" } });
  assert.equal(srv.estadoQuiosque().marca.tema, null, "sem cor = cores da Aliber");
  srv.parar?.();
});

teste("Recusa do PDV+ (comanda em outro aparelho) em segundo plano NÃO joga a próxima tentativa na tela Aguarde", async () => {
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [45] }));
  pdv.emOutroAparelho = { 45: 1 };
  const f = new Fila(pasta()); f.adicionar(tresAguas(45));
  const robo = new Robo({ fila: f, executor: executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 }), conferencia: conferenciaDoFalso(pdv), modoTela: () => "fundo" });
  await comTempoReal(() => robo.ciclo());
  assert.equal(robo.forcarAguarde, false, "o PDV+ recusou: a tela Aguarde não ajudaria");
  // tecla/clique perdido em segundo plano (erro seguro comum) continua indo para a tela Aguarde na próxima
  const f2 = new Fila(pasta()); f2.adicionar(tresAguas(45));
  const r2 = new Robo({ fila: f2, executor: { nome: "t", usaTela: true, async lancar() { throw new ErroRobo("tecla perdida", { nadaLancado: true }); } }, conferencia: { antes: async () => [], depois: async () => ({ ok: false, faltam: [], novos: [] }) }, modoTela: () => "fundo" });
  await r2.ciclo();
  assert.equal(r2.forcarAguarde, true);
});

teste("Comanda aberta em OUTRO aparelho ao abrir: sai sem salvar, erro seguro (robô não para) e lança quando liberar", async () => {
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [21, 45] }));
  pdv.emOutroAparelho = { 45: 1 };
  const ex = executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 });
  const e = await comTempoReal(() => ex.lancar(tresAguas(45)).then(() => null, (x) => x));
  assert.ok(e instanceof ErroRobo && e.nadaLancado, e?.message); assert.equal(e.pausar, false);
  assert.match(e.message, /aberta em outro aparelho \(o PDV\+ disse: "Esta comanda está sendo utilizada em outro dispositivo\."\)/);
  assert.deepEqual(pdv.salvos, {}); assert.equal(pdv.tela, "lista");
  // na fila: erro seguro, os outros pedidos seguem, e ele entra quando o outro aparelho largar a comanda
  pdv.emOutroAparelho = { 45: 1 };
  const f = new Fila(pasta());
  const id45 = f.adicionar(tresAguas(45)); const id21 = f.adicionar(tresAguas(21));
  const robo = new Robo({ fila: f, executor: executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 }), conferencia: conferenciaDoFalso(pdv) });
  await comTempoReal(() => robo.ciclo());
  assert.equal(f.get(id45).status, "erro"); assert.equal(robo.pausado, null, "não trava o robô");
  await comTempoReal(() => robo.ciclo());
  assert.equal(f.get(id21).status, "conferido", "o próximo pedido seguiu");
  f.repetir(id45); await comTempoReal(() => robo.ciclo());   // (no teste o relógio real não anda os 30 s da repetição)
  assert.equal(f.get(id45).status, "conferido");
  assert.deepEqual(pdv.salvos, { 45: aguas(3), 21: aguas(3) });
});

teste("Aviso ao SALVAR (comanda mexida em outro aparelho): o banco decide — nada gravado = sai sem salvar e repete; gravou = conferido", async () => {
  const ev = [];
  // 1) o PDV+ NÃO gravou e avisou
  const pdv = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [21] }));
  pdv.conflitoAoSalvar = 1;
  const f = new Fila(pasta()); const id = f.adicionar(tresAguas(21));
  const robo = new Robo({ fila: f, executor: executorTelaPdv({ ajudante: pdv.ajudante(), fator: 0.01 }), conferencia: conferenciaDoFalso(pdv), registrar: (e, d) => ev.push([e, d]) });
  await comTempoReal(() => robo.ciclo());
  assert.equal(f.get(id).status, "erro", f.get(id).erro); assert.equal(f.get(id).nadaLancado, true);
  assert.match(f.get(id).erro, /Não foi possível salvar\. A comanda foi alterada em outro dispositivo\..*nada foi gravado/);
  assert.equal(robo.pausado, null, "não trava"); assert.equal(pdv.tela, "lista", "saiu da comanda sem salvar"); assert.deepEqual(pdv.salvos, {});
  assert.ok(ev.some(([e]) => e === "duvida-desfeita"));
  f.repetir(id); await comTempoReal(() => robo.ciclo());
  assert.equal(f.get(id).status, "conferido"); assert.deepEqual(pdv.salvos, { 21: aguas(3) }, "gravou 1 vez só");
  // 2) o PDV+ GRAVOU e mostrou um aviso por cima
  const p2 = galpao(new PdvFalso({ produtos: [...PRODUTOS, AGUA], comandas: [21] }));
  p2.gravaEAvisa = 1;
  const f2 = new Fila(pasta()); const id2 = f2.adicionar(tresAguas(21));
  const r2 = new Robo({ fila: f2, executor: executorTelaPdv({ ajudante: p2.ajudante(), fator: 0.01 }), conferencia: conferenciaDoFalso(p2), registrar: (e, d) => ev.push([e, d]) });
  await comTempoReal(() => r2.ciclo());
  assert.equal(f2.get(id2).status, "conferido"); assert.equal(r2.pausado, null);
  assert.deepEqual(p2.salvos, { 21: aguas(3) }); assert.equal(p2.tela, "lista", "aviso fechado");
  assert.ok(ev.some(([e, d]) => e === "duvida-resolvida" && /sincronizada/.test(d.erro)));
});

teste("Dúvida pelo banco: parte gravada, banco ilegível ou tela que não limpa = continua dúvida e o robô para", async () => {
  const casos = [
    [{ ok: false, faltam: [{ codigo: "1", qtd: 1 }], novos: [{ id: 1 }] }, true],   // só parte
    [{ ok: false, faltam: [{ codigo: "1", qtd: 1 }], novos: [], semLeitura: true }, true],
    [{ ok: false, faltam: [{ codigo: "1", qtd: 1 }], novos: [] }, false],            // nada gravado, mas não sai da comanda
  ];
  for (const [banco, limpa] of casos) {
    const f = new Fila(pasta()); const id = f.adicionar({ ...pedidoTeste });
    const r = new Robo({ fila: f, executor: { async lancar() { throw new ErroRobo("aviso ao salvar", { nadaLancado: false }); }, async limpar() { return limpa; } },
      conferencia: { async antes() { return { itens: [] }; }, async depois() { return banco; } } });
    await r.ciclo();
    assert.equal(f.get(id).status, "duvida", JSON.stringify(banco)); assert.ok(r.pausado);
  }
});

/* ---------------- banco real (só se o backup estiver na máquina) ---------------- */
const BANCO = process.env.BANCO_PDV || "/home/claude/galpao_zip/ext/backup_20261208_202554.db";
teste("Fotos do PDV+ (prod_foto): 1 por produto, só grava o que mudou, apaga as velhas, banco intacto", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const dir = pasta(), arqDb = path.join(dir, "navi_db.db"), fotos = path.join(dir, "fotos");
  const png = (n) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16 + n, n)]);
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 7)]);
  let db = new DatabaseSync(arqDb);
  db.exec(`create table produto (id_produto text, descricao text, preco_venda real, codigo_produto text, data_hora_deletado text);
    create table prod_cod_barras (codigo_barra text, id_produto text, data_hora_deletado text);
    create table prod_foto (id_prod_foto text, data_hora_criado text, data_hora_deletado text, data_hora_ultima_alteracao text, id_produto text, foto blob, principal integer);`);
  const ip = db.prepare("insert into produto values (?, ?, ?, ?, null)");
  ip.run("p1", "COCA-COLA 2L", 19, "72"); ip.run("p2", "FANTA 2L", 17, "73"); ip.run("p3", "SEM FOTO", 5, "74");
  db.prepare("insert into prod_cod_barras values ('7894900011517', 'p1', null)").run();
  const f = db.prepare("insert into prod_foto values (?, '2026-12-01T10:00:00', ?, null, ?, ?, ?)");
  f.run("f1a", null, "p1", png(1), 0);                     // não é a principal
  f.run("f1b", null, "p1", png(2), 1);                     // principal: é esta
  f.run("f2a", "2026-12-02T00:00:00", "p2", png(3), 1);    // apagada no PDV+: não vale
  f.run("f2b", null, "p2", jpg, 0);                        // a que sobrou (JPG)
  db.close();
  fs.mkdirSync(fotos);
  fs.writeFileSync(path.join(fotos, "velha-0123456789.png"), "x");   // foto antiga (nosso padrão de nome): sai
  fs.writeFileSync(path.join(fotos, "leia-me.txt"), "x");            // arquivo que não é nosso: fica
  const antes = fs.statSync(arqDb).mtimeMs;
  const c = await lerCatalogo(arqDb, { pastaFotos: fotos });
  assert.equal(c.fotos, 2); assert.equal(c.erroFotos, null);
  const coca = c.produtos.get("7894900011517"), fanta = c.produtos.get("73");
  assert.match(path.basename(coca.foto), /^f1b-[0-9a-f]{10}\.png$/); assert.deepEqual(fs.readFileSync(coca.foto), png(2));
  assert.match(path.basename(fanta.foto), /^f2b-[0-9a-f]{10}\.jpg$/);
  assert.equal(c.produtos.get("74").foto, undefined);
  assert.deepEqual(fs.readdirSync(fotos).sort(), [path.basename(coca.foto), path.basename(fanta.foto), "leia-me.txt"].sort());
  const ino = fs.statSync(coca.foto).ino;
  const c2 = await lerCatalogo(arqDb, { pastaFotos: fotos });            // a cada 2 min: não regrava nada
  assert.equal(c2.produtos.get("72").foto, coca.foto); assert.equal(fs.statSync(coca.foto).ino, ino);
  assert.equal(fs.statSync(arqDb).mtimeMs, antes, "o banco não pode ser alterado");
  db = new DatabaseSync(arqDb);                                          // trocaram a foto da Coca no PDV+
  db.prepare("update prod_foto set foto = ?, data_hora_ultima_alteracao = '2026-12-09T09:00:00' where id_prod_foto = 'f1b'").run(png(5));
  db.close();
  const c3 = await lerCatalogo(arqDb, { pastaFotos: fotos });
  const nova = c3.produtos.get("72").foto;
  assert.notEqual(nova, coca.foto); assert.ok(!fs.existsSync(coca.foto)); assert.deepEqual(fs.readFileSync(nova), png(5));
  const c4 = await lerCatalogo(arqDb);                                   // sem pasta de fotos: catálogo igual, sem foto
  assert.equal(c4.fotos, 0); assert.equal(c4.produtos.get("72").foto, undefined); assert.equal(c4.totalProdutos, 3);
});

teste("PDV+: catálogo e comandas do backup do Galpão (somente leitura)", async () => {
  if (!fs.existsSync(BANCO)) return console.log("   (pulado: backup não está nesta máquina)");
  const antes = fs.statSync(BANCO).mtimeMs;
  Date.now = DateNowReal;
  try {
    const fotos = path.join(pasta(), "fotos");
    const c = await lerCatalogo(BANCO, { pastaFotos: fotos });
    assert.ok(c.totalProdutos > 100); assert.ok(c.comandas.size > 0);
    // fotos do cadastro (prod_foto): o banco do Galpão tem foto nas bebidas
    const comFoto = [...new Set(c.produtos.values())].filter((p) => p.foto);
    assert.ok(c.fotos > 0 && comFoto.length === c.fotos, `fotos: ${c.fotos}, produtos com foto: ${comFoto.length}`);
    for (const p of comFoto.slice(0, 5)) assert.ok(tipoImagem(fs.readFileSync(p.foto)), p.foto);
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
