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

  ocr() {
    const L = [];
    const titulo = (t) => L.push(linha(t, 90, 60));
    if (this.tela === "inicio") { L.push(linha("Aliber Sistema", 266, 66)); L.push(linha("Vendas", 286, 126)); L.push(linha("Totais em caixa", 676, 126)); L.push(linha("Caixa Comandas Delivery Estoque Produtos", 288, 412)); }
    if (this.tela === "lista" || (this.tela === "aviso" && this.anterior === "lista")) { titulo("Comandas"); if (this.foco === "id" && this.campo) { L.push(linha("Identificador", 54, 100)); L.push(linha(this.campo, 54, 124)); } else L.push(linha("Identificador", 54, 120));  L.push(linha("Buscar", 1192, 120)); }
    const naComanda = ["comanda", "quantidade", "descartar"].includes(this.tela) || (this.tela === "aviso" && this.anterior === "comanda");
    if (naComanda) {
      titulo(`Comanda ${this.numero}`);
      if (!this.busca.aberta) L.push(linha("1x", 512, 108)); else L.push(linha(this.busca.texto || "Busque um produto", 66, 108));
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
      if (k === "back") this.digitos = this.digitos.slice(0, -1);
      else if (/^\d$/.test(k)) this.digitos = (this.digitos + k).replace(/^0+/, "");
      else if (k === "esc") this.tela = "comanda";
      else if (k === "enter") { this.itens.push({ nome: this.produtoQtd.nome, qtd: Number(this.digitos || "0") / 1000 }); this.tela = "comanda"; }
      return;
    }
    if (this.tela === "lista" && k === "enter" && this.foco === "id") {
      const n = Number(this.campo);
      if (!this.comandas.has(n)) return this.aviso("Comanda não encontrada.");
      this.tela = "comanda"; this.numero = n; this.itens = []; this.busca = { aberta: false, texto: "" }; this.campo = ""; return;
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
    if (this.tela === "lista" && this.foco === "id") this.campo = (this.selecionado ? "" : this.campo || "") + t;
    if (this.tela === "comanda" && this.busca.aberta && this.foco === "busca") this.busca.texto = (this.selecionado ? "" : this.busca.texto) + t;
    this.selecionado = false;
  }

  clicar(x, y) {
    this.log.push(`clicar ${x},${y}`);
    if (this.tela === "aviso") { if (perto(x, y, 754, 436, 25)) this.tela = this.anterior; return; }
    if (this.tela === "inicio" && (perto(x, y, 393, 386, 30) || perto(x, y, 393, 420, 40))) { this.tela = "lista"; return; }
    if (this.tela === "lista" && y > 105 && y < 152 && x < 1100) { this.foco = "id"; this.campo = this.campo || ""; return; }
    if (this.tela === "descartar" && perto(x, y, 950, 694, 70)) { this.itens = []; this.tela = "lista"; this.foco = null; return; }
    if (this.tela === "comanda") {
      if (perto(x, y, 45, 68)) { if (this.itens.length) { this.tela = "descartar"; } else { this.tela = "lista"; this.foco = null; } return; }
      if (perto(x, y, 45, 115)) { if (this.busca.aberta) { this.busca = { aberta: false, texto: "" }; this.foco = null; } else { this.busca.aberta = true; this.foco = "busca"; } return; }
      if (this.busca.aberta && y > 100 && y < 130 && x > 60 && x < 700) { this.foco = "busca"; return; }
      if (perto(x, y, 92, 170, 25)) { this.categoria = "Todos"; return; }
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
          case "ocr": return { ok: true, janela: { x: 18, y: 41, w: 1264, h: 679, escala: 1 }, linhas: pdv.ocr() };
          case "clicar": pdv.clicar(c.x, c.y); return { ok: true };
          case "teclas": for (const k of c.lista) pdv.tecla(k); return { ok: true };
          case "texto": pdv.texto(c.t); return { ok: true };
        }
        return { ok: false, erro: "comando?" };
      },
      parar() {},
    };
  }
}
