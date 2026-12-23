// ROBÔ — pega os pedidos da fila, um por vez, lança no PDV+ e confere no banco que entrou.
//
// O lançamento é sempre feito PELA TELA do PDV+ (regra do fornecedor: nunca gravar no banco). Quem
// sabe operar a tela é o "executor":
//   - simulacao: não toca no PDV+; serve para testar o quiosque e a fila;
//   - pdv:       robô na tela "Comandas" do PDV+ (receita montada com o acesso ao computador do cliente).
//
// Segurança (mesma ideia do Aliber Faturador):
//   - antes de lançar, lê no banco o que já existe na comanda (e se ela está em fechamento no caixa);
//   - depois, espera aparecerem no banco os itens novos certos (produto e quantidade) na comanda certa;
//   - o executor diz se parou ANTES de lançar qualquer coisa (nadaLancado): aí é seguro tentar de novo
//     sozinho (até 3 vezes); se parou no meio, o pedido vira "dúvida" e só o atendente decide repetir.
import { itensDaComanda } from "./pdv.js";

export class ErroRobo extends Error {
  // causa: "pdv" = o PDV+ recusou (comanda aberta em outro aparelho, aviso ao salvar): não tem nada a ver com tecla
  // ou clique perdido, então a próxima tentativa NÃO precisa da tela "Aguarde" (0.3.8)
  constructor(msg, { nadaLancado = false, pausar = false, causa = null } = {}) { super(msg); this.nadaLancado = nadaLancado; this.pausar = pausar; this.causa = causa; }
}

// Erro "seguro" (nada lançado) volta para a fila sozinho: 30 s, 30 s, 2 min e 5 min depois (5 tentativas em ~8 min;
// antes eram 3 em 1 min e o robô "parava" com qualquer soluço do PDV+). Depois disso só o atendente.
export const ESPERAS_REPETIR_MS = [30000, 30000, 120000, 300000];
export const TENTATIVAS_AUTO = ESPERAS_REPETIR_MS.length + 1;
// pausa por problema no computador (PDV+ fechado, em outra tela, como administrador...) com nada lançado: o robô
// olha de novo sozinho depois desse tempo (antes ficava parado até alguém liberar no painel)
export const RETOMAR_SOZINHO_MS = 60000;

/** O que deve aparecer na comanda: [{ codigo, qtd }] (bebidas iguais somadas). */
export function esperado(pedido) {
  const m = new Map();
  if (pedido.prato) m.set(pedido.prato.codigo, (m.get(pedido.prato.codigo) || 0) + pedido.prato.liquidoKg);
  for (const b of pedido.bebidas || []) m.set(b.codigo, (m.get(b.codigo) || 0) + b.qtd);
  return [...m].map(([codigo, qtd]) => ({ codigo, qtd: Math.round(qtd * 1000) / 1000 }));
}

/** Os itens novos (que não estavam antes) batem com o esperado? */
export function confere(antes, depois, pedido) {
  const velhos = new Set((antes.itens || []).map((i) => i.id));
  const novos = (depois.itens || []).filter((i) => !velhos.has(i.id) && !i.cancelado);
  const soma = new Map();
  for (const i of novos) soma.set(i.codigo, (soma.get(i.codigo) || 0) + i.qtd);
  const faltam = esperado(pedido).filter((e) => Math.abs((soma.get(e.codigo) || 0) - e.qtd) > 0.0015);
  return { ok: faltam.length === 0, faltam, novos };
}

/** Conferência pelo banco do PDV+. `ler` pode ser trocado nos testes. */
// Depois de salvar: primeira olhada no banco em 0,3 s (antes esperava 1,5 s), depois a cada 0,7 s até 20 s.
export function conferenciaPdv(pastaPdv, { ler = itensDaComanda, tempoLimiteMs = 20000, intervaloMs = 700, primeiraMs = 300 } = {}) {
  return {
    async antes(pedido) {
      const r = await ler(pastaPdv(), pedido.comanda);
      if (r.emFechamento) throw new ErroRobo(`A comanda ${pedido.comanda} está em fechamento no caixa. O pedido espera.`, { nadaLancado: true });
      return r;
    },
    async depois(pedido, antes, { limiteMs = tempoLimiteMs } = {}) {
      const fim = Date.now() + limiteMs;
      let ult = null, espera = primeiraMs;
      while (Date.now() < fim) {
        await new Promise((r) => setTimeout(r, espera));
        espera = intervaloMs;
        try { ult = confere(antes, await ler(pastaPdv(), pedido.comanda), pedido); if (ult.ok) return ult; } catch {}
      }
      // semLeitura: o banco não pôde ser lido nenhuma vez — NUNCA concluir daí que "nada foi gravado"
      return ult || { ok: false, faltam: esperado(pedido), novos: [], semLeitura: true };
    },
  };
}

export const conferenciaSimulada = { async antes() { return { itens: [] }; }, async depois() { return { ok: true, faltam: [], novos: [] }; } };

// Dúvida (o robô parou depois de começar a mexer na comanda): o BANCO decide antes de travar tudo. Espera até
// esse tempo o item aparecer; se nada aparecer, nada foi gravado.
export const CONFERIR_DUVIDA_MS = 6000;

export class Robo {
  constructor({ fila, executor, conferencia, registrar = () => {}, intervaloMs = 300, vidro = null, podeUsarTela = () => true, motivoOcupado = () => null, modoTela = () => "aguarde", bloqueado = () => null }) {
    // bloqueado: o PDV+ está sendo usado por outra coisa do programa (teste das comandas) — nem o "Lançar agora" passa
    Object.assign(this, { fila, executor, conferencia, registrar, intervaloMs, vidro, podeUsarTela, motivoOcupado, modoTela, bloqueado });
    // 0.3.2: lançamento "em segundo plano" (quiosque funcionando por cima) que falhou sem lançar nada = a próxima
    // tentativa usa a tela "Aguarde" (jeito antigo, com o quiosque parado), por garantia
    this.forcarAguarde = false;
    this.forcar = null; this.esperaDesde = 0; this.motivoEspera = null;
    this.ocupado = false; this.pausado = null; this.timer = null; this.atual = null; this.ultimoErro = null; this.esperandoQuiosque = false;
    this.progresso = null;   // { fracao 0..1, texto } enquanto lança (barrinha do quiosque)
    this.ultimo = null;      // { ok, comanda, texto, em } do último lançamento
  }

  iniciar() { if (!this.timer) this.timer = setInterval(() => this.ciclo().catch((e) => this.registrar("robo-erro", e.message)), this.intervaloMs); }
  parar() { clearInterval(this.timer); this.timer = null; }
  /** sozinhoEmMs: pausa "segura" (nada lançado) que se desfaz sozinha; sem isso só o atendente libera. */
  pausar(motivo, { sozinhoEmMs = 0 } = {}) { this.pausado = motivo || "Pausado pelo atendente"; this.retomaEm = sozinhoEmMs > 0 ? Date.now() + sozinhoEmMs : 0; }
  retomar() { this.pausado = null; this.retomaEm = 0; }
  trocar({ executor, conferencia }) { if (executor) this.executor = executor; if (conferencia) this.conferencia = conferencia; }

  estado() {
    const retomaEmS = this.pausado && this.retomaEm ? Math.max(0, Math.ceil((this.retomaEm - Date.now()) / 1000)) : null;
    return { ocupado: this.ocupado, pausado: this.pausado, retomaEmS, atual: this.atual, ultimoErro: this.ultimoErro, modo: this.executor?.nome || "?", esperandoQuiosque: this.esperandoQuiosque, motivoEspera: this.esperandoQuiosque ? this.motivoEspera : null, progresso: this.progresso, ultimo: this.ultimo };
  }

  /** Atendente mandou lançar agora (ignora a espera pelo quiosque livre, só para este pedido). */
  lancarAgora(id) { this.forcar = id; this.retomar(); }

  /** Pedidos com erro "seguro" voltam para a fila sozinhos, até 3 tentativas. */
  reagendar() {
    const agora = Date.now();
    for (const i of this.fila.itens) {
      const espera = ESPERAS_REPETIR_MS[Math.min(ESPERAS_REPETIR_MS.length - 1, Math.max(0, (i.tentativas || 1) - 1))];
      if (i.status === "erro" && i.nadaLancado && i.tentativas < TENTATIVAS_AUTO && agora - Date.parse(i.atualizadoEm) > espera) {
        this.fila.marcar(i.id, "aguardando", { erro: null, ultimoErro: i.erro });
      }
    }
  }

  async ciclo() {
    if (this.pausado && this.retomaEm && Date.now() >= this.retomaEm) { this.registrar("robo-retomou", { motivo: this.pausado }); this.retomar(); }
    if (this.ocupado || this.pausado) return;
    this.reagendar();
    const bloq = this.bloqueado();
    if (bloq) { this.esperandoQuiosque = !!this.fila.proximo(); this.motivoEspera = bloq; return; }
    const forcado = this.forcar ? this.fila.get(this.forcar) : null;
    const item = forcado && forcado.status === "aguardando" ? forcado : this.fila.proximo();
    if (!item) { this.esperandoQuiosque = false; return; }
    // robô que usa a tela do PDV+ só trabalha com o quiosque livre (ninguém pesando ou bipando)
    this.esperandoQuiosque = !!(this.executor.usaTela && item !== forcado && !this.podeUsarTela());
    if (this.esperandoQuiosque) {
      this.motivoEspera = this.motivoOcupado();
      if (!this.esperaDesde) this.esperaDesde = Date.now();
      if (Date.now() - this.esperaDesde > 60000 && (!this.ultimoRegistroEspera || Date.now() - this.ultimoRegistroEspera > 60000)) {
        this.ultimoRegistroEspera = Date.now();
        this.registrar("robo-esperando", { motivo: this.motivoEspera, desde: new Date(this.esperaDesde).toISOString() });
      }
      return;
    }
    this.esperaDesde = 0;
    if (item === forcado) this.forcar = null;
    this.ocupado = true; this.atual = item.id;
    try { await this.processar(item); } finally { this.ocupado = false; this.atual = null; }
  }

  async processar(item) {
    this.progresso = { fracao: 0.02, texto: `Comanda ${item.comanda}: lendo a comanda no PDV+` };
    if (this.executor) this.executor.aoProgresso = (p) => { this.progresso = { fracao: p.fracao, texto: `Comanda ${item.comanda}: ${p.texto}` }; };
    try { await this.processarItem(item); }
    finally { this.progresso = null; if (this.executor) this.executor.aoProgresso = null; }
  }

  async processarItem(item) {
    const inicio = Date.now();
    this.fila.marcar(item.id, "lancando", { tentativas: (item.tentativas || 0) + 1, erro: null });
    let antes;
    try {
      antes = await this.conferencia.antes(item);
    } catch (e) {
      // não conseguiu ler o banco ou a comanda está fechando: nada foi feito no PDV+
      this.fila.marcar(item.id, "erro", { erro: e.message, ultimoErro: e.message, nadaLancado: true });
      this.ultimoErro = e.message;
      this.ultimo = { ok: false, comanda: item.comanda, texto: `Comanda ${item.comanda}: ${e.message}`, em: Date.now() };
      return;
    }
    let modo = null;
    try {
      // MODO VIDRO: durante o lançamento o teclado do robô vai para o PDV+ por baixo do quiosque. "fundo" = o
      // quiosque continua funcionando (o cliente nem espera); "aguarde" = tela "Aguarde um instante" (jeito antigo)
      modo = this.executor.usaTela ? this.modoTela() : null;
      if (modo) this.registrar("robo-modo", { comanda: item.comanda, modo });
      this.executor.prepararTela?.(modo);
      if (this.vidro && this.executor.usaTela) this.vidro.ligar(modo);
      try { await this.executor.lancar(item); } finally { if (this.vidro && this.executor.usaTela) this.vidro.desligar(modo); }
      if (modo === "aguarde") this.forcarAguarde = false;
    } catch (e0) {
      let e = e0;
      // DÚVIDA: antes de travar o robô, o banco do PDV+ diz o que aconteceu (Galpão 23/12: aviso do PDV+ com a mesma
      // comanda aberta em outro aparelho, robô travado). Gravou tudo = conferido. Não gravou NADA (e o banco foi
      // lido) = sai da comanda sem salvar e vira erro seguro (tenta de novo sozinho). Gravou só uma parte, banco
      // ilegível ou não consegue sair da comanda = dúvida, como antes.
      if (!(e instanceof ErroRobo && e.nadaLancado)) {
        const r = await this.resolverDuvida(item, antes, e, modo);
        if (r === "conferido") return;
        if (r) e = r;
      }
      const seguro = e instanceof ErroRobo && e.nadaLancado;
      // falhou em segundo plano sem lançar: a próxima tentativa usa a tela "Aguarde" (tecla/clique perdido). Recusa do
      // próprio PDV+ (comanda em outro aparelho) não: a tela Aguarde só cobriria o quiosque sem ajudar em nada
      if (seguro && modo === "fundo" && e.causa !== "pdv") this.forcarAguarde = true;
      // passo a passo do que o robô viu e a foto da tela do PDV+ (para o relatório do suporte)
      const diagnostico = e.trilha || e.foto ? { trilha: (e.trilha || []).slice(-60), foto: e.foto || null, em: new Date(Date.now()).toISOString() } : undefined;
      this.fila.marcar(item.id, seguro ? "erro" : "duvida", { erro: e.message, ultimoErro: e.message, nadaLancado: seguro, ...(diagnostico ? { diagnostico } : {}) });
      this.ultimoErro = e.message;
      this.ultimo = { ok: false, comanda: item.comanda, texto: `Comanda ${item.comanda}: ${e.message}`, em: Date.now() };
      this.registrar("robo-falhou", { id: item.id, comanda: item.comanda, tentativa: (item.tentativas || 0) + 1, erro: e.message, seguro, foto: e.foto || null, trilha: (e.trilha || []).slice(-60) });
      if (e.pausar || !seguro) this.pausar(seguro ? e.message : `Pedido da comanda ${item.comanda} ficou em dúvida. Confira no PDV+ e libere o robô.`, { sozinhoEmMs: seguro ? RETOMAR_SOZINHO_MS : 0 });
      return;
    }
    this.progresso = { fracao: 0.95, texto: `Comanda ${item.comanda}: conferindo no PDV+` };
    const r = await this.conferencia.depois(item, antes);
    if (r.ok) {
      this.fila.marcar(item.id, "conferido", { nadaLancado: false });
      this.ultimoErro = null;
      const ms = Date.now() - inicio;
      this.ultimo = { ok: true, comanda: item.comanda, texto: `Lançado na comanda ${item.comanda} em ${(ms / 1000).toFixed(1).replace(".", ",")} s`, em: Date.now() };
      // tempo total e passo a passo (com horário) também quando dá certo: é assim que se mede o que está lento
      this.registrar("robo-ok", { id: item.id, comanda: item.comanda, ms, trilha: this.executor.ultimaTrilha?.() });
    } else {
      const falta = r.faltam.map((f) => `${f.codigo} (${String(f.qtd).replace(".", ",")})`).join(", ");
      this.fila.marcar(item.id, "duvida", { erro: `Lancei, mas não encontrei no banco do PDV+: ${falta}. Confira a comanda ${item.comanda}.`, nadaLancado: false });
      this.ultimo = { ok: false, comanda: item.comanda, texto: `Comanda ${item.comanda}: o PDV+ não confirmou o lançamento`, em: Date.now() };
      this.pausar(`Comanda ${item.comanda}: o banco não confirmou o lançamento. Confira e libere o robô.`);
    }
  }
}

/**
 * Robo.resolverDuvida: o executor parou depois de começar a mexer na comanda (pode ter gravado ou não).
 * Devolve "conferido" (o banco tem tudo), um ErroRobo seguro (nada gravado e o PDV+ voltou para a lista) ou null
 * (continua dúvida).
 */
Robo.prototype.resolverDuvida = async function (item, antes, e, modo) {
  if (!antes || !this.conferencia?.depois) return null;
  this.progresso = { fracao: 0.95, texto: `Comanda ${item.comanda}: conferindo no PDV+ o que aconteceu` };
  let r;
  try { r = await this.conferencia.depois(item, antes, { limiteMs: CONFERIR_DUVIDA_MS }); } catch { return null; }
  const trilha = (e.trilha || this.executor.ultimaTrilha?.() || []).slice(-60);
  if (r.ok) {
    this.fila.marcar(item.id, "conferido", { nadaLancado: false, aviso: e.message });
    this.ultimoErro = null;
    this.ultimo = { ok: true, comanda: item.comanda, texto: `Lançado na comanda ${item.comanda} (o PDV+ deu um aviso, mas gravou)`, em: Date.now() };
    this.registrar("duvida-resolvida", { id: item.id, comanda: item.comanda, como: "banco: gravou", erro: e.message, foto: e.foto || null, trilha });
    // a tela pode ter ficado num aviso: deixa limpa para o próximo (sem salvar nada)
    if (this.executor.limpar) {
      if (this.vidro && this.executor.usaTela) this.vidro.ligar(modo);
      try { await this.executor.limpar(); } finally { if (this.vidro && this.executor.usaTela) this.vidro.desligar(modo); }
    }
    return "conferido";
  }
  if (r.semLeitura || (r.novos || []).length || !this.executor.limpar) return null;
  // nada novo na comanda: sai SEM salvar (descarta o que ficou digitado na tela) e só então é seguro repetir
  let limpo = false;
  if (this.vidro && this.executor.usaTela) this.vidro.ligar(modo);
  try { limpo = await this.executor.limpar(); } finally { if (this.vidro && this.executor.usaTela) this.vidro.desligar(modo); }
  if (!limpo) return null;
  this.registrar("duvida-desfeita", { id: item.id, comanda: item.comanda, como: "banco: nada gravado", erro: e.message, foto: e.foto || null, trilha });
  const err = new ErroRobo(`${e.message} O banco do PDV+ mostra que nada foi gravado: o robô saiu da comanda sem salvar e tenta de novo.`, { nadaLancado: true, causa: e.causa || null });
  err.trilha = e.trilha; err.foto = e.foto;
  return err;
};

/** Executor de teste: não toca no PDV+. */
export function executorSimulado({ esperaMs = 1200 } = {}) {
  return { nome: "simulacao", async lancar() { await new Promise((r) => setTimeout(r, esperaMs)); } };
}

// O robô de verdade na tela do PDV+ está em core/telapdv.js (executorTelaPdv).
