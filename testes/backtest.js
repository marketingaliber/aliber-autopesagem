// BACKTEST EM MASSA (pedido do dono, 10/12: "o usuário vai fazer 100% errado o processo, precisamos cercar isso").
//
// Centenas de cenários aleatórios, cada um com uma SEMENTE (o mesmo número repete o mesmo cenário, igualzinho):
//   1) QUIOSQUE: clientes fazendo certo e fazendo errado (comanda primeiro, comanda várias vezes, leitura dupla do
//      leitor, código errado, sai sem bipar, demora, deixa o prato na balança, tira o prato antes do peso, 2º prato
//      antes da comanda, comanda bipada com o peso estabilizando...) com a classe Balanca de verdade imitando a
//      Prix 3 do Galpão (muda com o prato vazio) ou uma balança que manda zero.
//   2) ROBÔ: o PDV+ de mentira com as manias vistas nos PCs (OCR trocando 1 por I, "1" sozinho invisível, cursor
//      lido como 1, busca colada na lupa, busca que fica aberta, "Carregando", tecla/clique que o Flutter perde,
//      outra janela por cima, sobra de bipada no campo, PDV+ começando em outra tela...) com a fila de verdade.
//   3) PONTA A PONTA: o que o quiosque registrou é o que o robô lançou no PDV+, na comanda certa.
// Regras que NUNCA podem quebrar (viram "VIOLAÇÃO"): nada na comanda errada, nada lançado 2 vezes, prato registrado
// nunca some nem vai 2 vezes, leitura dupla não vira 2 bebidas, quiosque não fica travado, PDV+ termina na lista
// sem nada pendurado.
//
//   node testes/backtest.js                       padrão: 1500 quiosque + 300 robô + 100 ponta a ponta
//   node testes/backtest.js --rapido              60 + 40 + 15 (junto com os testes)
//   node testes/backtest.js --robo 1 --semente 77 --ver      repete 1 cenário do robô e mostra o passo a passo
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Balanca } from "../core/balanca.js";
import { Prato, PADRAO_PRATO } from "../core/prato.js";
import { Fluxo, PADRAO_FLUXO } from "../core/fluxo.js";
import { Fila } from "../core/fila.js";
import { Robo, TENTATIVAS_AUTO } from "../core/robo.js";
import { executorTelaPdv } from "../core/telapdv.js";
import { PdvFalso, sorteio } from "./pdvfalso.js";

/* ---------------- parâmetros ---------------- */
const args = process.argv.slice(2);
const num = (n) => { const i = args.indexOf("--" + n); return i < 0 ? null : Number(args[i + 1]); };
const RAPIDO = args.includes("--rapido"), VER = args.includes("--ver");
const algum = ["quiosque", "robo", "ponta"].some((n) => num(n) != null);
const N_Q = num("quiosque") ?? (algum ? 0 : RAPIDO ? 60 : 1500);
const N_R = num("robo") ?? (algum ? 0 : RAPIDO ? 40 : 300);
const N_P = num("ponta") ?? (algum ? 0 : RAPIDO ? 15 : 100);
const SEMENTE = num("semente") ?? 1;

const DateNowReal = Date.now.bind(Date);
const r3 = (v) => Math.round(v * 1000) / 1000;
const pasta = () => fs.mkdtempSync(path.join(os.tmpdir(), "autopesagem-backtest-"));

function dados(semente) {
  const r = sorteio(semente);
  return { r, chance: (p) => r() < p, entre: (a, b) => a + r() * (b - a), int: (a, b) => a + Math.floor(r() * (b - a + 1)), pick: (l) => l[Math.floor(r() * l.length)] };
}

/* ---------------- cardápio (igual ao Galpão: self por quilo pelo NOME, bebidas pelo EAN-13) ---------------- */
const CAT = [
  { codigo: "130", nome: "ALMOÇO DIA DE SEMANA", barras: "20000000000017", preco: 59.9, unidade: "KG", categoria: "Geral", kg: true },
  { codigo: "129", nome: "Água Mineral sem gás - R$5", barras: "7894900530001", preco: 5, unidade: "UN", categoria: "Águas" },
  { codigo: "120", nome: "FANTA 2L - R$17", barras: "7894900031201", preco: 17, unidade: "UN", categoria: "Refrigerantes" },
  { codigo: "121", nome: "COCA-COLA 1L - R$13", barras: "7894900011517", preco: 13, unidade: "UN", categoria: "Refrigerantes" },
  { codigo: "122", nome: "GUARANÁ LATA - R$6", barras: "7891991000833", preco: 6, unidade: "UN", categoria: "Refrigerantes" },
  { codigo: "123", nome: "H2OH LIMÃO - R$7", barras: "7896569405737", preco: 7, unidade: "UN", categoria: "Águas" },
  { codigo: "140", nome: "Coca mini 200ml", barras: "78908901", preco: 4, unidade: "UN", categoria: "Refrigerantes" },   // EAN-8: o quiosque recusa
];
const KG = CAT[0];
const BEBIDAS = CAT.filter((p) => !p.kg && p.barras.length === 13);
const PORBARRAS = new Map(CAT.map((p) => [p.barras, { codigo: p.codigo, nome: p.nome, preco: p.preco, unidade: p.unidade }]));
const PORCODIGO = new Map(CAT.map((p) => [p.codigo, p]));
const COMANDAS = Array.from({ length: 80 }, (_, i) => i + 1);
// códigos errados que o cliente bipa: EAN-8, código interno (= comanda que não existe), etiqueta do self (14),
// 5 dígitos, EAN-13 fora do cadastro, "0", EAN-13 com o verificador errado
const ERRADOS = ["78908901", "130", "20000000000017", "12345", "7891000100103", "0", "7894900530002"];
// números de comanda difíceis para o OCR (traço fino do "1") aparecem mais
const COMANDA_DIFICIL = [1, 1, 11, 10, 21, 31, 41, 71];

/* =========================================================================================================
 * 1) QUIOSQUE
 * ========================================================================================================= */
/**
 * Roteiro de cada cliente: passos em sequência, cada um com um atraso; "tirar" espera o quiosque mostrar
 * "Retire o prato" (como uma pessoa faz) + tempo de reação, com paciência máxima (aí tira assim mesmo).
 */
function roteiro(S, nClientes) {
  const clientes = [];
  for (let k = 0; k < nClientes; k++) {
    const c = { id: k + 1, comanda: S.chance(0.35) ? S.pick(COMANDA_DIFICIL) : S.pick(COMANDAS), prato: S.chance(0.8) ? r3(S.entre(0.08, 1.8)) : null, bebidas: [], erros: [], pratos: [], passos: [] };
    const nb = c.prato ? S.int(0, 2) : S.int(1, 3);
    for (let i = 0; i < nb; i++) c.bebidas.push(S.pick(BEBIDAS).barras);
    const fmt = () => (S.chance(0.7) ? String(c.comanda).padStart(3, "0") : String(c.comanda));   // cartão do piloto: "008"
    const passo = (dt, a) => c.passos.push({ dt: Math.round(dt), ...a });
    const bipar = (dt, codigo, extra = {}) => {
      passo(dt, { tipo: "bipar", codigo, ...extra });
      if (S.chance(0.08)) { passo(S.entre(40, 350), { tipo: "bipar", codigo, dupla: true }); if (!c.erros.includes("leitura-dupla")) c.erros.push("leitura-dupla"); }
    };
    const por = (dt, kg) => { passo(dt, { tipo: "por", kg }); c.pratos.push(kg); };
    const tirar = (dt, { paciencia = S.entre(12000, 25000) } = {}) => passo(dt, { tipo: "tirar", esperarRetire: true, paciencia, reacao: S.entre(400, 2500) });
    if (S.chance(0.12)) { bipar(S.entre(300, 1500), fmt()); c.erros.push("comanda-primeiro"); }
    if (S.chance(0.10)) { bipar(S.entre(300, 1500), S.pick(ERRADOS)); c.erros.push("codigo-errado"); }
    const bebidaAntes = !c.prato || S.chance(0.25);
    if (bebidaAntes) for (const b of c.bebidas) bipar(S.entre(800, 3000), b);
    let jaBipou = false;
    if (c.prato) {
      por(S.entre(500, 2500), c.prato);
      if (S.chance(0.05)) { passo(S.entre(300, 1300), { tipo: "tirar" }); por(S.entre(800, 3000), c.prato); c.pratos.pop(); c.erros.push("tirou-antes-do-peso"); }
      if (S.chance(0.12)) { bipar(S.entre(400, 2200), fmt()); c.erros.push("comanda-no-peso"); }
      if (S.chance(0.05)) {
        // espera o "Retire o prato", bipa a comanda e vai embora deixando o prato (ou a balança não mostrou a saída)
        passo(0, { tipo: "esperar-retire", paciencia: 20000 });
        bipar(S.entre(500, 2000), fmt()); jaBipou = true; c.erros.push("deixou-prato");
        passo(S.entre(22000, 40000), { tipo: "tirar" });
      } else tirar(0);
      if (!jaBipou && S.chance(0.06)) {
        // tira e PÕE DE VOLTA o mesmo prato antes da comanda (comanda 16 do teste do dono, 15/12): é UM prato
        passo(S.entre(800, 3000), { tipo: "por", kg: c.prato });
        passo(S.entre(3800, 6500), { tipo: "tirar" });
        c.erros.push("recolocou-prato");
      }
      if (!jaBipou && S.chance(0.05)) {
        // 2º prato antes da comanda: o quiosque pede a comanda do 1º; o 2º vira outro pedido da mesma comanda
        por(S.entre(1000, 4000), r3(S.entre(0.1, 0.8)));
        bipar(S.entre(1200, 3000), fmt());
        tirar(0);
        c.erros.push("segundo-prato");
      }
      if (!bebidaAntes) for (const b of c.bebidas) bipar(S.entre(800, 3500), b);
    }
    if (S.chance(0.08)) { passo(S.entre(8000, 30000), { tipo: "nada" }); c.erros.push("demorou"); }
    if (!jaBipou) {
      if (S.chance(0.06)) c.erros.push("saiu-sem-bipar");
      else bipar(S.entre(800, 5000), fmt());
    }
    if (S.chance(0.2) && !c.erros.includes("saiu-sem-bipar")) {
      const n = S.int(1, 4);
      for (let i = 0; i < n; i++) bipar(S.entre(300, 3000), fmt(), { repetida: true });
      c.erros.push("comanda-varias-vezes");
    }
    c.depois = S.chance(0.3) ? S.entre(300, 3000) : S.entre(5000, 40000);   // até o próximo cliente chegar
    clientes.push(c);
  }
  return { clientes };
}

/**
 * Roda um cenário do quiosque (relógio de mentira, passos de 100 ms, balança a 10 leituras/s com peso).
 * fila (opcional) = Fila de verdade: os pedidos vão para ela (ponta a ponta).
 */
export function simularQuiosque(semente, { fila = null, espiar = null } = {}) {
  const S = dados(semente);
  const { clientes } = roteiro(S, S.int(1, 5));
  const tipoBalanca = S.chance(0.6) ? "prix3" : "zeros";
  // variação da leitura com o peso parado (tolerância 5 g): Prix 3 do Galpão oscila 1 g (0,456 <-> 0,458)
  const tremida = S.pick([0.001, 0.001, 0.001, 0.001, 0.001, 0.001, 0.002, 0.002, 0.002, 0.003]);
  const BASE = Date.parse("2026-12-10T12:00:00Z");
  let agora = BASE;
  const nowAntes = Date.now;
  Date.now = () => agora;
  const v = [], pedidos = [], pendentes = [], eventos = [];
  try {
    const b = new Balanca();
    b.cfg = { origem: "serial", capacidadeKg: 15 };
    b.proc = {}; b.diag.aberta = true; b.abertaEm = agora - 5000; b.quadrosDesdeAbrir = 0;   // porta aberta, balança muda
    // quadro reconhecido (como o leitor da porta serial faz: conta o quadro e entrega a leitura)
    const quadro = (l) => { b.quadrosDesdeAbrir++; b.atualizar(l); };
    const prato = new Prato(b, { ...PADRAO_PRATO });
    let atual = null, acaoAtual = null, contrib = [], comandaDe = null;
    let naBalanca = null;                 // { kg, desde, cliente, n } prato em cima
    let saindo = null;                    // { kg, quadros } prato acabou de sair (Prix 3 manda 1-2 quadros mudando)
    let nColocacao = 0;
    const regPorColocacao = new Map();
    // 0.3.8: metade das sementes no modo PADARIA (sem gastar sorteio: os cenários continuam os mesmos)
    const modo = semente % 2 ? "padaria" : "restaurante";
    const fluxo = new Fluxo({
      prato, cfg: { ...PADRAO_FLUXO, modo },
      catalogo: { produto: (c) => PORBARRAS.get(String(c)) || null, comanda: (n) => COMANDAS.includes(n), produtoKg: () => ({ codigo: KG.codigo, nome: KG.nome, preco: KG.preco, unidade: "KG" }) },
      enfileirar: (p) => { const id = fila ? fila.adicionar(p) : "F" + (pedidos.length + 1); pedidos.push({ id, ...p, contrib, quem: comandaDe, em: agora }); contrib = []; return id; },
      guardarPendente: (p) => { const id = fila ? fila.guardarPendente(p) : "P" + (pendentes.length + 1); pendentes.push({ id, ...p, contrib, em: agora }); contrib = []; return id; },
      pedidoDaComanda: (n, ms) => {
        if (fila) return fila.ultimoDaComanda(n, ms);
        const p = [...pedidos].reverse().find((x) => x.comanda === n && agora - x.em < ms);
        return p ? { status: "aguardando" } : null;
      },
      registrar: (ev, d) => {
        eventos.push({ t: agora - BASE, ev, d, cliente: atual, n: eventos.length });
        if (ev === "prato") {
          contrib.push({ tipo: "prato", cliente: naBalanca?.cliente, kg: d.liquidoKg, colocacao: naBalanca?.n, alvo: naBalanca?.kg, t: agora - BASE, n: eventos.length - 1 });
          if (naBalanca) regPorColocacao.set(naBalanca.n, (regPorColocacao.get(naBalanca.n) || 0) + 1);
        }
        if (ev === "bebida") contrib.push({ tipo: "bebida", cliente: atual, codigo: d, dupla: !!acaoAtual?.dupla, t: agora - BASE, n: eventos.length - 1 });
        if (ev === "comanda") comandaDe = { numero: d, cliente: atual };
        if (ev === "descartado") contrib = [];
      },
    });
    const travou = { desde: null };
    // quem está agindo agora: cliente ic, passo ip; o próximo passo acontece em `quando`
    let ic = 0, ip = 0, quando = agora + 1500, esperando = null, ultimoEstado = fluxo.estado();
    const acoes = [];
    let fimEm = Infinity;
    for (; agora <= Math.min(fimEm, BASE + 30 * 60000); agora += 100) {
      const devidas = [];
      if (ic < clientes.length && agora >= quando) {
        const c = clientes[ic], p = c.passos[ip];
        if (!p) { ic++; ip = 0; quando = agora + Math.round(c.depois); if (ic >= clientes.length) fimEm = agora + 70000; }
        else if ((p.esperarRetire || p.tipo === "esperar-retire") && !esperando) esperando = { desde: agora, ate: agora + p.paciencia };
        if (p && esperando) {
          // pessoa espera o "Retire o prato" (ou o "Registrado!") e reage; sem paciência, tira assim mesmo
          const viu = ["retire", "concluido"].includes(ultimoEstado.fase) || /^Retire o (prato|pão) da balança$/.test(ultimoEstado.frase);
          if (viu || agora >= esperando.ate) { quando = agora + Math.round(p.reacao || 0); esperando = null; if (p.tipo === "esperar-retire") { ip++; } else { p.esperarRetire = false; p.dt = 0; } }
        } else if (p) { devidas.push({ t: agora - BASE, cliente: c.id, ...p }); ip++; const prox = c.passos[ip]; quando = agora + (prox ? prox.dt : 0); }
      }
      for (const a of devidas) {
        acoes.push(a);
        atual = a.cliente; acaoAtual = a;
        if (a.tipo === "por") { naBalanca = { kg: a.kg, desde: agora, cliente: a.cliente, n: ++nColocacao }; saindo = null; }
        else if (a.tipo === "tirar") { if (naBalanca) saindo = { kg: naBalanca.kg, quadros: S.int(1, 3) }; naBalanca = null; }
        else if (a.tipo === "bipar") {
          const antes = eventos.length;
          fluxo.codigo(a.codigo);
          if (a.dupla && eventos.slice(antes).some((e) => e.ev === "bebida" || e.ev === "comanda"))
            v.push(`leitura dupla do leitor contou de novo (cliente ${a.cliente}, ${a.codigo})`);
        }
        atual = null; acaoAtual = null;
      }
      // quadro da balança
      if (naBalanca) {
        const dt = agora - naBalanca.desde;
        if (dt < 700) quadro(S.chance(0.4) ? { estado: "instavel", kg: null } : { estado: "ok", kg: r3(naBalanca.kg * (1 + (S.r() - 0.5) * 0.1)) });
        else quadro({ estado: "ok", kg: r3(naBalanca.kg + (S.r() - 0.5) * 2 * tremida) });
      } else if (saindo && saindo.quadros > 0) { quadro({ estado: "ok", kg: r3(saindo.kg * (0.05 + 0.45 * S.r() * saindo.quadros / 3)) }); saindo.quadros--; }
      else if (tipoBalanca === "zeros") quadro({ estado: "ok", kg: 0 });
      const e = fluxo.tick();
      ultimoEstado = e;
      if (espiar) espiar(agora - BASE, e, { naBalanca, sit: fluxo.sit, acoes: devidas });
      // 0.3.8 (pedido do dono): a faixa da balança existe SEMPRE; pesando = barra de pesagem (nunca some com comanda)
      if (!e.pesagem) v.push(`faixa da balança sem estado (t=${((agora - BASE) / 1000).toFixed(1)} s)`);
      else if (e.fase === "pesando" && !["pesando", "problema", "tara"].includes(e.pesagem.estado)) v.push(`barra da pesagem sumiu durante a pesagem: ${e.pesagem.estado} (t=${((agora - BASE) / 1000).toFixed(1)} s)`);
      else if (e.fase === "pesando" && /^Comanda \d+ (recebida|registrada)/.test(e.frase)) v.push(`mensagem da comanda misturada com a pesagem: "${e.frase}"`);
      // modo padaria: nenhuma palavra de restaurante na tela nem na voz
      if (modo === "padaria") {
        const txt = [e.frase, e.detalhe, e.fala?.texto, e.pesagem?.texto, e.termos?.item, e.termos?.pesandoNoPedido, e.termos?.mexeu].join(" | ");
        if (/prato|bebida|self-service|apetite/i.test(txt) && !v.some((x) => x.startsWith("padaria:"))) v.push(`padaria: texto de restaurante na tela/voz: "${txt}"`);
      }
      // quiosque parado em "pesando" por muito tempo com a balança vazia = travado
      if (e.fase === "pesando" && !naBalanca) { travou.desde ??= agora; if (agora - travou.desde > 15000) { v.push(`quiosque preso em "pesando" com a balança vazia (t=${((agora - BASE) / 1000).toFixed(1)} s)`); travou.desde = Infinity; } }
      else if (travou.desde !== Infinity) travou.desde = null;
    }
    const fimE = fluxo.estado();

    /* ---------- regras que nunca podem quebrar ---------- */
    const registrados = eventos.filter((x) => x.ev === "prato");
    const pratosSaida = pedidos.filter((p) => p.prato).length + pendentes.filter((p) => p.prato).length;
    if (registrados.length !== pratosSaida) v.push(`prato registrado sumiu ou duplicou: ${registrados.length} registrados, ${pratosSaida} em pedidos/pendentes`);
    for (const [n, q] of regPorColocacao) if (q > 1) v.push(`o mesmo prato (colocação ${n}) foi registrado ${q} vezes`);
    for (const p of [...pedidos, ...pendentes]) {
      for (const c of p.contrib) if (c.tipo === "prato" && Math.abs(c.kg - c.alvo) > 0.0045) v.push(`peso registrado ${c.kg} kg diferente do prato colocado ${c.alvo} kg`);
      for (const bb of p.bebidas || []) {
        const prod = PORCODIGO.get(bb.codigo);
        if (!prod || prod.kg || prod.barras.length !== 13) v.push(`bebida inválida no pedido: ${bb.codigo}`);
      }
      if (p.contrib.some((c) => c.dupla)) v.push(`leitura dupla entrou no pedido ${p.id}`);
      if (!(p.prato || (p.bebidas || []).length)) v.push(`pedido vazio ${p.id}`);
    }
    // itens de outro cliente num pedido: só é "risco conhecido" se o dono ABANDONOU o item (não bipou comanda
    // nenhuma depois dele: saiu sem bipar, ou bipou bebida depois da comanda e foi embora) e o próximo cliente
    // continuou o mesmo pedido. Dono que bipou a comanda dele depois e mesmo assim o item foi parar em outra
    // comanda = VIOLAÇÃO.
    const comandasAceitas = eventos.filter((x) => x.ev === "comanda");
    const abandonado = (c) => !comandasAceitas.some((x) => x.cliente === c.cliente && x.n > c.n);   // ordem dos eventos (mesmo instante não conta)
    const risco = { bebida: 0, prato: 0 };
    for (const p of pedidos) {
      if (!COMANDAS.includes(p.comanda)) v.push(`pedido para comanda que não existe: ${p.comanda}`);
      if (!p.quem) { v.push(`pedido ${p.id} sem quem bipou a comanda`); continue; }
      for (const c of p.contrib.filter((x) => x.cliente !== p.quem.cliente)) {
        if (abandonado(c)) risco[c.tipo]++;
        else v.push(`pedido ${p.id} (comanda ${p.comanda}, bipada pelo cliente ${p.quem.cliente}) levou ${c.tipo} do cliente ${c.cliente}, que bipou a comanda dele depois`);
      }
      if (p.comanda !== p.quem.numero) v.push(`pedido ${p.id} na comanda ${p.comanda}, mas a última comanda bipada foi ${p.quem.numero}`);
    }
    if (fimE.fase !== "inicio" || fimE.prato || (fimE.bebidas || []).length) v.push(`quiosque não voltou ao início: fase ${fimE.fase}, ${fimE.frase}`);

    /* ---------- como cada cliente terminou ---------- */
    const res = { certo: 0, pendente: 0, descartado: 0, outro: 0, detalhes: [] };
    for (const c of clientes) {
      const meus = pedidos.filter((p) => p.contrib.some((x) => x.cliente === c.id));
      const minhasPend = pendentes.filter((p) => p.contrib.some((x) => x.cliente === c.id));
      const kgs = meus.flatMap((p) => p.contrib.filter((x) => x.tipo === "prato" && x.cliente === c.id).map((x) => x.alvo));
      const beb = meus.flatMap((p) => p.contrib.filter((x) => x.tipo === "bebida" && x.cliente === c.id).map((x) => x.codigo));
      const querBeb = c.bebidas.map((bc) => PORBARRAS.get(bc).codigo).sort().join(",");
      const naComanda = meus.every((p) => p.comanda === c.comanda);
      const pratosOk = c.pratos.length ? c.pratos.every((kg) => kgs.includes(kg)) && kgs.length === c.pratos.length : kgs.length === 0;
      if (meus.length && naComanda && pratosOk && beb.sort().join(",") === querBeb) res.certo++;
      else if (minhasPend.length) res.pendente++;
      else if (!meus.length && !c.pratos.length) res.descartado++;
      else { res.outro++; res.detalhes.push(`cliente ${c.id} [${c.erros.join(" ")}] comanda ${c.comanda} pratos ${c.pratos.join("/") || "-"} bebidas ${c.bebidas.length}: pedidos ${meus.map((p) => `${p.comanda}:${p.prato ? p.prato.liquidoKg + "kg" : ""}+${(p.bebidas || []).reduce((t, x) => t + x.qtd, 0)}beb`).join(" ") || "nenhum"}${minhasPend.length ? " pendente" : ""}`); }
    }
    return { v, clientes, pedidos, pendentes, res, risco, eventos, tipoBalanca };
  } finally { Date.now = nowAntes; }
}

/* =========================================================================================================
 * 2) ROBÔ
 * ========================================================================================================= */
function pdvComManias(S, semente, comandas, { leve = false } = {}) {
  const produtos = CAT.map((p) => ({ nome: p.nome, barras: p.barras, kg: !!p.kg, categoria: p.categoria, preco: p.preco }));
  const pdv = new PdvFalso({ produtos, comandas, semente: semente * 7 + 3, tela: S.pick(["lista", "lista", "lista", "inicio", "comanda", "aviso"]) });
  const m = [];
  const liga = (nome, p, fn) => { if (S.chance(p)) { fn(); m.push(nome); } };
  // Galpão (PDV+ 20.5.2/20.6.0): quase sempre
  liga("umComoI", 0.8, () => { pdv.umComoI = true; });
  liga("cursorComoUm", 0.6, () => { pdv.cursorComoUm = true; });
  liga("cursorNoOcr", 0.2, () => { pdv.cursorNoOcr = true; });
  liga("semUmX", 0.8, () => { pdv.semUmX = true; });
  liga("qtdSemTeclado", 0.8, () => { pdv.qtdSemTeclado = true; });
  liga("umSozinhoSome", 0.7, () => { pdv.umSozinhoSome = true; if (S.chance(0.4)) pdv.umVisivelEm = 3; });
  liga("umTituloSome", 0.15, () => { pdv.umTituloSome = true; });
  liga("buscaColada", 0.4, () => { pdv.buscaColada = true; });
  liga("xNaBusca", 0.5, () => { pdv.xNaBusca = true; });
  liga("buscaSomeNaLeitura", 0.25, () => { pdv.buscaSomeNaLeitura = S.int(1, 2); });
  liga("buscaFicaAberta", 0.3, () => { pdv.buscaFicaAberta = true; });
  liga("entrando", 0.3, () => { pdv.entrando = S.int(1, 3); });
  liga("carregando", 0.5, () => { pdv.carregando = S.int(1, 3); });
  liga("desembrulha", 0.2, () => { pdv.desembrulha = true; });
  liga("categoriaErrada", 0.2, () => { pdv.categoria = "Refrigerantes"; });
  liga("sobraNoCampo", 0.15, () => { pdv.campo = S.pick(["7894900530001", "8", "1", "0001", "78949"]); });
  // Galpão 16/12: o número do campo sai como letras ("53|" = "sal") e nada em 3x
  liga("campoIlegivel", 0.25, () => { pdv.campoIlegivel = true; });
  // Galpão 17/12 (comanda 45): o OCR lê OUTRO dígito no campo, sempre igual ("45|" = "431")
  liga("campoTroca", 0.15, () => { pdv.campoTroca = S.pick([{ 5: "3" }, { 8: "3" }, { 6: "5" }, { 4: "1" }]); });
  // Galpão 23/12: a mesma comanda aberta em outro aparelho (base centralizada) — ao abrir, ou ao salvar (não grava e
  // avisa), ou grava e avisa por cima da lista
  liga("emOutroAparelho", 0.12, () => { pdv.emOutroAparelho = Object.fromEntries([...pdv.comandas].map((n) => [n, S.int(1, 2)])); });
  liga("conflitoAoSalvar", 0.12, () => { pdv.conflitoAoSalvar = S.int(1, 2); });
  liga("gravaEAvisa", 0.1, () => { pdv.gravaEAvisa = S.int(1, 2); });
  // lançamento em segundo plano: o quiosque por cima pega o clique de verdade
  liga("quiosquePorCima", 0.6, () => { pdv.quiosquePorCima = true; });
  // Galpão 17/12: o PDV+ pergunta "Selecione o atendente" no Salvar (nome lido com letra trocada às vezes)
  liga("pedeAtendente", 0.3, () => { pdv.atendentes = ["Julia", "Geilson", "Luyla"]; if (S.chance(0.3)) pdv.atendenteOcr = { Geilson: "Geilsom" }; if (S.chance(0.2)) pdv.atendentePerdeClique = 1; });
  if (!leve) {
    liga("perdeTecla", 0.3, () => { pdv.perdeTecla = S.pick([0.01, 0.03, 0.06]); });
    liga("perdeClique", 0.3, () => { pdv.perdeClique = S.pick([0.01, 0.03, 0.06]); });
    liga("janelaPorCima", 0.15, () => { pdv.cobrirAleatorio = S.pick([0.02, 0.05]); });
    liga("semInput", 0.05, () => { pdv.semInput = true; });
    liga("msgDobra", 0.05, () => { pdv.msgDobra = true; });
    liga("enterDobra", 0.05, () => { pdv.enterDobra = 0.08; });
    liga("semTotal", 0.1, () => { pdv.semTotal = true; });
  }
  if (pdv.tela === "comanda") {
    // bipada que caiu no PDV+ e abriu uma comanda (com lixo não salvo)
    pdv.numero = S.pick(comandas); pdv.itens = [{ nome: "LIXO NÃO SALVO", qtd: 1 }]; pdv.busca = { aberta: true, texto: "008" }; pdv.foco = "busca";
    m.push("comandaAberta");
  } else if (pdv.tela === "aviso") { pdv.tela = "lista"; pdv.aviso("Comanda não encontrada."); m.push("avisoAberto"); }
  else if (pdv.tela === "inicio") m.push("telaInicial");
  // outra janela por cima em leituras sorteadas (o OCR da janela não vê, mas a foto da tela veria)
  const aj = pdv.ajudante(); const cmd0 = aj.cmd;
  aj.cmd = async (c) => { if (c.cmd === "ocr" && pdv.cobrirAleatorio && pdv.rng() < pdv.cobrirAleatorio) pdv.coberto = 1; return cmd0(c); };
  return { pdv, aj, manias: m };
}

/** Conferência "no banco" do PDV+ de mentira: os itens salvos na comanda (por nome) depois do lançamento. */
function conferenciaFalsa(pdv) {
  const esperadoDe = (pedido) => {
    const l = [];
    if (pedido.prato) l.push(`${PORCODIGO.get(pedido.prato.codigo)?.nome || pedido.prato.nome}|${r3(pedido.prato.liquidoKg)}`);
    for (const b of pedido.bebidas || []) for (let i = 0; i < b.qtd; i++) l.push(`${PORCODIGO.get(b.codigo)?.nome || b.nome}|1`);
    return l.sort();
  };
  return {
    async antes(pedido) { return { itens: (pdv.salvos[pedido.comanda] || []).map((x, i) => ({ id: i, ...x })) }; },
    async depois(pedido, antes) {
      const novos = (pdv.salvos[pedido.comanda] || []).slice(antes.itens.length).map((x) => `${x.nome}|${r3(x.qtd)}`).sort();
      const esp = esperadoDe(pedido);
      const ok = novos.join(";") === esp.join(";");
      return { ok, faltam: ok ? [] : [{ codigo: `esperado ${esp.join(",")} / veio ${novos.join(",")}`, qtd: 0 }], novos };
    },
    esperadoDe,
  };
}

/** Roda a fila inteira com o robô de verdade (executor da tela) até não ter mais o que fazer. */
async function rodarFila({ fila, pdv, aj, registrar = () => {} }) {
  let deslocamento = 0;
  const nowAntes = Date.now;
  Date.now = () => DateNowReal() + deslocamento;
  const conf = conferenciaFalsa(pdv);
  const ex = executorTelaPdv({ ajudante: aj, fator: 0.01, registrar, atendente: () => "Geilson" });
  // segundo plano como no Servico.modoDurante: só com clique por mensagem e sem "forçar Aguarde"; o quiosque por cima
  // pega o clique de verdade (pdv.quiosquePorCima) só enquanto o lançamento está em segundo plano
  const vidro = { ligar: (m) => { pdv.fundoAgora = m === "fundo"; }, desligar: () => { pdv.fundoAgora = false; }, porCima() {} };
  const robo = new Robo({ fila, executor: ex, conferencia: conf, registrar, vidro,
    modoTela: () => (pdv.quiosquePorCima && !robo.forcarAguarde && !ex.cliqueReal ? "fundo" : "aguarde") });
  const trilhas = new Map();
  const lancar0 = ex.lancar.bind(ex);
  ex.lancar = async (pedido) => { try { return await lancar0(pedido); } finally { trilhas.set(pedido.id, [...(trilhas.get(pedido.id) || []), ex.ultimaTrilha()]); } };
  try {
    for (let volta = 0; volta < 400; volta++) {
      await robo.ciclo();
      if (robo.pausado) {
        if (robo.retomaEm) { deslocamento += robo.retomaEm - Date.now() + 10; continue; }
        break;                                                    // dúvida: só o atendente
      }
      if (fila.proximo()) continue;
      const repetir = fila.itens.filter((i) => i.status === "erro" && i.nadaLancado && i.tentativas < TENTATIVAS_AUTO);
      if (!repetir.length) break;
      deslocamento += 6 * 60000;                                  // pula o tempo até a próxima tentativa
    }
  } finally { Date.now = nowAntes; }
  return { robo, conf, trilhas };
}

/** Itens salvos no PDV+ por comanda batem com os pedidos conferidos? (nada a mais, nada a menos, nada fora) */
function conferirPdv(fila, pdv, conf, { robo = null, rodou = true } = {}) {
  const v = [];
  // dúvida = o robô PARA e deixa o PDV+ como está para o atendente conferir (é o jeito seguro): não é violação
  const parouEmDuvida = fila.itens.some((x) => x.status === "duvida") && robo?.pausado && !robo.retomaEm;
  const porComanda = new Map();
  for (const i of fila.itens.filter((x) => x.status === "conferido")) porComanda.set(i.comanda, [...(porComanda.get(i.comanda) || []), ...conf.esperadoDe(i)]);
  const duvidas = new Set(fila.itens.filter((x) => x.status === "duvida").map((x) => x.comanda));
  // comanda 45 (17/12): clique de verdade com o quiosque por cima (segundo plano) cai no quiosque — nunca pode
  const noQuiosque = pdv.log.filter((l) => l.startsWith("clique real no quiosque")).length;
  if (noQuiosque) v.push(`${noQuiosque} clique(s) de verdade caíram no quiosque (segundo plano)`);
  const todas = new Set([...porComanda.keys(), ...Object.keys(pdv.salvos).map(Number)]);
  for (const c of todas) {
    const salvo = (pdv.salvos[c] || []).map((x) => `${x.nome}|${r3(x.qtd)}`).sort().join(";");
    const esperado = (porComanda.get(c) || []).sort().join(";");
    if (salvo !== esperado && !duvidas.has(c)) v.push(`comanda ${c}: PDV+ tem [${salvo}] e os pedidos conferidos somam [${esperado}]`);
  }
  // o robô nunca mexeu no PDV+ (nenhum pedido chegou a ele): o lixo de antes não é dele
  const robôMexeu = fila.itens.some((x) => (x.tentativas || 0) > 0);
  if (pdv.itens.length && !parouEmDuvida && robôMexeu) v.push(`PDV+ ficou com itens NÃO salvos na tela: ${pdv.itens.map((x) => x.nome).join(", ")}`);
  if (!["lista", "inicio"].includes(pdv.tela) && !parouEmDuvida && rodou) v.push(`PDV+ terminou na tela "${pdv.tela}"${pdv.numero ? " " + pdv.numero : ""}`);
  return v;
}

export async function simularRobo(semente, { leve = false } = {}) {
  const S = dados(semente * 31 + 7);
  const existentes = COMANDAS.filter(() => S.chance(0.9));
  for (const n of [1, 11, 10]) if (!existentes.includes(n)) existentes.push(n);
  const { pdv, aj, manias } = pdvComManias(S, semente, existentes, { leve });
  const fila = new Fila(pasta());
  const esperado = new Map();   // id -> "deve dar certo"?
  const n = S.int(1, 4);
  for (let k = 0; k < n; k++) {
    const comanda = S.chance(0.05) ? 99 : S.chance(0.5) ? S.pick(COMANDA_DIFICIL) : S.pick(existentes);
    const kg = r3(S.entre(0.08, 1.9));
    const prato = S.chance(0.65) ? { codigo: KG.codigo, nome: KG.nome, liquidoKg: kg, precoKg: KG.preco, valor: Math.round(kg * KG.preco * 100) / 100 } : null;
    const bebidas = [];
    for (let i = S.int(prato ? 0 : 1, 3); i > 0; i--) {
      const p = S.chance(0.04) ? { codigo: "999", nome: "SUCO QUE NÃO EXISTE", barras: "7891000100103" } : S.pick(BEBIDAS);
      const ja = bebidas.find((b) => b.codigo === p.codigo);
      if (ja) ja.qtd++; else bebidas.push({ codigo: p.codigo, nome: p.nome, preco: p.preco || 1, qtd: 1, lido: p.barras });
    }
    const id = fila.adicionar({ comanda, prato, bebidas });
    const possivel = existentes.includes(comanda) && bebidas.every((b) => PORCODIGO.has(b.codigo)) && !pdv.semInput;
    esperado.set(id, possivel);
  }
  const { robo, conf, trilhas } = await rodarFila({ fila, pdv, aj });
  const v = conferirPdv(fila, pdv, conf, { robo });
  const res = { conferido: 0, erro: 0, duvida: 0, outro: 0, falhasEsperadas: 0, falhasRuins: [], tentativas: 0 };
  for (const i of fila.itens) {
    res.tentativas += i.tentativas || 0;
    if (i.status === "conferido") { res.conferido++; if (!esperado.get(i.id)) v.push(`pedido impossível (comanda ${i.comanda}) deu "conferido"`); }
    else if (!esperado.get(i.id)) { res.falhasEsperadas++; if (i.status === "duvida") res.duvida++; }
    else {
      res[i.status in res ? i.status : "outro"]++;
      res.falhasRuins.push({ comanda: i.comanda, status: i.status, erro: i.erro, tentativas: i.tentativas, trilha: (trilhas.get(i.id) || []).at(-1) });
    }
  }
  return { v, res, manias, robo, pdv, fila };
}

/* =========================================================================================================
 * 3) PONTA A PONTA: quiosque -> fila -> robô -> PDV+
 * ========================================================================================================= */
export async function simularPonta(semente) {
  const fila = new Fila(pasta());
  const q = simularQuiosque(semente, { fila });
  const S = dados(semente * 13 + 5);
  const { pdv, aj, manias } = pdvComManias(S, semente, COMANDAS, { leve: true });
  // pendentes: o atendente informa a comanda do cliente no painel (como no dia a dia)
  for (const p of fila.itens.filter((i) => i.status === "pendente")) {
    const dono = q.clientes.find((c) => (q.pendentes.find((x) => x.id === p.id)?.contrib || []).some((x) => x.cliente === c.id));
    if (dono) fila.resolverPendente(p.id, dono.comanda);
  }
  const rodou = fila.itens.some((i) => i.status !== "descartado" && i.status !== "pendente");
  const { conf, robo } = await rodarFila({ fila, pdv, aj });
  const v = [...q.v.map((x) => "quiosque: " + x), ...conferirPdv(fila, pdv, conf, { robo, rodou })];
  // o que cada cliente pediu no quiosque está na comanda dele no PDV+
  const ruins = fila.itens.filter((i) => !["conferido", "descartado"].includes(i.status));
  for (const i of ruins) v.push(`pedido da comanda ${i.comanda} terminou "${i.status}": ${i.erro || ""}`);
  return { v, q, manias, fila, pdv };
}

/* =========================================================================================================
 * execução (só quando rodado direto: os testes podem importar as funções)
 * ========================================================================================================= */
const PRINCIPAL = process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]));
if (PRINCIPAL) await principal();

async function principal() {
const t0 = DateNowReal();
const violacoes = [];
const conta = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };

if (N_Q) {
  const tot = { certo: 0, pendente: 0, descartado: 0, outro: 0, clientes: 0, pedidos: 0, riscoBebida: 0, riscoPrato: 0 };
  const erros = {}, outros = [], porBalanca = {};
  for (let k = 0; k < N_Q; k++) {
    const s = SEMENTE + k;
    const r = simularQuiosque(s);
    for (const x of r.v) violacoes.push(`[quiosque semente ${s}] ${x}`);
    for (const c of r.clientes) { tot.clientes++; for (const e of c.erros) conta(erros, e); }
    for (const kk of ["certo", "pendente", "descartado", "outro"]) tot[kk] += r.res[kk];
    tot.pedidos += r.pedidos.length; tot.riscoBebida += r.risco.bebida; tot.riscoPrato += r.risco.prato;
    conta(porBalanca, r.tipoBalanca);
    for (const d of r.res.detalhes) outros.push(`semente ${s}: ${d}`);
    if (VER) console.log(JSON.stringify(r.eventos.map((e) => [e.t, e.ev, e.d, e.cliente])));
  }
  console.log(`\nQUIOSQUE: ${N_Q} cenários, ${tot.clientes} clientes (balança: ${Object.entries(porBalanca).map(([k, n]) => `${k} ${n}`).join(", ")}), ${tot.pedidos} pedidos`);
  console.log(`  erros de cliente simulados: ${Object.entries(erros).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ")}`);
  console.log(`  pedido certo na comanda certa: ${tot.certo} (${(100 * tot.certo / tot.clientes).toFixed(1)}%) | prato pendente p/ atendente: ${tot.pendente} | bebidas descartadas (saiu sem bipar): ${tot.descartado} | outro: ${tot.outro}`);
  if (tot.riscoBebida || tot.riscoPrato) console.log(`  item ABANDONADO (dono foi embora sem bipar a comanda depois dele) que foi para o pedido do cliente seguinte: ${tot.riscoPrato} prato(s), ${tot.riscoBebida} bebida(s)`);
  for (const o of outros.slice(0, VER ? 999 : 12)) console.log("   outro: " + o);
}

if (N_R) {
  const tot = { conferido: 0, erro: 0, duvida: 0, outro: 0, falhasEsperadas: 0, tentativas: 0, pedidos: 0 };
  const manias = {}, falhaPorMania = {}, ruins = [];
  for (let k = 0; k < N_R; k++) {
    const s = SEMENTE + k;
    const r = await simularRobo(s);
    for (const x of r.v) violacoes.push(`[robô semente ${s} | ${r.manias.join(",")}] ${x}`);
    for (const kk of Object.keys(tot)) if (kk in r.res) tot[kk] += r.res[kk];
    tot.pedidos += r.fila.itens.length;
    for (const m of r.manias) conta(manias, m);
    for (const f of r.res.falhasRuins) { ruins.push({ s, manias: r.manias, ...f }); for (const m of r.manias) conta(falhaPorMania, m); }
  }
  const possiveis = tot.pedidos - tot.falhasEsperadas;
  console.log(`\nROBÔ: ${N_R} cenários, ${tot.pedidos} pedidos (${tot.falhasEsperadas} impossíveis de propósito: comanda/produto que não existe ou SendInput bloqueado)`);
  console.log(`  lançados e conferidos: ${tot.conferido} de ${possiveis} possíveis (${(100 * tot.conferido / Math.max(1, possiveis)).toFixed(1)}%) | erro: ${tot.erro} | dúvida: ${tot.duvida} | tentativas no total: ${tot.tentativas}`);
  console.log(`  manias sorteadas: ${Object.entries(manias).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ")}`);
  if (ruins.length) {
    console.log(`  falhas em pedidos possíveis por mania presente: ${Object.entries(falhaPorMania).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ")}`);
    for (const f of ruins.slice(0, VER ? 999 : 10)) {
      console.log(`   semente ${f.s} comanda ${f.comanda} ${f.status} (${f.tentativas}x): ${f.erro} [${f.manias.join(",")}]`);
      if (VER && f.trilha) for (const p of f.trilha) console.log("      " + JSON.stringify(p).slice(0, 220));
    }
  }
}

if (N_P) {
  let ok = 0, pedidos = 0;
  for (let k = 0; k < N_P; k++) {
    const s = SEMENTE + k;
    const r = await simularPonta(s);
    pedidos += r.fila.itens.length;
    if (!r.v.length) ok++;
    for (const x of r.v) violacoes.push(`[ponta a ponta semente ${s} | ${r.manias.join(",")}] ${x}`);
  }
  console.log(`\nPONTA A PONTA: ${N_P} cenários, ${pedidos} pedidos do quiosque ao PDV+ — ${ok} cenários perfeitos`);
}

console.log(`\n${violacoes.length ? "VIOLAÇÕES: " + violacoes.length : "Nenhuma violação"} (${((DateNowReal() - t0) / 1000).toFixed(1)} s)`);
for (const x of violacoes.slice(0, 40)) console.log("  ✗ " + x);
process.exit(violacoes.length ? 1 : 0);
}
