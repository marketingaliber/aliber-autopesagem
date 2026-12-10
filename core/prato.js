// PRATO NA BALANÇA — decide quando o peso está pronto para ser registrado e trava até o prato sair.
//
// Veio do Aliber PDV (src/pesagem.js), sem a parte de vendas: aqui só se observa a balança.
//   - só registra com o peso parado (estável) pelo tempo configurado, com leituras recentes;
//   - depois de registrar, fica TRAVADA até o prato sair. "Saiu" = leitura abaixo do mínimo, quadro em
//     branco, ou silêncio da balança que não transmite com o prato vazio (Prix 3 em "L");
//   - balança que responde até vazia e ficou muda = desligada/cabo solto: continua travada e avisa;
//   - peso negativo = tara ou fora do zero: bloqueia até voltar ao zero;
//   - qualquer problema (sobrecarga, erro, leitura absurda) nunca registra.
// Dois pratos de peso idêntico são dois pratos: o que separa um do outro é o prato ter saído, nunca o peso.

const PROBLEMAS = {
  erro: "Balança sem comunicação",
  "sem-resposta": "A balança parou de responder",
  desconectada: "Balança sem comunicação",
  desligada: "Balança desligada nas configurações",
  sobrecarga: "Peso acima da capacidade da balança",
  "fora-da-faixa": "Leitura da balança fora do normal",
  detectando: "Técnico testando a balança (Detectar velocidade)",
};

export const PADRAO_PRATO = {
  minimoGramas: 50,        // abaixo disso a balança está "vazia"
  taraGramas: 0,           // peso do prato descontado
  toleranciaGramas: 5,     // variação aceita para considerar parado
  estabilidadeMs: 2000,
  minLeituras: 3,
  acomodacaoMs: 1000,      // tempo para o cliente tirar a mão e a comida assentar
};

const r3 = (v) => Math.round(v * 1000) / 1000;

export class Prato {
  constructor(balanca, cfg = {}) {
    this.balanca = balanca;
    this.cfg = { ...PADRAO_PRATO, ...cfg };
    this.travada = false;       // registrou e o prato ainda não saiu
    this.alertaTara = false;    // viu peso negativo: precisa voltar ao zero
    this.carregadaDesde = 0;    // quando o prato chegou na balança
    this.ultimo = null;         // último prato registrado
  }

  configurar(cfg) { this.cfg = { ...PADRAO_PRATO, ...cfg }; }

  minimoKg() { return ((this.cfg.minimoGramas || 0) + (this.cfg.taraGramas || 0)) / 1000; }

  /** O prato saiu? "certo", "tara" (negativo) ou null. */
  saiu(st) {
    if (st.estado === "sem-resposta") return null;
    if (st.semLeitura) return "certo";
    // Prix 3 (muda com o prato vazio): o prato saindo manda 1-2 quadros CAINDO e a balança cala. Calada por pouco
    // mais de 1 s logo depois de um quadro bem abaixo do prato registrado = o prato saiu. Com a espera de 2,5 s, um
    // prato novo posto antes disso (troca rápida de prato) era tomado pelo anterior, ainda travado, e NUNCA era
    // pesado (backtest de 10/12, semente 46). Falha de comunicação com o prato parado não passa: o último quadro
    // seria o peso do próprio prato, não um quadro caindo.
    if (this.travada && this.ultimo && st.estado === "ok" && !st.mandaVazio && st.kg != null && st.idadeMs != null) {
      const curto = Math.max(1000, 2 * (this.balanca.buracoMaxMs?.() || 600));
      if (st.idadeMs >= curto && st.kg < 0.6 * (this.ultimo.brutoKg || 0)) { this.quadroVelho = Date.now() - st.idadeMs; return "certo"; }
    }
    if (st.estado === "vazia") return "certo";
    if (st.estado === "ok") return st.kg < this.minimoKg() ? "certo" : null;
    if (st.estado === "negativo") return "tara";
    return null;
  }

  /**
   * Soltou a trava pelo "quadro caindo + balança calada" (ver saiu): esse último quadro (o prato no meio do
   * caminho) NÃO é um prato novo — a balança conta como vazia até chegar um quadro novo. Sem isso o quadro velho
   * virava "pesando" e a comanda bipada naquela hora ia para o prato do PRÓXIMO cliente (backtest, semente 401577).
   */
  semQuadroVelho(st) {
    if (this.quadroVelho == null) return st;
    const em = st.idadeMs != null ? Date.now() - st.idadeMs : null;
    if (em != null && Math.abs(em - this.quadroVelho) <= 2) return { ...st, semLeitura: true };
    this.quadroVelho = null;
    return st;
  }

  /** Atualiza as travas. Chamar a cada leitura e periodicamente. */
  acompanhar(st = this.balanca.status()) {
    st = this.semQuadroVelho(st);
    const temPeso = st.estado === "instavel" || (st.estado === "ok" && !st.semLeitura && st.kg >= this.minimoKg());
    if (temPeso && !this.carregadaDesde) this.carregadaDesde = Date.now();
    if (!temPeso && st.estado !== "ilegivel") this.carregadaDesde = 0;
    const r = this.saiu(st);
    if (r) this.travada = false;
    if (r && this.quadroVelho != null) { st = this.semQuadroVelho(st); this.carregadaDesde = 0; }
    if (r === "tara") this.alertaTara = true;
    if (this.alertaTara && (st.semLeitura || st.estado === "vazia" || (st.estado === "ok" && st.kg < this.minimoKg()))) this.alertaTara = false;
    return st;
  }

  /**
   * Situação atual:
   *   estado: "problema" | "tara" | "vazia" | "travada" | "estabilizando" | "estavel"
   *   liquidoKg, brutoKg, progresso (0..1), problema (texto)
   */
  situacao() {
    const st = this.acompanhar();
    const cfg = this.cfg;
    const problema = PROBLEMAS[st.estado] ? (st.erro && st.estado !== "sobrecarga" ? `${PROBLEMAS[st.estado]}: ${st.erro}` : PROBLEMAS[st.estado]) : null;
    const brutoKg = st.estado === "ok" && !st.semLeitura ? st.kg : null;
    const liquidoKg = brutoKg == null ? null : r3(Math.max(0, brutoKg - (cfg.taraGramas || 0) / 1000));
    const vazia = !problema && (st.semLeitura || st.estado === "vazia" || (brutoKg != null && brutoKg < this.minimoKg()));
    const base = { brutoKg, liquidoKg, progresso: 0, problema, balanca: st };
    if (problema) return { ...base, estado: "problema" };
    if (this.travada) return { ...base, estado: "travada", vazia };
    if (this.alertaTara) return { ...base, estado: "tara" };
    if (vazia) return { ...base, estado: "vazia", liquidoKg: null };
    if (st.estado === "negativo") return { ...base, estado: "tara" };
    const tol = (cfg.toleranciaGramas || 5) / 1000;
    const est = brutoKg != null ? this.balanca.estabilidade(tol) : { ms: 0, leituras: 0 };
    const precisaMs = cfg.estabilidadeMs || 2000;
    const naBalancaMs = this.carregadaDesde ? Date.now() - this.carregadaDesde : 0;
    const estavel = est.ms >= precisaMs && est.leituras >= (cfg.minLeituras || 1) && naBalancaMs >= precisaMs + (cfg.acomodacaoMs || 0);
    const progresso = estavel ? 1 : Math.min(0.95, Math.min(est.ms / precisaMs, naBalancaMs / (precisaMs + (cfg.acomodacaoMs || 0))));
    return { ...base, estado: estavel ? "estavel" : "estabilizando", progresso };
  }

  /** Registra o prato que está parado na balança e trava até ele sair. */
  capturar() {
    const s = this.situacao();
    if (s.estado !== "estavel") throw new Error("O peso ainda não está estável.");
    this.travada = true;
    this.ultimo = { liquidoKg: s.liquidoKg, brutoKg: s.brutoKg, em: Date.now() };
    return this.ultimo;
  }

  /**
   * Programa reabriu até 10 min depois de registrar um prato: se ele ainda estiver na balança, não registra de
   * novo (trava até a balança esvaziar). Peso igual NÃO decide nada: dois pratos iguais são dois pratos.
   */
  restaurarTrava(ultimoEm, ultimoKg) {
    if (ultimoKg > 0) this.ultimo = { liquidoKg: ultimoKg, brutoKg: ultimoKg, em: ultimoEm || 0 };
    if (ultimoEm && Date.now() - ultimoEm < 10 * 60000) this.travada = true;
  }

  /** Atendente liberou na mão (ex.: balança zerada com o prato em cima). */
  liberar() { this.travada = false; this.alertaTara = false; }

  // testes: finge que o prato chegou há mais tempo
  _envelhecer(ms) { if (this.carregadaDesde) this.carregadaDesde -= ms; }
}
