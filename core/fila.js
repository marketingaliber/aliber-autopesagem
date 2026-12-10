// FILA DE LANÇAMENTOS — cada pedido concluído no quiosque espera aqui até o robô lançar no PDV+.
//
// Gravada em disco a cada mudança (arquivo novo + troca), para não perder nada se o computador desligar.
// Situações de um pedido:
//   aguardando -> lancando -> conferido            (deu certo e o banco do PDV+ confirmou)
//                          -> erro                 (o robô parou antes de lançar; pode tentar de novo)
//                          -> duvida               (parou no meio: o atendente confere no PDV+ antes de repetir)
//   pendente  (prato sem comanda: o atendente informa a comanda e ele vira "aguardando")
//   descartado (atendente decidiu não lançar; fica no histórico)
// Nada é apagado: os antigos vão saindo do arquivo só depois de 30 dias.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DIAS_GUARDAR = 30;

export class Fila {
  constructor(pasta) {
    this.arquivo = path.join(pasta, "fila.json");
    fs.mkdirSync(pasta, { recursive: true });
    this.itens = this.ler();
    // Abriu de novo com algum pedido "lancando": o programa caiu no meio do lançamento. Não repete sozinho.
    for (const i of this.itens) if (i.status === "lancando") Object.assign(i, { status: "duvida", erro: "O programa fechou durante o lançamento. Confira a comanda no PDV+." });
    this.gravar();
  }

  ler() {
    for (const arq of [this.arquivo, this.arquivo + ".anterior"]) {
      try { const j = JSON.parse(fs.readFileSync(arq, "utf8")); if (Array.isArray(j.itens)) return j.itens; } catch {}
    }
    return [];
  }

  gravar() {
    const limite = Date.now() - DIAS_GUARDAR * 86400000;
    this.itens = this.itens.filter((i) => !["conferido", "descartado"].includes(i.status) || Date.parse(i.atualizadoEm) > limite);
    const tmp = this.arquivo + ".tmp";
    const fd = fs.openSync(tmp, "w");
    try { fs.writeSync(fd, JSON.stringify({ versao: 1, itens: this.itens }, null, 1)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { if (fs.existsSync(this.arquivo)) fs.copyFileSync(this.arquivo, this.arquivo + ".anterior"); } catch {}
    fs.renameSync(tmp, this.arquivo);
  }

  novo(pedido, status) {
    const agora = new Date(Date.now()).toISOString();
    const item = { id: "P" + Date.now().toString(36) + crypto.randomBytes(2).toString("hex"), ...pedido, status, tentativas: 0, criadoEm: pedido.criadoEm || agora, atualizadoEm: agora, historico: [{ em: agora, status }] };
    this.itens.push(item);
    this.gravar();
    return item.id;
  }

  adicionar(pedido) { return this.novo(pedido, "aguardando"); }
  guardarPendente(pedido) { return this.novo({ ...pedido, comanda: null }, "pendente"); }

  get(id) { return this.itens.find((i) => i.id === id) || null; }

  marcar(id, status, extra = {}) {
    const i = this.get(id);
    if (!i) throw new Error("Pedido não encontrado.");
    const agora = new Date(Date.now()).toISOString();
    Object.assign(i, extra, { status, atualizadoEm: agora });
    i.historico.push({ em: agora, status, ...(extra.erro ? { erro: extra.erro } : {}) });
    this.gravar();
    return i;
  }

  /** Último pedido (não descartado) da comanda feito há menos de `dentroMs`: o quiosque mostra como ele está. */
  ultimoDaComanda(numero, dentroMs = 10 * 60000) {
    const limite = Date.now() - dentroMs;
    for (let k = this.itens.length - 1; k >= 0; k--) {
      const i = this.itens[k];
      if (i.comanda === numero && i.status !== "descartado" && Date.parse(i.criadoEm) >= limite) return { id: i.id, status: i.status, criadoEm: i.criadoEm };
    }
    return null;
  }

  /** Próximo para o robô: o mais antigo aguardando. */
  proximo() { return this.itens.find((i) => i.status === "aguardando") || null; }

  /** Atendente: informa a comanda de um prato pendente. */
  resolverPendente(id, comanda) {
    const i = this.get(id);
    if (!i || i.status !== "pendente") throw new Error("Esse prato não está mais pendente.");
    const n = parseInt(String(comanda).replace(/\D/g, ""), 10);
    if (!(n > 0)) throw new Error("Informe o número da comanda.");
    return this.marcar(id, "aguardando", { comanda: n, erro: null });
  }

  /** Atendente: tentar de novo (erro) ou repetir depois de conferir (dúvida). */
  repetir(id) {
    const i = this.get(id);
    if (!i || !["erro", "duvida"].includes(i.status)) throw new Error("Esse pedido não pode ser repetido.");
    return this.marcar(id, "aguardando", { erro: null, ultimoErro: i.erro, tentativas: 0 });
  }

  /** Atendente conferiu no PDV+ e o item já estava lá. */
  confirmarManual(id) { return this.marcar(id, "conferido", { conferidoPor: "atendente" }); }
  descartar(id, motivo = "") { return this.marcar(id, "descartado", { motivo }); }

  /** Atendente: descarta de uma vez todos os pedidos nessas situações (ex.: pratos sem comanda de testes). */
  descartarTodos(situacoes = ["pendente"], motivo = "") {
    const pode = situacoes.filter((s) => ["pendente", "erro", "duvida"].includes(s));   // nunca "lancando"/"aguardando"
    const agora = new Date(Date.now()).toISOString();
    let n = 0;
    for (const i of this.itens) {
      if (!pode.includes(i.status)) continue;
      Object.assign(i, { status: "descartado", motivo, atualizadoEm: agora });
      i.historico.push({ em: agora, status: "descartado" });
      n++;
    }
    if (n) this.gravar();
    return n;
  }

  listar({ ativos = false } = {}) {
    const l = ativos ? this.itens.filter((i) => !["conferido", "descartado"].includes(i.status)) : this.itens;
    return [...l].reverse();
  }

  contagem() {
    const c = {};
    for (const i of this.itens) c[i.status] = (c[i.status] || 0) + 1;
    return c;
  }
}
