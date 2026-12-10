// FLUXO DO QUIOSQUE — o que o cliente faz, um passo por vez. A comanda SEMPRE fecha o pedido:
//
//   prato  > comanda             (pesa, retira, bipa a comanda)
//   prato  > bebidas > comanda   (pesa, retira, bipa bebidas, bipa a comanda)
//   bebida > comanda             (começa bipando a bebida na tela inicial)
//
// Eventos: colocar o prato, retirar o prato, bipar comanda, bipar bebida, inatividade.
// Inatividade antes da comanda: o pedido não vai para nenhuma comanda. Se tinha prato pesado, ele fica
// guardado como PENDENTE para o atendente resolver (um prato pesado nunca some); bebidas soltas são descartadas.
//
// Este módulo não mexe em tela, balança nem PDV+: recebe a situação do prato e os códigos lidos,
// e entrega pedidos prontos para a fila do robô. Por isso dá para testar tudo sem Windows.

export const PADRAO_FLUXO = {
  inatividadeS: 20,        // sem nenhum evento por esse tempo: volta para o início
  concluidoMs: 4000,       // tempo da tela "Registrado!"
  avisoMs: 3500,           // tempo dos avisos (comanda não encontrada etc.)
  adicionadoMs: 3000,      // tempo da foto grande do produto que acabou de ser bipado ("Adicionado!")
  comandaMaxDigitos: 4,    // código só com números e até N dígitos = comanda; mais que isso = produto
  comandaPrefixo: "",      // se os cartões de comanda tiverem prefixo no código de barras (ex.: "CMD")
  aceitarEan8: false,      // produto bipado: só EAN-13 (pedido do dono, 10/12); true = aceita também EAN-8 (8 dígitos)
};

/**
 * Código de barras EAN válido (EAN-13 ou EAN-8): só números, tamanho certo e dígito verificador certo (pesos 3,1
 * a partir da direita). Etiqueta de verdade sempre tem o verificador certo (o leitor confere); errado = digitado.
 */
export function eanValido(c) {
  const t = String(c ?? "");
  if (!/^(\d{8}|\d{13})$/.test(t)) return false;
  const d = t.split("").map(Number), chk = d.pop();
  let s = 0, w = 3;
  for (let i = d.length - 1; i >= 0; i--) { s += d[i] * w; w = 4 - w; }
  return (10 - (s % 10)) % 10 === chk;
}

const r2 = (v) => Math.round(v * 100) / 100;
const so = (t) => String(t ?? "").trim();

export function classificar(texto, cfg = PADRAO_FLUXO) {
  const t = so(texto).replace(/[\r\n\t]/g, "");
  if (!t) return null;
  const pre = so(cfg.comandaPrefixo);
  if (pre && t.toUpperCase().startsWith(pre.toUpperCase())) {
    const n = parseInt(t.slice(pre.length).replace(/\D/g, ""), 10);
    return n > 0 ? { tipo: "comanda", numero: n, texto: t } : { tipo: "invalido", texto: t };
  }
  if (!pre && new RegExp(`^\\d{1,${Math.max(1, Number(cfg.comandaMaxDigitos) || 4)}}$`).test(t)) {
    const n = parseInt(t, 10);
    return n > 0 ? { tipo: "comanda", numero: n, texto: t } : { tipo: "invalido", texto: t };
  }
  // produto bipado: SÓ código de barras EAN-13 da embalagem (pedido do dono, 10/12). Código interno, etiqueta de
  // 14 dígitos (a do ALMOÇO), texto digitado ou EAN-8 (só se `aceitarEan8`) = recusado com aviso.
  const ean = eanValido(t) && (t.length === 13 || (t.length === 8 && cfg.aceitarEan8));
  return ean ? { tipo: "produto", codigo: t, texto: t } : { tipo: "naoEan", texto: t };
}

export class Fluxo {
  /**
   * prato:     instância de Prato (core/prato.js)
   * catalogo:  { produto(codigo) -> {codigo,nome,preco}|null, comanda(numero) -> true|false|null, produtoKg() -> {codigo,nome,preco}|null }
   *            comanda() devolve null quando não dá para saber (banco indisponível): o robô confere depois.
   * enfileirar(pedido) -> id       guardarPendente(pedido) -> id
   */
  constructor({ prato, catalogo, enfileirar, guardarPendente, cfg = {}, agora = () => Date.now(), registrar = () => {} }) {
    Object.assign(this, { prato, catalogo, enfileirar, guardarPendente, agora, registrar });
    this.cfg = { ...PADRAO_FLUXO, ...cfg };
    this.zerar();
  }

  configurar(cfg) { this.cfg = { ...PADRAO_FLUXO, ...cfg }; }

  zerar() {
    this.fase = "inicio";          // inicio | pesando | retire | comanda | concluido
    this.pedido = { prato: null, bebidas: [], comanda: null };
    this.aviso = null;             // { texto, detalhe, cor, ate }
    this.concluido = null;         // { comanda, ate, id }
    this.adicionado = null;        // { seq, codigo, nome, qtd, em }: produto que acabou de ser bipado (foto grande)
    this.ultimaAtividade = this.agora();
    this.sit = null;
  }

  tocar() { this.ultimaAtividade = this.agora(); }
  avisar(texto, detalhe = "", cor = "aviso") { this.aviso = { texto, detalhe, cor, ate: this.agora() + this.cfg.avisoMs }; this.adicionado = null; }
  temAlgo() { return !!(this.pedido.prato || this.pedido.bebidas.length); }

  /** Chamar a cada leitura da balança e a cada ~250 ms. */
  tick() {
    const agora = this.agora();
    const sit = this.sit = this.prato.situacao();
    if (this.aviso && agora > this.aviso.ate) this.aviso = null;
    if (this.fase === "concluido" && agora > this.concluido.ate) this.zerar(), this.sit = sit;

    const naBalanca = sit.estado === "estabilizando" || sit.estado === "estavel";
    // prato novo enquanto o pedido anterior (com prato) ainda espera a comanda: não pesa até resolver
    const bloqueado = naBalanca && this.fase === "comanda" && !!this.pedido.prato;

    if (naBalanca && !bloqueado) {
      if (this.fase === "concluido") { this.zerar(); this.sit = sit; }
      if (this.fase === "inicio" || this.fase === "comanda") { this.fase = "pesando"; this.tocar(); this.adicionado = null; }
      if (this.fase === "pesando" && sit.estado === "estavel") this.registrarPrato();
    }
    if (this.fase === "pesando" && !naBalanca && sit.estado !== "problema") {
      // tirou o prato antes de estabilizar
      this.fase = this.pedido.bebidas.length ? "comanda" : "inicio";
      this.tocar();
    }
    if (this.fase === "retire" && !this.prato.travada && sit.estado !== "problema") {
      // o prato saiu da balança
      this.tocar();
      if (this.pedido.comanda) this.concluir();
      else this.fase = "comanda";
    }
    if ((this.fase === "retire" || this.fase === "comanda") && agora - this.ultimaAtividade > this.cfg.inatividadeS * 1000) this.expirar();
    return this.estado();
  }

  registrarPrato() {
    const p = this.catalogo.produtoKg();
    if (!p || !(p.preco > 0)) {
      this.avisar("Chame um atendente", "O produto do self-service não está configurado (ou está sem preço).", "erro");
      return;
    }
    const c = this.prato.capturar();
    this.pedido.prato = { liquidoKg: c.liquidoKg, brutoKg: c.brutoKg, codigo: p.codigo, nome: p.nome, precoKg: p.preco, valor: r2(c.liquidoKg * p.preco), em: c.em };
    this.registrar("prato", this.pedido.prato);
    this.fase = "retire";
    this.tocar();
  }

  /** Um código lido pelo leitor (comanda ou produto). */
  codigo(texto) {
    const c = classificar(texto, this.cfg);
    if (!c) return this.estado();
    this.tocar();
    if (this.fase === "concluido") this.zerar();
    if (c.tipo === "invalido") { this.avisar("Código não reconhecido", c.texto, "erro"); return this.estado(); }
    if (c.tipo === "naoEan") {
      this.registrar("codigo-recusado", c.texto);
      this.avisar("Código não aceito", `Bipe o código de barras da embalagem (${this.cfg.aceitarEan8 ? "8 ou 13" : "13"} números).`, "erro");
      return this.estado();
    }

    if (c.tipo === "comanda") {
      if (!this.temAlgo()) { this.avisar("Primeiro pese o prato", "ou bipe a bebida. A comanda vem por último."); return this.estado(); }
      if (this.fase === "pesando") { this.avisar("Aguarde o peso estabilizar", "Depois bipe a comanda."); return this.estado(); }
      const existe = this.catalogo.comanda(c.numero);
      if (existe === false) { this.avisar(`Comanda ${c.numero} não encontrada`, "Confira o cartão ou chame um atendente.", "erro"); return this.estado(); }
      this.pedido.comanda = c.numero;
      this.registrar("comanda", c.numero);
      if (this.fase !== "retire") this.concluir();
      return this.estado();
    }

    const p = this.catalogo.produto(c.codigo);
    if (!p) { this.avisar("Produto não encontrado", `Código ${c.codigo}. Chame um atendente.`, "erro"); return this.estado(); }
    // produto de quilo (o self) não entra como unidade: o robô abriria o teclado de peso e o pedido sairia errado
    const kg = this.catalogo.produtoKg?.();
    if ((kg && p.codigo === kg.codigo) || String(p.unidade || "").trim().toUpperCase() === "KG") {
      this.registrar("codigo-recusado", c.texto);
      this.avisar("Esse produto é vendido por quilo", "Coloque o prato na balança.", "erro");
      return this.estado();
    }
    const ja = this.pedido.bebidas.find((b) => b.codigo === p.codigo);
    if (ja) ja.qtd++;
    else this.pedido.bebidas.push({ codigo: p.codigo, nome: p.nome, preco: p.preco, qtd: 1, lido: c.codigo });
    // seq nunca volta a zero: o quiosque sabe que é uma bipada NOVA (refaz a animação mesmo com o mesmo produto)
    this.seqAdicionado = (this.seqAdicionado || 0) + 1;
    this.adicionado = { seq: this.seqAdicionado, codigo: p.codigo, nome: p.nome, qtd: ja ? ja.qtd : 1, em: this.agora() };
    this.aviso = null;             // aviso anterior ("Primeiro pese o prato ou bipe a bebida"...) já foi atendido
    this.registrar("bebida", p.codigo);
    if (this.fase === "inicio") this.fase = "comanda";
    return this.estado();
  }

  concluir() {
    const pedido = { comanda: this.pedido.comanda, prato: this.pedido.prato, bebidas: this.pedido.bebidas.map((b) => ({ ...b })), criadoEm: new Date(this.agora()).toISOString() };
    const id = this.enfileirar(pedido);
    this.registrar("concluido", { id, comanda: pedido.comanda });
    this.fase = "concluido";
    this.concluido = { comanda: pedido.comanda, id, total: totalDo(pedido), ate: this.agora() + this.cfg.concluidoMs };
    this.pedido = { prato: null, bebidas: [], comanda: null };
  }

  expirar() {
    if (this.pedido.prato) {
      const id = this.guardarPendente({ prato: this.pedido.prato, bebidas: this.pedido.bebidas.map((b) => ({ ...b })), criadoEm: new Date(this.agora()).toISOString() });
      this.registrar("pendente", id);
    } else this.registrar("descartado", this.pedido.bebidas.length);
    const sit = this.sit;
    this.zerar();
    this.sit = sit;
  }

  /** O que a tela mostra. */
  estado() {
    const s = this.sit || { estado: "vazia" };
    const ped = this.pedido;
    const out = {
      fase: this.fase, cor: "", frase: "", detalhe: "", progresso: null,
      comanda: ped.comanda, prato: ped.prato, bebidas: ped.bebidas, total: totalDo(ped),
      pesoKg: s.liquidoKg ?? null, balanca: s.estado,
      restanteS: (this.fase === "retire" || this.fase === "comanda") ? Math.max(0, Math.ceil(this.cfg.inatividadeS - (this.agora() - this.ultimaAtividade) / 1000)) : null,
      adicionado: null,
    };
    switch (this.fase) {
      case "inicio":
        out.frase = "Coloque seu prato na balança"; out.detalhe = "ou bipe sua bebida";
        // prato que já foi registrado continua em cima (ex.: virou pendente, ou o programa reabriu com ele lá)
        if (s.estado === "travada" && !s.vazia) { out.cor = "aviso"; out.frase = "Retire o prato da balança"; out.detalhe = "Este prato já foi registrado"; }
        break;
      case "pesando": out.frase = "Aguarde o peso estabilizar"; out.detalhe = "Não toque no prato"; out.progresso = s.progresso || 0; break;
      case "retire":
        out.cor = "ok"; out.frase = "Retire o prato";
        out.detalhe = ped.comanda ? `para registrar na comanda ${ped.comanda}` : "Depois bipe a bebida (se quiser) e a comanda";
        break;
      case "comanda":
        out.frase = "Bipe sua comanda";
        out.detalhe = ped.prato ? "Quer bebida? Bipe antes da comanda" : "Pode bipar mais bebidas antes da comanda";
        if ((s.estado === "estabilizando" || s.estado === "estavel") && ped.prato) { out.cor = "aviso"; out.frase = "Bipe a comanda do prato anterior"; out.detalhe = "Depois pese este prato"; }
        break;
      case "concluido": out.cor = "ok"; out.frase = "Registrado!"; out.comanda = this.concluido.comanda; out.total = this.concluido.total; out.detalhe = "Bom apetite"; break;
    }
    if (s.estado === "problema" && this.fase !== "concluido") { out.cor = "erro"; out.frase = "Chame um atendente"; out.detalhe = s.problema; }
    else if (s.estado === "tara" && this.fase !== "concluido") { out.cor = "aviso"; out.frase = "Balança fora do zero"; out.detalhe = "Retire tudo da balança e aperte ZERAR"; }
    if (this.aviso) { out.cor = this.aviso.cor; out.frase = this.aviso.texto; out.detalhe = this.aviso.detalhe; }
    // foto grande do produto bipado: só quando nada mais importante está na tela (aviso, balança com problema,
    // barra do peso estabilizando, "Registrado!")
    const a = this.adicionado;
    if (a && !this.aviso && (this.fase === "comanda" || this.fase === "retire") && s.estado !== "problema" && this.agora() - a.em < this.cfg.adicionadoMs) {
      out.adicionado = { seq: a.seq, codigo: a.codigo, nome: a.nome, qtd: a.qtd };
    }
    return out;
  }
}

export function totalDo(p) {
  return r2((p.prato ? p.prato.valor : 0) + (p.bebidas || []).reduce((t, b) => t + b.preco * b.qtd, 0));
}
