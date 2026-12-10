// "PDV+ de mentira" para testar o robô no Linux: imita a tela Comandas do PDV+ 20.4.0 como ela foi vista no
// computador do cliente (posições em pixels com a janela em x=18, y=41, escala 100%) e responde aos mesmos
// comandos do ajudante PowerShell (janela, frente, ocr, clicar, teclas, texto).
const palavra = (t, x, y, w = t.length * 9, h = 16) => ({ t, x, y, w, h });
function linha(texto, x, y) {
  const p = []; let cx = x;
  for (const t of texto.split(" ")) { p.push(palavra(t, cx, y)); cx += t.length * 9 + 6; }
  return { t: texto, p };
}
const perto = (x, y, a, b, raio = 22) => Math.abs(x - a) <= raio && Math.abs(y - b) <= raio;

export class PdvFalso {
  constructor({ comandas = [1, 2, 3, 5, 12], produtos = [], tela = "lista", aberto = true } = {}) {
    this.comandas = new Set(comandas);
    this.produtos = produtos;           // { nome, barras, kg:boolean, categoria }
    this.tela = tela; this.anterior = null; this.numero = null;
    this.busca = { aberta: false, texto: "" }; this.foco = null; this.selecionado = false;
    this.categoria = "Todos"; this.itens = []; this.salvos = {}; this.digitos = "1000";
    this.aberto = aberto; this.log = [];
  }

  aviso(t) { this.anterior = this.tela; this.tela = "aviso"; this.textoAviso = t; }

  // campo Identificador como o OCR do PC lê: cursor no fim ("|" ou "1"); umComoI = o "1" do PDV+ sai como "I"
  // (Galpão 09/12 21h: "11" + cursor lido "III")
  textoCampo() {
    const cursor = this.cursorComoUm ? (this.umComoI ? "I" : "1") : this.cursorNoOcr ? "|" : "";
    return (this.umComoI ? this.campo.replace(/1/g, "I") : this.campo) + cursor;
  }

  ocr() {
    // carregando = N leituras de "Carregando atendimento..." (1 linha só) depois do Enter que abre a comanda
    if (this.carregandoRestante > 0) { this.carregandoRestante--; return [linha("Carregando atendimento...", 520, 330)]; }
    const L = [];
    const titulo = (t) => L.push(linha(t, 90, 60));
    if (this.tela === "inicio") { L.push(linha("Aliber Sistema", 266, 66)); L.push(linha("Vendas", 286, 126)); L.push(linha("Totais em caixa", 676, 126)); L.push(linha("Caixa Comandas Delivery Estoque Produtos", 288, 412)); }
    if (this.tela === "lista" || (this.tela === "aviso" && this.anterior === "lista")) { titulo("Comandas"); if (this.foco === "id" && this.campo) { L.push(linha("Identificador", 54, 100)); L.push(linha(this.textoCampo(), 54, 124)); } else L.push(linha("Identificador", 54, 120));  L.push(linha("Buscar", 1192, 120)); }
    const naComanda = ["comanda", "quantidade", "descartar"].includes(this.tela) || (this.tela === "aviso" && this.anterior === "comanda");
    if (naComanda) {
      titulo(`Comanda ${this.numero}`);
      // PDV+ 20.5.2 no PC do Galpão: o OCR não lê o "1x" (semUmX)
      if (!this.busca.aberta) { if (!this.semUmX) L.push(linha("1x", 512, 108)); }
      else {
        // xNaBusca: o "X" que fecha a busca fica no lugar da lupa; buscaColada: o texto começa logo depois do ícone
        // (Galpão 10/12, "ALMOÇO" a ~17 px da lupa); buscaSomeNaLeitura: N leituras em que o OCR não pega o texto
        if (this.xNaBusca) L.push(linha("X", 40, 108));
        if (this.buscaSomeNaLeitura > 0) this.buscaSomeNaLeitura--;
        else L.push(linha(this.busca.texto || "Busque um produto", this.buscaColada ? 58 : 66, 108));
      }
      L.push(linha("Todos Adicionais Bebidas Geral", 70, 162));
      if (this.itens.length) L.push(linha("Itens vendidos", 746, 72));
      L.push(linha("CTRL+S - Salvar", 802, 676));
    }
    if (this.tela === "quantidade") {
      L.push(linha("Quantidade", 612, 222));
      L.push(linha((Number(this.digitos || "0") / 1000).toFixed(3).replace(".", ","), 618, 248));
      L.push(linha("CANCELAR CONFIRMAR", 650, 598));
    }
    if (this.tela === "descartar") { L.push(linha("Descartar operação e sair do caixa?", 38, 640)); L.push(linha("Cancelar", 300, 686)); L.push(linha("Descartar e sair", 888, 686)); }
    if (this.tela === "aviso") { L.push(linha("Ops!", 534, 330)); L.push(linha(this.textoAviso, 534, 376)); L.push(linha("OK", 745, 428)); }
    return L;
  }

  achar(termo) {
    const t = termo.trim();
    if (/^2\d{12}$/.test(t)) return "etiquetadora";
    const lista = this.produtos.filter((p) => this.categoria === "Todos" || p.categoria === this.categoria);
    return lista.find((p) => p.barras === t) || lista.find((p) => p.nome.toUpperCase().includes(t.toUpperCase())) || null;
  }

  tecla(k) {
    this.log.push("tecla " + k);
    if (k === "ctrl+a") { this.selecionado = true; return; }
    if (this.tela === "aviso") return;   // no PDV+ de verdade o aviso não fecha no Enter: só clicando em OK
    if (this.tela === "quantidade") {
      if (this.qtdSemTeclado && /^\d$/.test(k)) return;   // PDV+ 20.5.2: números do teclado não entram (só na tela)
      if (k === "back") this.digitos = this.digitos.slice(0, -1);
      else if (/^\d$/.test(k)) this.digitos = (this.digitos + k).replace(/^0+/, "");
      else if (k === "esc") this.tela = "comanda";
      else if (k === "enter") { this.itens.push({ nome: this.produtoQtd.nome, qtd: Number(this.digitos || "0") / 1000 }); this.tela = "comanda"; }
      return;
    }
    // PDV+ 20.5.2: no campo Identificador só tecla de verdade (VK) entra; texto unicode é ignorado
    if (this.tela === "lista" && this.foco === "id" && /^\d$/.test(k)) { this.campo = (this.selecionado ? "" : this.campo || "") + k; this.selecionado = false; return; }
    if (this.tela === "lista" && this.foco === "id" && k === "back") { this.campo = this.selecionado ? "" : (this.campo || "").slice(0, -1); this.selecionado = false; return; }
    if (this.tela === "comanda" && this.busca.aberta && this.foco === "busca" && k === "back") { this.busca.texto = this.selecionado ? "" : this.busca.texto.slice(0, -1); this.selecionado = false; return; }
    if (this.tela === "comanda" && this.busca.aberta && this.foco === "busca" && /^\d$/.test(k)) { this.busca.texto = (this.selecionado ? "" : this.busca.texto) + k; this.selecionado = false; return; }
    if (this.tela === "lista" && k === "enter" && this.foco === "id") {
      const n = Number(this.campo);
      if (!this.comandas.has(n)) return this.aviso("Comanda não encontrada.");
      this.tela = "comanda"; this.numero = n; this.itens = []; this.busca = { aberta: false, texto: "" }; this.campo = "";
      this.carregandoRestante = this.carregando || 0; return;
    }
    if (this.tela === "comanda") {
      if (k === "ctrl+s") { (this.salvos[this.numero] ||= []).push(...this.itens); this.itens = []; this.tela = "lista"; this.foco = null; return; }
      if (k === "enter" && this.busca.aberta && this.foco === "busca") {
        const p = this.achar(this.busca.texto);
        if (p === "etiquetadora") return this.aviso("Balança etiquetadora não habilitada nas configurações.");
        if (!p) return this.aviso("Nenhum produto encontrado.");
        if (p.kg) { this.produtoQtd = p; this.digitos = "1000"; this.tela = "quantidade"; return; }
        this.itens.push({ nome: p.nome, qtd: 1 }); this.busca = { aberta: false, texto: "" }; this.foco = null;
      }
    }
  }

  texto(t) {
    this.log.push("texto " + t);
    // (PDV+ 20.5.2 ignora texto unicode no campo Identificador)
    if (this.tela === "comanda" && this.busca.aberta && this.foco === "busca") this.busca.texto = (this.selecionado ? "" : this.busca.texto) + t;
    this.selecionado = false;
  }

  clicar(x, y) {
    this.log.push(`clicar ${x},${y}`);
    // teclado de quantidade NA TELA (PDV+ 20.5.2): botões em volta do rótulo "Quantidade" (cx 657, cy 230 aqui)
    if (this.tela === "quantidade") {
      const qx = 657, qy = 230, col = [-109, 0, 108], lin = [99, 167, 235, 303];
      const mapa = [["1", "2", "3"], ["4", "5", "6"], ["7", "8", "9"], [null, "0", "back"]];
      for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) {
        if (!perto(x, y, qx + col[c], qy + lin[r], 25)) continue;
        const k = mapa[r][c];
        if (k === "back") this.digitos = this.digitos.slice(0, -1); else if (k) this.digitos = (this.digitos + k).replace(/^0+/, "");
        return;
      }
      if (perto(x, y, 686, 606, 30)) { this.tela = "comanda"; return; }                                   // CANCELAR
      if (perto(x, y, 768, 606, 30)) { this.itens.push({ nome: this.produtoQtd.nome, qtd: Number(this.digitos || "0") / 1000 }); this.tela = "comanda"; return; }   // CONFIRMAR
      return;
    }
    if (this.tela === "aviso") { if (perto(x, y, 754, 436, 25)) this.tela = this.anterior; return; }
    if (this.tela === "inicio" && (perto(x, y, 393, 386, 30) || perto(x, y, 393, 420, 40))) { this.tela = "lista"; return; }
    if (this.tela === "lista" && y > 105 && y < 152 && x < 1100) { this.foco = "id"; this.campo = this.campo || ""; return; }
    if (this.tela === "descartar" && perto(x, y, 950, 694, 70)) { this.itens = []; this.tela = "lista"; this.foco = null; return; }
    if (this.tela === "comanda") {
      if (perto(x, y, 45, 68)) { if (this.itens.length) { this.tela = "descartar"; } else { this.tela = "lista"; this.foco = null; } return; }
      if (perto(x, y, 45, 115)) { if (this.busca.aberta) { this.busca = { aberta: false, texto: "" }; this.foco = null; } else { this.busca.aberta = true; this.foco = "busca"; } return; }
      if (this.busca.aberta && y > 100 && y < 130 && x > 60 && x < 700) { this.foco = "busca"; return; }
      if (perto(x, y, 92, 170, 25)) { this.categoria = "Todos"; return; }
      if (y > 660 && y < 692 && x > 790 && x < 960) { this.log.push("botao salvar"); (this.salvos[this.numero] ||= []).push(...this.itens); this.itens = []; this.tela = "lista"; this.foco = null; return; }   // botão "CTRL+S - Salvar"
    }
  }

  /** Ajudante falso com a mesma interface do AjudanteTela. */
  ajudante() {
    const pdv = this;
    return {
      async cmd(c) {
        if (!pdv.aberto) return c.cmd === "janela" ? { ok: false, erro: "O PDV+ nao esta aberto." } : { ok: false, erro: "O PDV+ nao esta aberto." };
        switch (c.cmd) {
          case "janela": return { ok: true, x: 18, y: 41, w: 1264, h: 679, escala: 1 };
          case "frente": return { ok: true };
          // coberto > 0: outra janela por cima do PDV+ nas próximas N leituras (texto dela no lugar do PDV+)
          case "ocr": if (pdv.coberto > 0) { pdv.coberto--; return { ok: true, janela: { x: 18, y: 41, w: 1264, h: 679, escala: 1 }, linhas: [linha("Criar Procurar Projetos Plugins Fixados", 40, 90), linha("Aliber PDV 8", 40, 130), linha("Skill 8 PDV+", 40, 170)] }; }
          { let linhas = pdv.ocr();
            // desembrulha = como o robo.ps1 até 09/12: 1 linha vinha como objeto e 0 linhas como null
            if (pdv.desembrulha) linhas = linhas.length === 0 ? null : linhas.length === 1 ? linhas[0] : linhas;
            return { ok: true, janela: { x: 18, y: 41, w: 1264, h: 679, escala: 1 }, linhas }; }
          case "clicar": pdv.clicar(c.x, c.y); return { ok: true };
          case "cliques": for (const q of c.lista) pdv.clicar(q.x, q.y); return { ok: true };
          // semInput = PC onde o SendInput não chega no PDV+ (caso do PC de teste 09/12): só mensagens funcionam
          case "teclas": if (!pdv.semInput) for (const k of c.lista) pdv.tecla(k); return { ok: true };
          case "texto": if (!pdv.semInput) pdv.texto(c.t); return { ok: true };
          // como no PDV+ de verdade: por mensagem só o caractere entra (WM_CHAR); "apagar" não funciona e, dentro
          // da comanda, o Enter da busca não escolhe o produto (no campo Identificador o Enter funciona)
          case "teclasmsg": for (const k of c.lista) { if (k === "back") continue; if (k === "enter" && pdv.tela !== "lista") continue; pdv.tecla(k); } return { ok: true };
          case "textomsg": pdv.texto(c.t); return { ok: true };
          case "teclado": return { ok: true, quem: "frente=pdv_mais/FLUTTER_RUNNER_WIN32_WINDOW foco=FLUTTERVIEW" };
        }
        return { ok: false, erro: "comando?" };
      },
      parar() {},
    };
  }
}
