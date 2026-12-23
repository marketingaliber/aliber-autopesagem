// SERVIÇO — liga balança, prato, fluxo do quiosque, fila, robô, leitor e catálogo do PDV+.
// Roda no processo principal do Electron (e nos testes, sem Electron).
import { EventEmitter } from "node:events";
import * as dados from "./dados.js";
import { Balanca, detectar } from "./balanca.js";
import { Prato } from "./prato.js";
import { Fluxo, classificar } from "./fluxo.js";
import { Fila } from "./fila.js";
import { Robo, executorSimulado, conferenciaPdv, conferenciaSimulada } from "./robo.js";
import { executorTelaPdv, AjudanteTela } from "./telapdv.js";
import { LeitorSerial } from "./leitor.js";
import { lerCatalogo, retratoDasComandas, diferencasComandas } from "./pdv.js";
import { gerarRelatorio } from "./relatorio.js";
import { extrairPaleta, placaDaLogo, corSugerida, temaDaCor, corValida } from "./cores.js";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

const ATUALIZAR_CATALOGO_MS = 2 * 60000;

/** O gancho de teclado deve segurar bipadas? Só com o leitor em modo teclado, a opção marcada e o quiosque ativo. */
export function ganchoDeveLigar(cfg, quer) {
  return !!quer && (cfg?.leitor?.modo || "teclado") !== "serial" && cfg?.leitor?.segurarBipadas !== false;
}

export class Servico extends EventEmitter {
  constructor({ pasta, lerCat = lerCatalogo, executor = null, conferencia = null, vidro = null, lerRetrato = retratoDasComandas } = {}) {
    super();
    this.lerRetrato = lerRetrato;
    this.teste = null;
    dados.iniciar(pasta);
    this.pasta = pasta;
    this.vidro = vidro;
    this.cfg = dados.config();
    this.lerCat = lerCat;
    this.cat = null; this.erroCatalogo = null; this.lendoCatalogo = null;
    this.balanca = new Balanca();
    this.balanca.arquivoLog = path.join(pasta, "balanca.log");
    this.prato = new Prato(this.balanca, this.cfg.prato);
    this.fila = new Fila(pasta);
    this.leitor = new LeitorSerial();
    this.fluxo = new Fluxo({
      prato: this.prato,
      cfg: this.cfg.fluxo,
      catalogo: {
        produto: (c) => this.cat?.produtos.get(String(c)) || null,
        comanda: (n) => (this.cat ? this.cat.comandas.has(n) : null),
        produtoKg: () => (this.cfg.produtoKg ? this.cat?.produtos.get(String(this.cfg.produtoKg)) || null : null),
      },
      enfileirar: (p) => this.fila.adicionar(p),
      guardarPendente: (p) => this.fila.guardarPendente(p),
      pedidoDaComanda: (n, ms) => this.fila.ultimoDaComanda(n, ms),
      registrar: (ev, d) => dados.registrar(ev, d),
    });
    this.executorFixo = executor; this.conferenciaFixa = conferencia;
    this.robo = new Robo({ fila: this.fila, ...this.montarRobo(), vidro, podeUsarTela: () => this.quiosqueLivre(), motivoOcupado: () => this.motivoOcupado(), modoTela: () => this.modoDurante(), bloqueado: () => (this.teste?.rodando ? "teste das comandas em andamento (Painel > Teste)" : null), registrar: (ev, d) => dados.registrar(ev, d) });
    this.leitor.on("codigo", (c) => this.codigo(c));
    this.atualizarMarca();
  }

  /* ---------------- MARCA DO RESTAURANTE (0.3.8, Técnico > Aparência do quiosque) ----------------
   * Logo em <dados>\marca\logo-<hash>.png (o nome muda quando a logo muda) + a cor escolhida = tema do quiosque.
   * Sem logo e sem cor: as cores da Aliber, como sempre. */
  pastaMarca() { return path.join(this.pasta, "marca"); }

  atualizarMarca() {
    const m = this.cfg.marca || {};
    const nome = /^logo-[0-9a-f]{10}\.png$/.test(String(m.logo || "")) ? m.logo : "";
    const arq = nome ? path.join(this.pastaMarca(), nome) : null;
    const temLogo = !!arq && fs.existsSync(arq);
    this.marca = {
      logo: temLogo ? pathToFileURL(arq).href : null,
      placa: temLogo && corValida(m.placa) ? m.placa : "",
      boasvindas: String(m.boasvindas || "").slice(0, 80),
      tema: corValida(m.cor) ? temaDaCor(m.cor) : null,
    };
    // logos que não são mais usadas (escolhidas e trocadas) saem da pasta
    try { for (const n of fs.readdirSync(this.pastaMarca())) if (/^logo-[0-9a-f]{10}\.png$/.test(n) && n !== nome && n !== this.logoPreparada) fs.rmSync(path.join(this.pastaMarca(), n), { force: true }); } catch {}
    return this.marca;
  }

  /**
   * Logo escolhida no Técnico (main.js já abriu e reduziu a imagem): grava o PNG e lê as cores. Só vale depois de
   * "Salvar configurações" (config.marca.logo = arquivo). png = PNG até 640 px; px = RGBA da versão pequena (~100 px).
   */
  prepararLogo({ png, px, w, h }) {
    if (!png?.length || !px?.length || !w || !h) throw new Error("Não consegui ler esta imagem.");
    const nome = `logo-${crypto.createHash("sha1").update(png).digest("hex").slice(0, 10)}.png`;
    fs.mkdirSync(this.pastaMarca(), { recursive: true });
    fs.writeFileSync(path.join(this.pastaMarca(), nome), png);
    this.logoPreparada = nome;
    const p = extrairPaleta(px, w, h);
    if (!p.pixels) throw new Error("A imagem parece vazia (toda transparente ou de uma cor só).");
    dados.registrar("marca-logo", { arquivo: nome, cores: p.cores.map((c) => c.hex), transparente: p.transparente, fundo: p.fundo });
    return { arquivo: nome, dados: "data:image/png;base64," + Buffer.from(png).toString("base64"), cores: p.cores.map((c) => c.hex), cor: corSugerida(p), placa: placaDaLogo(p), transparente: p.transparente };
  }

  /** Logo salva hoje (para o Técnico mostrar a prévia). */
  logoAtual() {
    const m = this.cfg.marca || {};
    if (!/^logo-[0-9a-f]{10}\.png$/.test(String(m.logo || ""))) return null;
    try { return "data:image/png;base64," + fs.readFileSync(path.join(this.pastaMarca(), m.logo)).toString("base64"); } catch { return null; }
  }

  /** O que o quiosque recebe junto do estado: robô (barrinha), voz/sinal e a marca do restaurante. */
  completar(e) {
    e.robo = this.resumoRobo(); e.voz = this.cfg.voz; e.marca = this.marca;
    return e;
  }

  montarRobo() {
    if (this.executorFixo) return { executor: this.executorFixo, conferencia: this.conferenciaFixa || conferenciaSimulada };
    if (this.cfg.robo.modo === "pdv") {
      this.ajudante?.parar();
      this.ajudante = new AjudanteTela({ processos: this.cfg.robo.processos || "pdv_mais" });
      // gancho de teclado: bipada segurada fora do quiosque chega aqui; ajudante reabriu = religa o gancho
      this.ajudante.aoEvento = (j) => {
        if (j.evento === "codigo" && j.texto) this.bipadaSegurada(j.texto).catch(() => {});
        // bipada cortada pela troca de foco (começo no quiosque, resto no gancho): descartada; o cliente bipa de novo
        if (j.evento === "cortada") { dados.registrar("bipada-cortada", { texto: j.texto }); this.fluxo.avisar("Bipe de novo", "Não deu para ler o código inteiro."); }
      };
      this.ajudante.aoPronto = () => { this.ganchoAtivo = false; this.enviarGancho().catch(() => {}); };
      return { executor: executorTelaPdv({ ajudante: this.ajudante, registrar: (ev, d) => dados.registrar(ev, d), pastaDiag: path.join(this.pasta, "diagnostico"), atendente: () => this.cfg.robo.atendente }), conferencia: conferenciaPdv(() => this.cfg.pastaPdv) };
    }
    return { executor: executorSimulado(), conferencia: conferenciaSimulada };
  }

  /**
   * O robô pode usar a tela agora? Com o leitor em modo teclado, uma bipada durante o lançamento cairia no PDV+:
   * então só com o quiosque na tela inicial (ou "Registrado!"), balança vazia e 3 s sem nenhum evento.
   * Com o leitor em modo serial a bipada não passa pelo teclado, mas a regra continua (é rápido e mais seguro).
   */
  quiosqueLivre() { return !this.motivoOcupado(); }

  /**
   * Como o robô usa a tela no próximo lançamento (0.3.2, pedido do dono: "a tela Aguarde é realmente necessária?"):
   *  - "fundo" (padrão): o quiosque continua funcionando por cima e o robô lança por baixo, sem esperar o quiosque
   *    ficar livre. Seguro porque a bipada não chega no PDV+ (leitor serial, ou o gancho de teclado ligado e
   *    confirmado pelo ajudante) e o robô clica por MENSAGEM (não precisa que o clique atravesse o quiosque).
   *  - "aguarde": tela "Aguarde um instante", só com o quiosque livre (jeito até a 0.3.1). Reserva automática:
   *    gancho não confirmado, clique de mouse de verdade ou lançamento em fundo que falhou (próxima tentativa).
   *  - "esconder": o quiosque some durante o lançamento (opção do Técnico).
   * "vidro" das versões antigas = "fundo".
   */
  modoDurante() {
    const q = this.cfg.robo.quiosqueDurante;
    if (q === "esconder") return "esconder";
    if (q === "aguarde") return "aguarde";
    if (this.robo?.forcarAguarde) return "aguarde";
    const protegida = this.cfg.leitor.modo === "serial" || (this.ganchoAtivo === true && ganchoDeveLigar(this.cfg, this.ganchoQuer));
    if (!protegida) return "aguarde";
    if (this.robo?.executor?.cliqueReal) return "aguarde";
    return "fundo";
  }

  /** Por que o robô não pode usar a tela agora (null = pode). Aparece no painel e no relatório. */
  motivoOcupado() {
    if (this.teste?.rodando) return "teste das comandas em andamento (Painel > Teste)";
    if (this.modoTecnico?.ligado) return "modo técnico: quiosque minimizado (Ctrl+Shift+M volta)";
    if (this.painelEmUso?.()) return "atendente usando o painel";
    if (this.modoDurante() === "fundo") return null;      // o quiosque continua funcionando por cima
    const f = this.fluxo;
    const sit = f.sit || { estado: "vazia" };
    if (!(f.fase === "inicio" || f.fase === "concluido")) return `cliente usando o quiosque (${f.fase})`;
    if (!(sit.estado === "vazia" || (sit.estado === "travada" && sit.vazia))) {
      const b = this.balanca.status();
      return `balança não está vazia (${sit.estado}; leitura ${b.estado}${b.kg != null ? " " + b.kg + " kg" : ""}${b.semLeitura ? ", sem leitura" : ""})`;
    }
    const parado = Date.now() - f.ultimaAtividade;
    if (parado <= 1500) return `quiosque mexido há ${(parado / 1000).toFixed(1)} s`;   // era 3 s (velocidade, 09/12)
    return null;
  }

  iniciar() {
    this.balanca.iniciar(this.cfg.balanca);
    // prato.em é número (ms); criadoEm é texto. Antes Date.parse(número) dava NaN e a trava nunca voltava.
    const quando = (i) => (typeof i.prato.em === "number" ? i.prato.em : Date.parse(i.prato.em || i.criadoEm)) || 0;
    const ult = this.fila.itens.filter((i) => i.prato).sort((a, b) => quando(b) - quando(a))[0];
    this.prato.restaurarTrava(ult ? quando(ult) : 0, ult ? (ult.prato.brutoKg ?? ult.prato.liquidoKg) : 0);
    if (this.cfg.leitor.modo === "serial") this.leitor.iniciar(this.cfg.leitor);
    this.atualizarCatalogo().catch(() => {});
    this.timerCat = setInterval(() => this.atualizarCatalogo().catch(() => {}), ATUALIZAR_CATALOGO_MS);
    this.timer = setInterval(() => this.tick(), 250);
    this.balanca.on("leitura", () => this.tick());
    this.robo.iniciar();
  }

  /**
   * Painel > Técnico > "Detectar velocidade". A porta COM só abre em um programa por vez: se for a porta que o
   * próprio programa está lendo, ou ele já está recebendo leituras (aí a velocidade é a atual), ou fecha a
   * leitura, testa e abre de novo.
   */
  async detectarBalanca(porta, detectarFn = detectar) {
    const mesmaPorta = (a, b) => String(a || "").trim().toUpperCase() === String(b || "").trim().toUpperCase();
    const c = this.cfg.balanca, b = this.balanca;
    if (this.cfg.leitor.modo === "serial" && mesmaPorta(this.cfg.leitor.porta, porta)) {
      return { ok: false, motivo: `A porta ${porta} está configurada para o LEITOR de código de barras (modo serial). Escolha outra porta para a balança.` };
    }
    const lendoEssa = c.ativa && c.origem === "serial" && mesmaPorta(c.porta, porta);
    if (lendoEssa && b.proc && b.diag.reconhecidas > 0) {
      return { ok: true, baud: c.baud, jaLendo: true, leitura: b.ultima };
    }
    if (lendoEssa) { b.pausarParaDetectar(); await new Promise((r) => setTimeout(r, 900)); }
    try { return await detectarFn(porta); }
    finally { if (lendoEssa) b.iniciar(this.cfg.balanca); }
  }

  parar() {
    clearInterval(this.timer); clearInterval(this.timerCat);
    this.balanca.parar(); this.leitor.parar(); this.robo.parar(); this.ajudante?.parar();
  }

  tick() {
    const e = this.completar(this.comFotos(this.fluxo.tick()));
    this.emit("estado", e);
    return e;
  }

  /** O que o quiosque mostra agora (pedido pelo próprio quiosque a cada 1 s). */
  /** Evento vindo das telas (ex.: qual voz o quiosque achou) para o registro. */
  registrarEvento(ev, d) { dados.registrar(ev, d); }

  estadoQuiosque() { return this.completar({ ...this.comFotos(this.fluxo.estado()) }); }

  /**
   * Fotos do cadastro do PDV+ para o quiosque: endereço do arquivo guardado em <dados>/fotos (lerCatalogo).
   * Cria objetos novos: o pedido que vai para a fila não leva endereço de foto.
   */
  comFotos(e) {
    const url = (codigo) => {
      const f = this.cat?.produtos.get(String(codigo))?.foto;
      try { return f ? pathToFileURL(f).href : null; } catch { return null; }
    };
    if (e.bebidas?.length) e.bebidas = e.bebidas.map((b) => ({ ...b, foto: url(b.codigo) }));
    if (e.adicionado) e.adicionado = { ...e.adicionado, foto: url(e.adicionado.codigo) };
    return e;
  }

  /**
   * Barrinha do quiosque (sempre visível, para o técnico): o que o robô está fazendo agora, com o andamento
   * do lançamento, o motivo da espera e os contadores da fila.
   */
  resumoRobo() {
    const r = this.robo.estado();
    const c = this.fila.contagem();
    const recente = r.ultimo && Date.now() - r.ultimo.em < 90000 ? r.ultimo : null;
    let estado, texto, fracao = null;
    if (this.modoTecnico?.ligado) { estado = "tecnico"; texto = "Modo técnico ligado: o robô está esperando (Ctrl+Shift+M volta)"; }
    else if (r.pausado) { estado = "erro"; texto = r.retomaEmS != null ? `Robô parado: ${r.pausado} — tenta de novo sozinho em ${r.retomaEmS} s` : `Robô parado: ${r.pausado} — libere no painel (Ctrl+Shift+P)`; }
    else if (r.ocupado) { estado = "lancando"; texto = r.progresso?.texto || "Lançando…"; fracao = r.progresso?.fracao ?? null; }
    else if (r.esperandoQuiosque) { estado = "esperando"; texto = `Robô esperando: ${r.motivoEspera || "quiosque livre"}`; }
    else if ((c.aguardando || 0) > 0) { estado = "esperando"; texto = "Robô vai lançar o próximo pedido"; }
    else if (recente) { estado = recente.ok ? "ok" : "erro"; texto = recente.ok ? recente.texto : `Erro: ${recente.texto}`; }
    else { estado = "pronto"; texto = "Robô pronto"; }
    return { estado, texto, fracao, fila: (c.aguardando || 0) + (c.lancando || 0), erros: (c.erro || 0) + (c.duvida || 0), pendentes: c.pendente || 0 };
  }

  async atualizarCatalogo() {
    if (this.lendoCatalogo) return this.lendoCatalogo;
    this.lendoCatalogo = (async () => {
      try {
        this.cat = await this.lerCat(this.cfg.pastaPdv, { pastaFotos: path.join(this.pasta, "fotos") });
        this.erroCatalogo = null;
        if (this.cat?.erroFotos && this.cat.erroFotos !== this.ultimoErroFotos) dados.registrar("fotos-erro", this.cat.erroFotos);
        this.ultimoErroFotos = this.cat?.erroFotos || null;
      }
      catch (e) { this.erroCatalogo = e.message; dados.registrar("catalogo-erro", e.message); }
      finally { this.lendoCatalogo = null; }
    })();
    return this.lendoCatalogo;
  }

  /** Código lido (teclado ou serial). Produto que não está no catálogo: relê o banco uma vez (pode ser cadastro novo). */
  async codigo(texto) {
    const t = String(texto || "").trim();
    if (!t) return;
    const c = classificar(t, this.cfg.fluxo);
    const ehProdutoNovo = this.cat && c?.tipo === "produto" && !this.cat.produtos.has(t);
    if (ehProdutoNovo && Date.now() - this.cat.lidoEm > 10000) await this.atualizarCatalogo();
    const e = this.completar(this.comFotos(this.fluxo.codigo(t)));
    this.emit("estado", e);
    return e;
  }

  configurar(nova) {
    const antiga = this.cfg;
    this.cfg = dados.salvarConfig(nova);
    this.prato.configurar(this.cfg.prato);
    this.fluxo.configurar(this.cfg.fluxo);
    if (JSON.stringify(antiga.balanca) !== JSON.stringify(this.cfg.balanca)) this.balanca.iniciar(this.cfg.balanca);
    const leitorMudou = JSON.stringify(antiga.leitor) !== JSON.stringify(this.cfg.leitor);
    if (leitorMudou) {
      if (this.cfg.leitor.modo === "serial") this.leitor.iniciar(this.cfg.leitor); else this.leitor.parar();
    }
    if (antiga.robo.modo !== this.cfg.robo.modo) this.robo.trocar(this.montarRobo());
    if (leitorMudou || antiga.robo.modo !== this.cfg.robo.modo) this.enviarGancho().catch(() => {});
    if (antiga.pastaPdv !== this.cfg.pastaPdv) this.atualizarCatalogo().catch(() => {});
    this.logoPreparada = null;
    this.atualizarMarca();
    return this.cfg;
  }

  /**
   * GANCHO DE TECLADO (Galpão 10/12: com o leitor em modo teclado, as bipadas iam para a busca de comandas do
   * PDV+). Com o quiosque na tela e o foco em outro programa (o PDV+ durante o lançamento, ou foco perdido), o
   * ajudante segura as teclas do leitor e manda o código para cá (`bipadaSegurada`): nunca é digitado no PDV+.
   * main.js informa a janela do quiosque e desliga no modo técnico (o ajudante também não segura nada com o
   * quiosque escondido). Leitor serial ou Técnico > "segurar bipadas" desmarcado = gancho desligado.
   */
  gancho({ hwnd, ligado } = {}) {
    if (hwnd) this.hwndQuiosque = String(hwnd);
    if (typeof ligado === "boolean") this.ganchoQuer = ligado;
    return this.enviarGancho();
  }

  async enviarGancho() {
    if (!this.ajudante || process.platform !== "win32" || !this.hwndQuiosque) return false;
    const ligado = ganchoDeveLigar(this.cfg, this.ganchoQuer);
    try {
      const r = await this.ajudante.cmd({ cmd: "gancho", hwnd: this.hwndQuiosque, ligado }, 8000);
      if (ligado && !r.ok && this.ultimoErroGancho !== r.gancho) dados.registrar("gancho-erro", { erro: r.gancho });
      this.ultimoErroGancho = r.ok ? null : r.gancho;
      // lançamento em segundo plano só com o gancho CONFIRMADO segurando as bipadas (ver modoDurante)
      this.ganchoAtivo = !!(ligado && r.ok && r.ligado);
      return !!r.ok;
    } catch { this.ganchoAtivo = false; return false; }
  }

  /** Bipada que o gancho segurou (ia para o PDV+): entra no quiosque como qualquer outra e fica no registro. */
  bipadaSegurada(texto) {
    dados.registrar("bipada-segurada", { texto });
    return this.codigo(texto);
  }

  /** Traz o quiosque de volta para frente com foco (depois do robô o Windows pode deixar o foco no PDV+). */
  async focarJanela(hwnd) {
    if (!this.ajudante || process.platform !== "win32") return false;
    try { const r = await this.ajudante.cmd({ cmd: "focar", hwnd: String(hwnd) }, 8000); return !!r.ok; } catch { return false; }
  }

  /** Recoloca a janela (quiosque) no topo das "sempre por cima", acima da barra de tarefas do Windows. */
  async porCimaJanela(hwnd) {
    if (!this.ajudante || process.platform !== "win32") return false;
    try { const r = await this.ajudante.cmd({ cmd: "topo", hwnd: String(hwnd) }, 3000); return !!r.ok; } catch { return false; }
  }

  /** Diagnóstico do robô: mostra o que ele enxerga no PDV+ agora, sem clicar nem digitar. */
  async diagnosticarRobo() {
    if (this.robo.ocupado) throw new Error("O robô está lançando agora. Tente daqui a pouco.");
    const ex = this.cfg.robo.modo === "pdv" ? this.robo.executor : this.montarRoboPdvSoParaOlhar();
    this.vidro?.ligar();
    try { return await ex.diagnosticar(); }
    finally { this.vidro?.desligar(); if (ex !== this.robo.executor) ex.parar?.(); }
  }

  montarRoboPdvSoParaOlhar() {
    const aj = new AjudanteTela({ processos: this.cfg.robo.processos || "pdv_mais" });
    return executorTelaPdv({ ajudante: aj, pastaDiag: path.join(this.pasta, "diagnostico") });
  }

  /** Pasta com relatório, fila, registros e fotos (o app compacta em .zip). */
  relatorio(destino, versao) {
    return gerarRelatorio({ pastaDados: this.pasta, destino, versao, cfg: this.cfg, painel: this.painel(), fila: this.fila });
  }

  /* ---------------- TESTE DAS COMANDAS (0.3.4, Painel > Teste) ----------------
   * Depois do erro da comanda 53 no Galpão (16/12: o número do campo saía "sal" no OCR e o robô nunca apertava
   * Enter), o robô passou a conferir pelo TÍTULO. Este teste prova isso no PC de verdade: abre cada comanda
   * cadastrada no PDV+ como num lançamento e sai SEM SALVAR (não digita produto, não aperta Salvar). Confere no banco
   * (cópia) que nenhuma comanda mudou: depois das 3 primeiras (se o PDV+ guardar algo ao abrir e sair, para na hora)
   * e no fim. O robô da fila espera enquanto o teste roda. Resultado em <dados>/teste-comandas.json e no relatório.
   */
  arquivoTeste() { return path.join(this.pasta, "teste-comandas.json"); }

  resumoTeste() {
    let t = this.teste;
    if (!t) {
      if (this.testeSalvo === undefined) { try { this.testeSalvo = JSON.parse(fs.readFileSync(this.arquivoTeste(), "utf8")); } catch { this.testeSalvo = null; } }
      t = this.testeSalvo;
      if (!t) return null;
    }
    const { parar, ...resto } = t;
    return { ...resto, ok: t.resultados.filter((r) => r.ok).length, falhas: t.resultados.filter((r) => !r.ok).length,
      peloTitulo: t.resultados.filter((r) => r.ok && r.campo === "título").length };
  }

  async iniciarTesteComandas({ confirmar = false } = {}) {
    if (this.teste?.rodando) throw new Error("O teste já está rodando.");
    if (this.cfg.robo.modo !== "pdv") throw new Error("O robô está em SIMULAÇÃO (Técnico > Robô): o teste precisa do robô no PDV+.");
    if (this.robo.ocupado) throw new Error("O robô está lançando um pedido agora. Tente daqui a pouco.");
    if (!this.cat) await this.atualizarCatalogo();
    if (!this.cat) throw new Error(this.erroCatalogo || "Não consegui ler o cadastro do PDV+.");
    const numeros = [...this.cat.comandas].map(Number).filter((n) => n > 0).sort((a, b) => a - b);
    if (!numeros.length) throw new Error("O PDV+ não tem comandas cadastradas.");
    const antes = await this.lerRetrato(this.cfg.pastaPdv);
    const abertas = Object.entries(antes).filter(([, v]) => v.aberta).map(([n]) => Number(n)).sort((a, b) => a - b);
    if (abertas.length && !confirmar) return { confirmar: true, abertas, total: numeros.length };
    this.teste = { rodando: true, parar: false, inicio: new Date().toISOString(), fim: null, total: numeros.length, feitos: 0, atual: null,
      resultados: [], abertasAntes: abertas, mudancas: null, motivoFim: null };
    dados.registrar("teste-comandas-inicio", { total: numeros.length, abertas });
    this.testeRodando = this.rodarTeste(numeros, antes);
    return { iniciado: true, total: numeros.length };
  }

  pararTesteComandas() { if (this.teste?.rodando) this.teste.parar = true; return !!this.teste?.rodando; }

  async rodarTeste(numeros, antes) {
    const T = this.teste, ex = this.robo.executor;
    try {
      for (const [i, n] of numeros.entries()) {
        if (T.parar) { T.motivoFim = "parado pelo técnico"; break; }
        while (this.robo.ocupado) await new Promise((r) => setTimeout(r, 300));   // um lançamento que já tinha começado
        T.atual = n;
        const modo = this.modoDurante();
        ex.prepararTela?.(modo);
        this.vidro?.ligar(modo);
        let r;
        try { r = await ex.testarComanda(n); }
        catch (e) { r = { ok: false, numero: n, erro: e.message, parar: true }; }
        finally { this.vidro?.desligar(modo); }
        T.resultados.push({ numero: n, ok: !!r.ok, ms: r.ms ?? null, campo: r.campo || null, repeticoes: r.repeticoes || 0, erro: r.erro || null });
        T.feitos = i + 1;
        if (!r.ok) dados.registrar("teste-comanda-falhou", { numero: n, erro: r.erro, foto: r.foto || null, trilha: r.trilha });
        if (r.parar) { T.motivoFim = "parou: " + r.erro; break; }
        if (i === Math.min(2, numeros.length - 1)) {
          // as 3 primeiras: abrir e sair sem salvar deixou alguma coisa no PDV+? (comanda aberta vazia, item...)
          const d = diferencasComandas(antes, await this.lerRetrato(this.cfg.pastaPdv)).filter((x) => numeros.slice(0, i + 1).includes(x.numero));
          if (d.length) { T.mudancas = d; T.motivoFim = "o PDV+ guardou alguma coisa ao abrir e sair das comandas testadas: teste parado"; break; }
        }
      }
      if (!T.motivoFim) T.motivoFim = "concluído";
      if (!T.mudancas) {
        try {
          // só as comandas que o teste abriu (outra mudança pode ser de outro aparelho do restaurante)
          const testadas = new Set(T.resultados.map((r) => r.numero));
          T.mudancas = diferencasComandas(antes, await this.lerRetrato(this.cfg.pastaPdv)).filter((x) => testadas.has(x.numero));
        } catch (e) { T.erroBanco = e.message; }
      }
    } catch (e) { T.motivoFim = "erro no teste: " + e.message; }
    finally {
      T.rodando = false; T.atual = null; T.fim = new Date().toISOString();
      const resumo = this.resumoTeste();
      try { fs.writeFileSync(this.arquivoTeste(), JSON.stringify({ ...T, parar: undefined }, null, 2)); } catch {}
      dados.registrar("teste-comandas-fim", { motivo: T.motivoFim, total: T.total, feitos: T.feitos, ok: resumo.ok, falhas: resumo.falhas, peloTitulo: resumo.peloTitulo, mudancas: (T.mudancas || []).map((m) => m.numero) });
      this.emit("teste", resumo);
    }
  }

  /** Painel do atendente / técnico. */
  painel() {
    const kg = this.cfg.produtoKg ? this.cat?.produtos.get(String(this.cfg.produtoKg)) : null;
    return {
      quiosque: this.fluxo.estado(),
      balanca: this.balanca.status(),
      leitor: this.cfg.leitor.modo === "serial" ? this.leitor.status() : { modo: "teclado" },
      robo: this.robo.estado(),
      fila: this.fila.listar({ ativos: true }),
      historico: this.fila.listar().filter((i) => ["conferido", "descartado"].includes(i.status)).slice(0, 50),
      contagem: this.fila.contagem(),
      catalogo: this.cat ? { produtos: this.cat.totalProdutos, codigosBarras: this.cat.codigosBarras, comandas: this.cat.comandas.size, fotos: this.cat.fotos || 0, lidoEm: this.cat.lidoEm } : null,
      erroCatalogo: this.erroCatalogo,
      produtoKg: kg ? { codigo: kg.codigo, nome: kg.nome, preco: kg.preco, unidade: kg.unidade } : null,
      modoTecnico: this.modoTecnico || null,
      testeComandas: this.resumoTeste(),
    };
  }
}
