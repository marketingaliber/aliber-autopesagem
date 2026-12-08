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
  constructor(msg, { nadaLancado = false, pausar = false } = {}) { super(msg); this.nadaLancado = nadaLancado; this.pausar = pausar; }
}

const TENTATIVAS_AUTO = 3;
const ESPERA_REPETIR_MS = 30000;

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
export function conferenciaPdv(pastaPdv, { ler = itensDaComanda, tempoLimiteMs = 20000, intervaloMs = 1500 } = {}) {
  return {
    async antes(pedido) {
      const r = await ler(pastaPdv(), pedido.comanda);
      if (r.emFechamento) throw new ErroRobo(`A comanda ${pedido.comanda} está em fechamento no caixa. O pedido espera.`, { nadaLancado: true });
      return r;
    },
    async depois(pedido, antes) {
      const fim = Date.now() + tempoLimiteMs;
      let ult = null;
      while (Date.now() < fim) {
        await new Promise((r) => setTimeout(r, intervaloMs));
        try { ult = confere(antes, await ler(pastaPdv(), pedido.comanda), pedido); if (ult.ok) return ult; } catch {}
      }
      return ult || { ok: false, faltam: esperado(pedido), novos: [] };
    },
  };
}

export const conferenciaSimulada = { async antes() { return { itens: [] }; }, async depois() { return { ok: true, faltam: [], novos: [] }; } };

export class Robo {
  constructor({ fila, executor, conferencia, registrar = () => {}, intervaloMs = 1000, vidro = null, podeUsarTela = () => true }) {
    Object.assign(this, { fila, executor, conferencia, registrar, intervaloMs, vidro, podeUsarTela });
    this.ocupado = false; this.pausado = null; this.timer = null; this.atual = null; this.ultimoErro = null;
  }

  iniciar() { if (!this.timer) this.timer = setInterval(() => this.ciclo().catch((e) => this.registrar("robo-erro", e.message)), this.intervaloMs); }
  parar() { clearInterval(this.timer); this.timer = null; }
  pausar(motivo) { this.pausado = motivo || "Pausado pelo atendente"; }
  retomar() { this.pausado = null; }
  trocar({ executor, conferencia }) { if (executor) this.executor = executor; if (conferencia) this.conferencia = conferencia; }

  estado() { return { ocupado: this.ocupado, pausado: this.pausado, atual: this.atual, ultimoErro: this.ultimoErro, modo: this.executor?.nome || "?" }; }

  /** Pedidos com erro "seguro" voltam para a fila sozinhos, até 3 tentativas. */
  reagendar() {
    const agora = Date.now();
    for (const i of this.fila.itens) {
      if (i.status === "erro" && i.nadaLancado && i.tentativas < TENTATIVAS_AUTO && agora - Date.parse(i.atualizadoEm) > ESPERA_REPETIR_MS) {
        this.fila.marcar(i.id, "aguardando", { erro: null });
      }
    }
  }

  async ciclo() {
    if (this.ocupado || this.pausado) return;
    this.reagendar();
    const item = this.fila.proximo();
    if (!item) return;
    // robô que usa a tela do PDV+ só trabalha com o quiosque livre (ninguém pesando ou bipando)
    if (this.executor.usaTela && !this.podeUsarTela()) return;
    this.ocupado = true; this.atual = item.id;
    try { await this.processar(item); } finally { this.ocupado = false; this.atual = null; }
  }

  async processar(item) {
    this.fila.marcar(item.id, "lancando", { tentativas: (item.tentativas || 0) + 1, erro: null });
    let antes;
    try {
      antes = await this.conferencia.antes(item);
    } catch (e) {
      // não conseguiu ler o banco ou a comanda está fechando: nada foi feito no PDV+
      this.fila.marcar(item.id, "erro", { erro: e.message, nadaLancado: true });
      this.ultimoErro = e.message;
      return;
    }
    try {
      // MODO VIDRO: só durante o lançamento real o quiosque deixa os cliques passarem para o PDV+ por baixo dele
      if (this.vidro && this.executor.usaTela) this.vidro.ligar();
      try { await this.executor.lancar(item); } finally { if (this.vidro && this.executor.usaTela) this.vidro.desligar(); }
    } catch (e) {
      const seguro = e instanceof ErroRobo && e.nadaLancado;
      this.fila.marcar(item.id, seguro ? "erro" : "duvida", { erro: e.message, nadaLancado: seguro });
      this.ultimoErro = e.message;
      this.registrar("robo-falhou", { id: item.id, erro: e.message, seguro });
      if (e.pausar || !seguro) this.pausar(seguro ? e.message : `Pedido da comanda ${item.comanda} ficou em dúvida. Confira no PDV+ e libere o robô.`);
      return;
    }
    const r = await this.conferencia.depois(item, antes);
    if (r.ok) {
      this.fila.marcar(item.id, "conferido", { nadaLancado: false });
      this.ultimoErro = null;
      this.registrar("robo-ok", { id: item.id, comanda: item.comanda });
    } else {
      const falta = r.faltam.map((f) => `${f.codigo} (${String(f.qtd).replace(".", ",")})`).join(", ");
      this.fila.marcar(item.id, "duvida", { erro: `Lancei, mas não encontrei no banco do PDV+: ${falta}. Confira a comanda ${item.comanda}.`, nadaLancado: false });
      this.pausar(`Comanda ${item.comanda}: o banco não confirmou o lançamento. Confira e libere o robô.`);
    }
  }
}

/** Executor de teste: não toca no PDV+. */
export function executorSimulado({ esperaMs = 1200 } = {}) {
  return { nome: "simulacao", async lancar() { await new Promise((r) => setTimeout(r, esperaMs)); } };
}

/** Robô na tela do PDV+: a receita da tela "Comandas" entra depois da análise no computador do cliente. */
export function executorPdv() {
  return {
    nome: "pdv",
    usaTela: true,
    async lancar() {
      throw new ErroRobo("O robô da tela Comandas do PDV+ ainda não foi configurado nesta versão. Use o modo simulação.", { nadaLancado: true, pausar: true });
    },
  };
}
