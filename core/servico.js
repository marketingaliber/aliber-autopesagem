// SERVIÇO — liga balança, prato, fluxo do quiosque, fila, robô, leitor e catálogo do PDV+.
// Roda no processo principal do Electron (e nos testes, sem Electron).
import { EventEmitter } from "node:events";
import * as dados from "./dados.js";
import { Balanca } from "./balanca.js";
import { Prato } from "./prato.js";
import { Fluxo, classificar } from "./fluxo.js";
import { Fila } from "./fila.js";
import { Robo, executorSimulado, conferenciaPdv, conferenciaSimulada } from "./robo.js";
import { executorTelaPdv, AjudanteTela } from "./telapdv.js";
import { LeitorSerial } from "./leitor.js";
import { lerCatalogo } from "./pdv.js";
import { gerarRelatorio } from "./relatorio.js";
import path from "node:path";

const ATUALIZAR_CATALOGO_MS = 2 * 60000;

export class Servico extends EventEmitter {
  constructor({ pasta, lerCat = lerCatalogo, executor = null, conferencia = null, vidro = null } = {}) {
    super();
    dados.iniciar(pasta);
    this.pasta = pasta;
    this.vidro = vidro;
    this.cfg = dados.config();
    this.lerCat = lerCat;
    this.cat = null; this.erroCatalogo = null; this.lendoCatalogo = null;
    this.balanca = new Balanca();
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
      registrar: (ev, d) => dados.registrar(ev, d),
    });
    this.executorFixo = executor; this.conferenciaFixa = conferencia;
    this.robo = new Robo({ fila: this.fila, ...this.montarRobo(), vidro, podeUsarTela: () => this.quiosqueLivre(), motivoOcupado: () => this.motivoOcupado(), registrar: (ev, d) => dados.registrar(ev, d) });
    this.leitor.on("codigo", (c) => this.codigo(c));
  }

  montarRobo() {
    if (this.executorFixo) return { executor: this.executorFixo, conferencia: this.conferenciaFixa || conferenciaSimulada };
    if (this.cfg.robo.modo === "pdv") {
      this.ajudante?.parar();
      this.ajudante = new AjudanteTela({ processos: this.cfg.robo.processos || "pdv_mais" });
      return { executor: executorTelaPdv({ ajudante: this.ajudante, registrar: (ev, d) => dados.registrar(ev, d), pastaDiag: path.join(this.pasta, "diagnostico") }), conferencia: conferenciaPdv(() => this.cfg.pastaPdv) };
    }
    return { executor: executorSimulado(), conferencia: conferenciaSimulada };
  }

  /**
   * O robô pode usar a tela agora? Com o leitor em modo teclado, uma bipada durante o lançamento cairia no PDV+:
   * então só com o quiosque na tela inicial (ou "Registrado!"), balança vazia e 3 s sem nenhum evento.
   * Com o leitor em modo serial a bipada não passa pelo teclado, mas a regra continua (é rápido e mais seguro).
   */
  quiosqueLivre() { return !this.motivoOcupado(); }

  /** Por que o robô não pode usar a tela agora (null = pode). Aparece no painel e no relatório. */
  motivoOcupado() {
    const f = this.fluxo;
    const sit = f.sit || { estado: "vazia" };
    if (!(f.fase === "inicio" || f.fase === "concluido")) return `cliente usando o quiosque (${f.fase})`;
    if (!(sit.estado === "vazia" || (sit.estado === "travada" && sit.vazia))) {
      const b = this.balanca.status();
      return `balança não está vazia (${sit.estado}; leitura ${b.estado}${b.kg != null ? " " + b.kg + " kg" : ""}${b.semLeitura ? ", sem leitura" : ""})`;
    }
    const parado = Date.now() - f.ultimaAtividade;
    if (parado <= 3000) return `quiosque mexido há ${(parado / 1000).toFixed(1)} s`;
    return null;
  }

  iniciar() {
    this.balanca.iniciar(this.cfg.balanca);
    const ult = this.fila.itens.filter((i) => i.prato).map((i) => Date.parse(i.prato.em || i.criadoEm)).sort((a, b) => b - a)[0];
    this.prato.restaurarTrava(ult);
    if (this.cfg.leitor.modo === "serial") this.leitor.iniciar(this.cfg.leitor);
    this.atualizarCatalogo().catch(() => {});
    this.timerCat = setInterval(() => this.atualizarCatalogo().catch(() => {}), ATUALIZAR_CATALOGO_MS);
    this.timer = setInterval(() => this.tick(), 250);
    this.balanca.on("leitura", () => this.tick());
    this.robo.iniciar();
  }

  parar() {
    clearInterval(this.timer); clearInterval(this.timerCat);
    this.balanca.parar(); this.leitor.parar(); this.robo.parar(); this.ajudante?.parar();
  }

  tick() {
    const e = this.fluxo.tick();
    this.emit("estado", e);
    return e;
  }

  async atualizarCatalogo() {
    if (this.lendoCatalogo) return this.lendoCatalogo;
    this.lendoCatalogo = (async () => {
      try { this.cat = await this.lerCat(this.cfg.pastaPdv); this.erroCatalogo = null; }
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
    const e = this.fluxo.codigo(t);
    this.emit("estado", e);
    return e;
  }

  configurar(nova) {
    const antiga = this.cfg;
    this.cfg = dados.salvarConfig(nova);
    this.prato.configurar(this.cfg.prato);
    this.fluxo.configurar(this.cfg.fluxo);
    if (JSON.stringify(antiga.balanca) !== JSON.stringify(this.cfg.balanca)) this.balanca.iniciar(this.cfg.balanca);
    if (JSON.stringify(antiga.leitor) !== JSON.stringify(this.cfg.leitor)) {
      if (this.cfg.leitor.modo === "serial") this.leitor.iniciar(this.cfg.leitor); else this.leitor.parar();
    }
    if (antiga.robo.modo !== this.cfg.robo.modo) this.robo.trocar(this.montarRobo());
    if (antiga.pastaPdv !== this.cfg.pastaPdv) this.atualizarCatalogo().catch(() => {});
    return this.cfg;
  }

  /** Traz o quiosque de volta para frente com foco (depois do robô o Windows pode deixar o foco no PDV+). */
  async focarJanela(hwnd) {
    if (!this.ajudante || process.platform !== "win32") return false;
    try { const r = await this.ajudante.cmd({ cmd: "focar", hwnd: String(hwnd) }, 8000); return !!r.ok; } catch { return false; }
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
      catalogo: this.cat ? { produtos: this.cat.totalProdutos, codigosBarras: this.cat.codigosBarras, comandas: this.cat.comandas.size, lidoEm: this.cat.lidoEm } : null,
      erroCatalogo: this.erroCatalogo,
      produtoKg: kg ? { codigo: kg.codigo, nome: kg.nome, preco: kg.preco, unidade: kg.unidade } : null,
    };
  }
}
