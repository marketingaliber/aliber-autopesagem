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
// Frases da tela/voz que dizem O QUE se pesa (prato, pão...) vêm de core/termos.js conforme `fluxo.modo` (0.3.8).

import { termosDoModo } from "./termos.js";

export const PADRAO_FLUXO = {
  inatividadeS: 20,        // sem nenhum evento por esse tempo: volta para o início
  concluidoMs: 4000,       // tempo da tela "Registrado!"
  avisoMs: 3500,           // tempo dos avisos (comanda não encontrada etc.)
  adicionadoMs: 3000,      // tempo da foto grande do produto que acabou de ser bipado ("Adicionado!")
  comandaMaxDigitos: 4,    // código só com números e até N dígitos = comanda; mais que isso = produto
  comandaPrefixo: "",      // se os cartões de comanda tiverem prefixo no código de barras (ex.: "CMD")
  aceitarEan8: false,      // produto bipado: só EAN-13 (pedido do dono, 10/12); true = aceita também EAN-8 (8 dígitos)
  repeticaoMs: 800,        // o MESMO código de novo em menos que isso = leitura dupla do leitor (ignora). Bipadas de
                           // verdade da mesma bebida no Galpão vieram com 1,3 s ou mais (registro de 10/12)
  recenteMin: 10,          // comanda bipada sem nada novo: mostra a situação do pedido dela feito nesses minutos
  modo: "restaurante",     // 0.3.8: "restaurante" (pesa o prato, bipa bebida) ou "padaria" (pesa o pão): só muda as
                           // frases da tela e da voz (core/termos.js); o fluxo é o mesmo
  bloqueioS: 8,            // prato novo na balança com o prato anterior esperando a comanda: em quantos segundos o
                           // anterior vai para o atendente (pendente) e o novo é pesado. Pode ser OUTRO cliente: quem
                           // saiu sem bipar não pode fazer o próximo da fila esperar 20 s (nem pagar o prato dele)
};

/**
 * Frase da tela -> frase falada: sem "✓", sem o que está entre parênteses, sem códigos compridos (o leitor de voz
 * leria "sete oito nove quatro...") e sem pontuação repetida.
 */
export function textoFalado(t) {
  return String(t ?? "").replace(/[✓✔]/g, "").replace(/\([^)]*\)/g, "").replace(/\b(código|codigo)\s+\d{5,}\.?/gi, "").replace(/\d{5,}/g, "")
    .replace(/\s+([.,!?])/g, "$1").replace(/([.!?])\s*\.+/g, "$1").replace(/\s{2,}/g, " ").replace(/^[\s.,]+|[\s.,]+$/g, "").trim()
    .replace(/[^.!?]$/, (c) => c + ".");        // termina com ponto: a voz fecha a frase
}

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
   * pedidoDaComanda(numero, desdeMs) -> { status } | null: o último pedido dessa comanda (para a mensagem de quem
   *            bipa a comanda de novo depois de registrar — o cliente vai fazer tudo errado, 10/12)
   */
  constructor({ prato, catalogo, enfileirar, guardarPendente, pedidoDaComanda = () => null, cfg = {}, agora = () => Date.now(), registrar = () => {} }) {
    Object.assign(this, { prato, catalogo, enfileirar, guardarPendente, pedidoDaComanda, agora, registrar });
    this.ultimoCodigo = null;      // { texto, em }: leitura dupla do leitor
    this.cfg = { ...PADRAO_FLUXO, ...cfg };
    this.zerar();
  }

  configurar(cfg) { this.cfg = { ...PADRAO_FLUXO, ...cfg }; }
  /** Frases do modo do quiosque (restaurante = prato, padaria = pão). */
  get t() { return termosDoModo(this.cfg.modo); }

  zerar() {
    this.bloqueadoDesde = 0;
    this.fase = "inicio";          // inicio | pesando | retire | comanda | concluido
    this.pedido = { prato: null, bebidas: [], comanda: null };
    this.aviso = null;             // { texto, detalhe, cor, ate }
    this.concluido = null;         // { comanda, ate, id }
    this.adicionado = null;        // { seq, codigo, nome, qtd, em }: produto que acabou de ser bipado (foto grande)
    this.ultimaAtividade = this.agora();
    this.sit = null;
  }

  tocar() { this.ultimaAtividade = this.agora(); }
  /** soNaFase: aviso que só faz sentido nessa fase (ex.: "Comanda recebida, aguarde o peso" some quando o peso registra). */
  avisar(texto, detalhe = "", cor = "aviso", { soNaFase = null } = {}) {
    this.aviso = { texto, detalhe, cor, soNaFase, ate: this.agora() + this.cfg.avisoMs }; this.adicionado = null;
    // "Primeiro pese o prato" + "ou bipe a bebida..." = uma frase só
    this.falar(!detalhe ? texto : /^[a-zà-ú]/.test(detalhe) ? `${texto}, ${detalhe}` : `${texto}. ${detalhe}`, { sempre: !!this.naBipada });
  }

  /**
   * VOZ (0.3.3, pedido do dono): o que o quiosque FALA (voz do Windows, quem fala é a tela do quiosque).
   * `fala.seq` só cresce: a tela fala quando muda. A mesma frase de novo em menos de 4 s não repete (aviso que
   * volta a cada leitura da balança); `sempre` = resposta a uma ação do cliente (cada bebida bipada).
   */
  falar(texto, { sempre = false } = {}) {
    const t = textoFalado(texto);
    if (!t) return;
    const agora = this.agora();
    // a mesma frase sem parar (a cada leitura) = fala 1 vez; volta a falar depois de 4 s sem ela
    if (!sempre && this.fala && this.fala.texto === t && agora - this.fala.em < 4000) { this.fala.em = agora; return; }
    this.falaSeq = (this.falaSeq || 0) + 1;
    this.fala = { seq: this.falaSeq, texto: t, em: agora };
  }

  /**
   * SINAL SONORO (0.3.8): "sinal" = o peso registrou (a tela pede "aguarde o sinal"); "bip" = comanda recebida com o
   * peso ainda estabilizando (confirma a leitura sem trocar a mensagem da pesagem). Quem toca é a tela do quiosque.
   */
  soar(tipo) {
    this.somSeq = (this.somSeq || 0) + 1;
    this.som = { seq: this.somSeq, tipo };
  }
  temAlgo() { return !!(this.pedido.prato || this.pedido.bebidas.length); }

  /** Chamar a cada leitura da balança e a cada ~250 ms. */
  tick() {
    const agora = this.agora();
    const sit = this.sit = this.prato.situacao();
    if (this.aviso && (agora > this.aviso.ate || (this.aviso.soNaFase && this.aviso.soNaFase !== this.fase))) this.aviso = null;
    if (this.fase === "concluido" && agora > this.concluido.ate) this.zerar(), this.sit = sit;

    let naBalanca = sit.estado === "estabilizando" || sit.estado === "estavel";
    // o MESMO prato voltou para a balança antes da comanda (cliente tirou e pôs de novo — comanda 16 do teste do
    // dono, 15/12: virava 2º prato e a comanda pagava os dois). Peso igual (± tolerância + 1 g) com o pedido dele
    // ainda esperando a comanda = trava de novo, sem pesar outra vez. DEPOIS da comanda, prato posto de novo é prato
    // novo (regra do dono: "dois pratos de peso igual são dois pratos"; o teste com o mesmo prato continua valendo).
    if (sit.estado === "estavel" && this.fase === "comanda" && this.pedido.prato && sit.liquidoKg != null
      && Math.abs(sit.liquidoKg - this.pedido.prato.liquidoKg) <= ((this.prato.cfg?.toleranciaGramas ?? 5) + 1) / 1000) {
      this.prato.restaurarTrava(Date.now(), sit.brutoKg ?? sit.liquidoKg);
      this.registrar("prato-voltou", { kg: sit.liquidoKg, pedido: this.pedido.prato.liquidoKg });
      this.bloqueadoDesde = 0;
      this.tocar();
      this.avisar(this.t.jaPesado, "Bipe a comanda para registrar.", "aviso");
      this.sit = this.prato.situacao();
      return this.estado();
    }
    // prato novo enquanto o pedido anterior (com prato) ainda espera a comanda: não pesa até resolver (regra do
    // dono). Mas pode ser OUTRO cliente (o anterior saiu sem bipar): o anterior vira pendente em `bloqueioS` s
    // (não nos 20 s de sempre) e o prato novo é pesado — ninguém paga o prato de outro por engano
    const bloqueado = naBalanca && this.fase === "comanda" && !!this.pedido.prato;
    if (bloqueado && !this.bloqueadoDesde) { this.bloqueadoDesde = agora; this.bloqueioFalado = false; }
    // fala só com o peso parado (ou depois de 2,5 s): o mesmo prato posto de volta vira "Este prato já foi pesado"
    // quando estabiliza, e o cliente não ouve as duas frases uma em cima da outra
    if (bloqueado && !this.bloqueioFalado && (sit.estado === "estavel" || agora - this.bloqueadoDesde > 2500)) {
      this.bloqueioFalado = true;
      this.falar(this.t.anteriorFala);
    }
    if (!bloqueado) this.bloqueadoDesde = 0;
    if (bloqueado && agora - this.bloqueadoDesde > (this.cfg.bloqueioS ?? 8) * 1000) {
      this.registrar("prato-anterior-sem-comanda", { kg: this.pedido.prato.liquidoKg });
      this.expirar();
      return this.tick();
    }

    if (naBalanca && !bloqueado) {
      if (this.fase === "concluido") { this.zerar(); this.sit = sit; }
      if (this.fase === "inicio" || this.fase === "comanda") { this.fase = "pesando"; this.tocar(); this.adicionado = null; }
      if (this.fase === "pesando" && sit.estado === "estavel") this.registrarPrato();
    }
    if (this.fase === "pesando" && !naBalanca && sit.estado !== "problema") {
      // tirou o prato antes de estabilizar (comanda bipada enquanto pesava não vale sem o prato)
      this.fase = this.pedido.bebidas.length ? "comanda" : "inicio";
      if (this.pedido.comanda && !this.pedido.prato) {
        // com bebidas: a comanda fecha o pedido das bebidas (o "prato" pode ter sido só um quadro da balança
        // enquanto o prato anterior saía — backtest de 10/12, semente 51299: a bebida ficava para o próximo cliente)
        // ...mas só as bebidas que JÁ estavam quando a comanda foi bipada (bebida bipada depois pode ser do próximo
        // da fila — semente 301928)
        const unidades = this.pedido.bebidas.reduce((t, b) => t + b.qtd, 0);
        if (unidades && unidades === this.pedido.bebidasNaComanda) { this.tocar(); this.concluir(); return this.estado(); }
        this.pedido.comanda = null;
        this.avisar(this.t.saiuAntes, this.t.saiuAntesDetalhe);
      }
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
      this.avisar("Chame um atendente", this.t.semProdutoKg, "erro");
      return;
    }
    const c = this.prato.capturar();
    this.pedido.prato = { liquidoKg: c.liquidoKg, brutoKg: c.brutoKg, codigo: p.codigo, nome: p.nome, precoKg: p.preco, valor: r2(c.liquidoKg * p.preco), em: c.em };
    this.registrar("prato", this.pedido.prato);
    this.soar("sinal");
    this.fase = "retire";
    if (this.aviso?.soNaFase === "pesando") this.aviso = null;
    this.tocar();
    // comanda bipada enquanto o peso estabilizava: o pedido fecha agora (o prato fica travado até sair)
    if (this.pedido.comanda) this.concluir();
    else this.falar(this.t.pesoRegistradoFala, { sempre: true });
  }

  /** Um código lido pelo leitor (comanda ou produto). */
  codigo(texto) {
    // aviso que responde a uma bipada é falado sempre (bipou errado de novo = ouve de novo); aviso que volta a cada
    // leitura da balança fala 1 vez
    this.naBipada = true;
    try { return this.tratarCodigo(texto); } finally { this.naBipada = false; }
  }

  tratarCodigo(texto) {
    const c = classificar(texto, this.cfg);
    if (!c) return this.estado();
    // leitura dupla: o mesmo código de novo logo em seguida (leitor que lê 2 vezes, dedo que bipa 2 vezes) não
    // conta de novo — uma bebida a mais na comanda só o atendente tira
    const agora = this.agora(), ult = this.ultimoCodigo;
    this.ultimoCodigo = { texto: c.texto, em: agora };
    if (ult && ult.texto === c.texto && agora - ult.em < (this.cfg.repeticaoMs ?? 800)) {
      this.registrar("bipada-repetida", { texto: c.texto, ms: agora - ult.em });
      return this.estado();
    }
    this.tocar();
    if (this.fase === "concluido") this.zerar();
    if (c.tipo === "invalido") { this.avisar("Código não reconhecido", c.texto, "erro"); return this.estado(); }
    if (c.tipo === "naoEan") {
      this.registrar("codigo-recusado", c.texto);
      this.avisar("Código não aceito", `Bipe o código de barras da embalagem (${this.cfg.aceitarEan8 ? "8 ou 13" : "13"} números).`, "erro");
      return this.estado();
    }

    if (c.tipo === "comanda") {
      const pesando = this.fase === "pesando";
      if (!this.temAlgo() && !pesando) {
        // comanda bipada de novo depois de registrar (ou com o pedido ainda sendo lançado): diz como está o pedido
        // dela em vez de "pese o prato" — o cliente bipava a comanda várias vezes achando que precisava (10/12)
        const r = this.pedidoDaComanda(c.numero, (this.cfg.recenteMin ?? 10) * 60000);
        if (r) {
          this.registrar("comanda-repetida", { comanda: c.numero, status: r.status });
          if (r.status === "erro" || r.status === "duvida") this.avisar(`Comanda ${c.numero}: pedido recebido`, "Um atendente vai conferir. Pode ir!", "aviso");
          else if (r.status === "conferido") this.avisar(`Comanda ${c.numero} já registrada ✓`, this.t.pedirMais, "ok");
          else this.avisar(`Comanda ${c.numero} já registrada ✓`, "O pedido está sendo lançado. Pode ir!", "ok");
          return this.estado();
        }
        this.avisar(this.t.primeiro, this.t.primeiroDetalhe);
        return this.estado();
      }
      const existe = this.catalogo.comanda(c.numero);
      if (existe === false) { this.avisar(`Comanda ${c.numero} não encontrada`, "Confira o cartão ou chame um atendente.", "erro"); return this.estado(); }
      this.pedido.comanda = c.numero;
      this.registrar("comanda", c.numero);
      // bipou enquanto o peso estabilizava: guarda a comanda; o pedido fecha quando o prato for registrado.
      // 0.3.8 (pedido do dono): a mensagem da pesagem ("Aguarde o sinal" + barra) NÃO muda e nada de comanda se
      // mistura com ela: a comanda aparece só no quadro "Seu pedido" (comandaGuardada) e um bip confirma a leitura.
      // Antes virava "Comanda N recebida / Aguarde o peso estabilizar..." no lugar da frase da pesagem.
      if (pesando) {
        this.pedido.bebidasNaComanda = this.pedido.bebidas.reduce((t, b) => t + b.qtd, 0);
        if (this.aviso && !this.aviso.soNaFase) this.aviso = null;     // aviso de antes (ex.: bipe errado) já foi atendido
        this.soar("bip");
        return this.estado();
      }
      // fecha NA HORA, mesmo com o prato ainda na balança (ele fica travado até sair). Antes esperava o prato sair
      // e, nesse meio tempo, a bebida bipada pelo próximo da fila entrava na comanda de quem já tinha bipado
      // (backtest de 10/12, semente 186)
      this.concluir();
      return this.estado();
    }

    const p = this.catalogo.produto(c.codigo);
    if (!p) { this.avisar("Produto não encontrado", `Código ${c.codigo}. Chame um atendente.`, "erro"); return this.estado(); }
    // produto de quilo (o self) não entra como unidade: o robô abriria o teclado de peso e o pedido sairia errado
    const kg = this.catalogo.produtoKg?.();
    if ((kg && p.codigo === kg.codigo) || String(p.unidade || "").trim().toUpperCase() === "KG") {
      this.registrar("codigo-recusado", c.texto);
      this.avisar("Esse produto é vendido por quilo", this.t.vendidoPorQuilo, "erro");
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
    this.falar(this.t.adicionadoFala, { sempre: true });
    return this.estado();
  }

  concluir() {
    const pedido = { comanda: this.pedido.comanda, prato: this.pedido.prato, bebidas: this.pedido.bebidas.map((b) => ({ ...b })), criadoEm: new Date(this.agora()).toISOString() };
    const id = this.enfileirar(pedido);
    this.registrar("concluido", { id, comanda: pedido.comanda });
    this.fase = "concluido";
    this.concluido = { comanda: pedido.comanda, id, total: totalDo(pedido), ate: this.agora() + this.cfg.concluidoMs };
    this.pedido = { prato: null, bebidas: [], comanda: null };
    this.falar(`Comanda ${Number(pedido.comanda)} registrada. Obrigado!`, { sempre: true });
  }

  expirar() {
    // comanda já bipada (prato ainda na balança ou a balança não mostrou a saída): o cliente fez a parte dele,
    // o pedido vai para a comanda — nunca vira pendente (a trava continua até o prato sair)
    if (this.pedido.comanda && this.temAlgo()) { this.registrar("concluido-sem-retirar", this.pedido.comanda); this.concluir(); return; }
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
    const t = this.t;
    const out = {
      // palavras do modo que a tela usa sozinha (linha do pedido, faixa da balança)
      termos: { item: t.item, pesandoNoPedido: t.pesandoNoPedido, mexeu: t.mexeu },
      fase: this.fase, cor: "", frase: "", detalhe: "", progresso: null,
      comanda: ped.comanda, prato: ped.prato, bebidas: ped.bebidas, total: totalDo(ped),
      pesoKg: s.liquidoKg ?? null, balanca: s.estado,
      restanteS: (this.fase === "retire" || this.fase === "comanda") ? Math.max(0, Math.ceil(this.cfg.inatividadeS - (this.agora() - this.ultimaAtividade) / 1000)) : null,
      ...(this.bloqueadoDesde ? { restanteS: Math.max(0, Math.ceil((this.cfg.bloqueioS ?? 8) - (this.agora() - this.bloqueadoDesde) / 1000)) } : {}),
      adicionado: null,
      // comanda bipada com o peso estabilizando: fica guardada e aparece só no quadro "Seu pedido"
      comandaGuardada: this.fase === "pesando" && ped.comanda ? ped.comanda : null,
      pesagem: this.pesagem(s),
    };
    switch (this.fase) {
      case "inicio":
        out.frase = t.inicio; out.detalhe = t.inicioDetalhe;
        // prato que já foi registrado continua em cima (ex.: virou pendente, ou o programa reabriu com ele lá)
        if (s.estado === "travada" && !s.vazia) { out.cor = "aviso"; out.frase = t.retireDaBalanca; out.detalhe = t.jaRegistrado; }
        break;
      case "pesando": out.frase = "Aguarde o sinal"; out.detalhe = t.naoToque; out.progresso = s.progresso || 0; break;
      case "retire":
        out.cor = "ok"; out.frase = t.retire;
        out.detalhe = ped.comanda ? `para registrar na comanda ${ped.comanda}` : t.retireDetalhe;
        break;
      case "comanda":
        out.frase = "Bipe sua comanda";
        out.detalhe = ped.prato ? t.comandaComItem : t.comandaSemItem;
        if ((s.estado === "estabilizando" || s.estado === "estavel") && ped.prato) {
          // pode ser outra pessoa: mostra o peso do prato anterior e diz o que fazer se não for dela
          out.cor = "aviso"; out.frase = t.anterior;
          out.detalhe = t.anteriorDetalhe.replace("{kg}", String(ped.prato.liquidoKg.toFixed(3)).replace(".", ","));
        }
        break;
      case "concluido":
        out.cor = "ok"; out.frase = "Registrado!"; out.comanda = this.concluido.comanda; out.total = this.concluido.total;
        out.detalhe = s.estado === "travada" && !s.vazia ? t.fimRetire : t.fim;
        break;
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
    out.fala = this.fala ? { seq: this.fala.seq, texto: this.fala.texto } : null;
    out.som = this.som ? { seq: this.som.seq, tipo: this.som.tipo } : null;
    return out;
  }

  /**
   * BALANÇA NA TELA (0.3.8, pedido do dono): a faixa de baixo do quiosque com o peso e a barra de estabilização
   * aparece O TEMPO TODO (antes a barra só existia na fase "pesando", sumia com aviso/comanda e o trilho vazio era
   * quase invisível). Só diz como está a pesagem; o que fazer com a comanda fica na frase do meio.
   *   livre | pesando (progresso) | registrado (o "sinal") | espera (prato anterior sem comanda) | tara | problema
   */
  pesagem(s = this.sit || { estado: "vazia" }) {
    if (s.estado === "problema") return { estado: "problema", progresso: 0, texto: s.problema || "Balança com problema" };
    if (s.estado === "tara") return { estado: "tara", progresso: 0, texto: "Balança fora do zero" };
    if (this.bloqueadoDesde) return { estado: "espera", progresso: 0, texto: this.t.faixaEspera };
    if (this.fase === "pesando") return { estado: "pesando", progresso: Math.max(0, Math.min(1, s.progresso || 0)), texto: "Pesando… aguarde o sinal" };
    if (s.estado === "travada" && !s.vazia) return { estado: "registrado", progresso: 1, texto: this.t.faixaRegistrado };
    return { estado: "livre", progresso: 0, texto: "Balança pronta" };
  }
}

export function totalDo(p) {
  return r2((p.prato ? p.prato.valor : 0) + (p.bebidas || []).reduce((t, b) => t + b.preco * b.qtd, 0));
}
