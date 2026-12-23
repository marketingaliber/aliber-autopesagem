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

/** Sorteio com semente (mulberry32): o mesmo cenário se repete igual para investigar uma falha do backtest. */
export function sorteio(semente) {
  let a = (Number(semente) >>> 0) || 1;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export class PdvFalso {
  constructor({ comandas = [1, 2, 3, 5, 12], produtos = [], tela = "lista", aberto = true, semente = null } = {}) {
    this.comandas = new Set(comandas);
    this.produtos = produtos;           // { nome, barras, kg:boolean, categoria }
    this.tela = tela; this.anterior = null; this.numero = null;
    this.busca = { aberta: false, texto: "" }; this.foco = null; this.selecionado = false;
    this.categoria = "Todos"; this.itens = []; this.salvos = {}; this.digitos = "1000";
    this.campo = "";                    // texto no campo Identificador (pode sobrar texto de antes: bipada que caiu)
    this.aberto = aberto; this.log = [];
    // manias de PC de verdade (backtest): perdeTecla/perdeClique = chance de o Flutter perder a tecla/o clique
    this.rng = semente == null ? Math.random : sorteio(semente);
    this.perdeTecla = 0; this.perdeClique = 0;
  }

  perdeu(chance) { return chance > 0 && this.rng() < chance; }

  aviso(t) { this.anterior = this.tela; this.tela = "aviso"; this.textoAviso = t; }

  // campo Identificador como o OCR do PC lê: cursor no fim ("|" ou "1"); umComoI = o "1" do PDV+ sai como "I"
  // (Galpão 09/12 21h: "11" + cursor lido "III"). umSozinhoSome (Galpão 10/12, PDV+ 20.6.0): um "1" SOZINHO no
  // campo (traço fino + cursor) não sai no OCR — "Identificador | Buscar"; umVisivelEm = escala em que aparece.
  textoCampo(escala) {
    // campoTroca (Galpão 17/12): o OCR lê OUTRO dígito no campo, sempre igual ("45|" = "431": 5 = 3, cursor = 1)
    if (this.campoTroca && this.campo) return this.campo.split("").map((c) => this.campoTroca[c] ?? c).join("") + (this.foco === "id" ? "1" : "");
    // campoIlegivel (Galpão 16/12, PDV+ 20.6.0): o número pequeno do campo sai como LETRAS ("53|" = "sal") e em 3x
    // o OCR não lê nada. Mapa: 3 = a (visto), os outros dígitos viram letras parecidas (algumas o robô decodifica
    // como OUTRO dígito: 7 = T = 1)
    if (this.campoIlegivel && this.campo) {
      if ((escala || 1.5) >= 3) return "";
      const m = { 0: "o", 1: "l", 2: "z", 3: "a", 4: "A", 5: "s", 6: "b", 7: "T", 8: "B", 9: "g" };
      return this.campo.split("").map((c) => m[c] ?? c).join("") + (this.foco === "id" ? "l" : "");
    }
    if (this.umSozinhoSome && this.campo === "1" && !((escala || 1.5) >= (this.umVisivelEm || Infinity))) return "";
    const cursor = this.foco !== "id" ? "" : this.cursorComoUm ? (this.umComoI ? "I" : "1") : this.cursorNoOcr ? "|" : "";
    return (this.umComoI ? this.campo.replace(/1/g, "I") : this.campo) + cursor;
  }

  ocr(escala) {
    // carregando = N leituras de "Carregando atendimento..." (1 linha só) depois do Enter que abre a comanda
    if (this.carregandoRestante > 0) { this.carregandoRestante--; return [linha("Carregando atendimento...", 520, 330)]; }
    const L = [];
    const titulo = (t) => L.push(linha(t, 90, 60));
    if (this.tela === "inicio") { L.push(linha("Aliber Sistema", 266, 66)); L.push(linha("Vendas", 286, 126)); L.push(linha("Totais em caixa", 676, 126)); L.push(linha("Caixa Comandas Delivery Estoque Produtos", 288, 412)); }
    if (this.tela === "lista" || (this.tela === "aviso" && this.anterior === "lista")) {
      titulo("Comandas");
      // com texto no campo o rótulo "Identificador" sobe para a borda (foto de 10/12); o texto fica no meio
      if (this.campo) { L.push(linha("Identificador", 54, 100)); const t = this.textoCampo(escala); if (t) L.push(linha(t, 54, 124)); }
      else L.push(linha("Identificador", 54, 120));
      L.push(linha("Buscar", 1192, 120));
    }
    const naComanda = ["comanda", "quantidade", "descartar", "atendente"].includes(this.tela) || (this.tela === "aviso" && this.anterior === "comanda");
    if (naComanda) {
      // umTituloSome: o "1" do título também some (PDV+ 20.6.0?) = só "Comanda"; aparece com a foto em 3x
      titulo(this.umTituloSome && this.numero === 1 && !((escala || 1.5) >= 3) ? "Comanda" : `Comanda ${this.numero}`);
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
      // grade de produtos filtrada pela busca (como no PDV+): cartão = nome + preço
      for (const [i, c] of this.cartoes().entries()) { L.push(linha(c.nome, c.x, 260)); L.push(linha(`R$ ${(c.preco || 0).toFixed(2).replace(".", ",")} ${c.kg ? "KG" : "UN"}`, c.x, 282)); }
      if (this.itens.length) L.push(linha("Itens vendidos", 746, 72));
      // painel da direita (foto de 09/12): Subtotal / Total com o valor (itens salvos + novos)
      if (!this.semTotal) {
        const total = [...(this.salvos[this.numero] || []), ...this.itens].reduce((x, i) => x + this.precoDe(i.nome) * i.qtd, 0);
        L.push(linha("Subtotal", 746, 600)); L.push(linha("Total", 746, 640)); L.push(linha("R$ " + total.toFixed(2).replace(".", ","), 1150, 640));
      }
      // com o diálogo do atendente a tela de trás fica escura: o OCR não lê o botão Salvar (trilha de 17/12)
      if (this.tela !== "atendente") L.push(linha("CTRL+S - Salvar", 802, 676));
    }
    if (this.tela === "atendente") {
      L.push(linha("Selecione o atendente", 470, 238));
      for (const [i, n] of this.atendentes.entries()) {
        const y = 290 + 54 * i;
        L.push(linha(n[0].toUpperCase(), 505, y + 8));                       // inicial na bolinha
        L.push(linha(this.atendenteOcr?.[n] ?? n, 540, y));                  // nome (o OCR pode trocar letra)
        L.push(linha(n, 540, y + 18));                                        // usuário
      }
      L.push(linha("CANCELAR", 800, 450));
    }
    if (this.tela === "quantidade") {
      L.push(linha("Quantidade", 612, 222));
      L.push(linha((Number(this.digitos || "0") / 1000).toFixed(3).replace(".", ","), 618, 248));
      L.push(linha("CANCELAR CONFIRMAR", 650, 598));
    }
    if (this.tela === "descartar") { L.push(linha("Descartar operação e sair do caixa?", 38, 640)); L.push(linha("Cancelar", 300, 686)); L.push(linha("Descartar e sair", 888, 686)); }
    if (this.tela === "aviso") { L.push(linha("Ops!", 534, 330)); L.push(linha(this.textoAviso, 534, 376)); L.push(linha("OK", 745, 428)); }
    // entrando = N leituras logo depois de abrir a comanda com a tela ainda deslizando (PC do dono 15/12 14:14:
    // título 33 px para a direita e 18 px para baixo, sobra do campo Identificador)
    if (naComanda && this.tela === "comanda" && this.entrandoRestante > 0) {
      const k = this.entrandoRestante / (this.entrando || 1);   // desliza até parar: 33 px, 16 px...
      this.entrandoRestante--;
      for (const l of L) for (const w of l.p) { w.x += Math.round(33 * k); w.y += Math.round(18 * k); }
      L.push(linha("[Ide", 120, 130));
    }
    return L;
  }

  /** Cartões da grade: produtos cujo nome contém o texto da busca (só com a busca aberta e com texto). */
  cartoes() {
    if (!this.busca.aberta || !this.busca.texto || /^\d+$/.test(this.busca.texto.trim())) return [];
    const t = this.busca.texto.trim().toUpperCase();
    return this.produtos.filter((p) => (this.categoria === "Todos" || p.categoria === this.categoria) && p.nome.toUpperCase().includes(t)).slice(0, 4)
      .map((p, i) => ({ ...p, x: 40 + 200 * i }));
  }

  escolher(p) {
    if (p.kg) { this.produtoQtd = p; this.digitos = "1000"; this.tela = "quantidade"; return; }
    this.itens.push({ nome: p.nome, qtd: 1 });
    if (!this.buscaFicaAberta) { this.busca = { aberta: false, texto: "" }; this.foco = null; }
  }

  precoDe(nome) { const p = this.produtos.find((x) => x.nome === nome); return p && Number(p.preco) > 0 ? Number(p.preco) : 0; }

  achar(termo) {
    const t = termo.trim();
    if (/^2\d{12}$/.test(t)) return "etiquetadora";
    const lista = this.produtos.filter((p) => this.categoria === "Todos" || p.categoria === this.categoria);
    const porBarras = lista.find((p) => p.barras === t);
    if (porBarras) return porBarras;
    const porNome = lista.filter((p) => p.nome.toUpperCase().includes(t.toUpperCase()));
    // PDV+ (PC do dono 15/12): "TESTE" acha "TESTE" e "TESTE 2" = pede para escolher na grade
    if (porNome.length > 1) return "varios";
    return porNome[0] || null;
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
      // o PDV+ lê o número (comanda_config.numero é INTEGER): "008" do cartão abre a comanda 8 (visto em 09/12);
      // semZeros = PDV+ que NÃO aceitasse zeros na frente (para testar a reserva do robô)
      const n = /^\d+$/.test(this.campo) && !(this.semZeros && /^0/.test(this.campo)) ? Number(this.campo) : NaN;
      if (!this.comandas.has(n)) return this.aviso("Comanda não encontrada.");
      // emOutroAparelho: { [n]: vezes } = a comanda está aberta no caixa/garçom (base centralizada) nas próximas N vezes
      if (this.emOutroAparelho?.[n] > 0) { this.emOutroAparelho[n]--; this.campo = ""; return this.aviso("Esta comanda está sendo utilizada em outro dispositivo."); }
      this.tela = "comanda"; this.numero = n; this.itens = []; this.busca = { aberta: false, texto: "" }; this.campo = "";
      (this.abertas ||= []).push(n);      // quais comandas foram abertas (teste das comandas)
      this.carregandoRestante = this.carregando || 0; this.entrandoRestante = this.entrando || 0; return;
    }
    if (this.tela === "comanda") {
      if (k === "ctrl+s") { this.salvar(); return; }
      if (k === "enter" && this.busca.aberta && this.foco === "busca") {
        const p = this.achar(this.busca.texto);
        if (p === "etiquetadora") return this.aviso("Balança etiquetadora não habilitada nas configurações.");
        if (p === "varios") return this.aviso("Mais de um produto encontrado. Selecione qual deseja inserir.");
        if (!p) return this.aviso("Nenhum produto encontrado.");
        if (p.kg) { this.produtoQtd = p; this.digitos = "1000"; this.tela = "quantidade"; return; }
        this.itens.push({ nome: p.nome, qtd: 1 });
        if (this.perdeu(this.enterDobra || 0)) { this.itens.push({ nome: p.nome, qtd: 1 }); this.log.push("enter dobrou"); }   // PDV+ que registra o Enter 2 vezes
        // buscaFicaAberta: PDV+ 20.6.0 (trilha 10/12 13:47, comanda 4) — o produto entrou, mas a busca continuou
        // aberta com o código (um 2º Enter lançaria de novo); senão a busca fecha sozinha
        if (this.buscaFicaAberta) return;
        this.busca = { aberta: false, texto: "" }; this.foco = null;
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
    if (this.tela === "atendente") {
      if (perto(x, y, 830, 456, 40)) { this.log.push("atendente cancelar"); this.tela = "comanda"; return; }        // CANCELAR
      for (const [i, n] of this.atendentes.entries()) {
        if (x > 470 && x < 900 && y > 280 + 54 * i && y < 280 + 54 * i + 50) {
          if (this.atendentePerdeClique > 0) { this.atendentePerdeClique--; return; }
          this.log.push("atendente " + n); this.atendenteUsado = n; this.gravar(); return;
        }
      }
      return;
    }
    if (this.tela === "inicio" && (perto(x, y, 393, 386, 30) || perto(x, y, 393, 420, 40))) { this.tela = "lista"; return; }
    if (this.tela === "lista" && y > 95 && y < 152 && x < 1100) { this.foco = "id"; return; }
    if (this.tela === "descartar" && perto(x, y, 950, 694, 70)) { this.itens = []; this.tela = "lista"; this.foco = null; return; }
    if (this.tela === "comanda") {
      if (perto(x, y, 45, 68)) { if (this.itens.length) { this.tela = "descartar"; } else { this.tela = "lista"; this.foco = null; } return; }
      if (perto(x, y, 45, 115)) { if (this.busca.aberta) { this.busca = { aberta: false, texto: "" }; this.foco = null; } else { this.busca.aberta = true; this.foco = "busca"; } return; }
      if (this.busca.aberta && y > 100 && y < 130 && x > 60 && x < 700) { this.foco = "busca"; return; }
      if (perto(x, y, 92, 170, 25)) { this.categoria = "Todos"; return; }
      for (const c of this.cartoes()) if (x >= c.x - 10 && x <= c.x + c.nome.length * 9 + 10 && y > 245 && y < 300) { this.log.push("cartao " + c.nome); this.escolher(c); return; }
      if (y > 660 && y < 692 && x > 790 && x < 960) { this.log.push("botao salvar"); this.salvar(); return; }   // botão "CTRL+S - Salvar"
    }
  }

  /** Salvar: com usuários no PDV+ (Galpão 17/12) pergunta o atendente antes de gravar. */
  salvar() { if (this.atendentes?.length) { this.tela = "atendente"; return; } this.gravar(); }
  gravar() {
    // conflitoAoSalvar: N vezes o PDV+ NÃO grava e avisa (comanda mexida em outro aparelho); a comanda continua na tela
    if (this.conflitoAoSalvar > 0) { this.conflitoAoSalvar--; this.tela = "comanda"; return this.aviso("Não foi possível salvar. A comanda foi alterada em outro dispositivo."); }
    (this.salvos[this.numero] ||= []).push(...this.itens); this.itens = []; this.tela = "lista"; this.foco = null;
    // gravaEAvisa: grava e mostra um aviso por cima da lista (o robô não sabe pela tela se gravou)
    if (this.gravaEAvisa > 0) { this.gravaEAvisa--; this.aviso("Comanda sincronizada com outro dispositivo."); }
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
          { let linhas = pdv.ocr(c.escala);
            // desembrulha = como o robo.ps1 até 09/12: 1 linha vinha como objeto e 0 linhas como null
            if (pdv.desembrulha) linhas = linhas.length === 0 ? null : linhas.length === 1 ? linhas[0] : linhas;
            return { ok: true, janela: { x: 18, y: 41, w: 1264, h: 679, escala: 1 }, linhas }; }
          // quiosquePorCima = lançamento em segundo plano: o clique de VERDADE (mouse) cai no quiosque, não no PDV+
          // (comanda 45, Galpão 17/12); msgCliqueNaoChega = PC onde só o clique de verdade funciona
          case "clicar":
            if (c.modo === "real" && pdv.quiosquePorCima && pdv.fundoAgora !== false) { pdv.log.push(`clique real no quiosque ${c.x},${c.y}`); return { ok: true, alvo: "quiosque" }; }
            if (c.modo === "msg" && pdv.msgCliqueNaoChega) { pdv.log.push(`clique msg não chegou ${c.x},${c.y}`); return { ok: true, alvo: "FLUTTERVIEW" }; }
            if (!pdv.perdeu(pdv.perdeClique)) pdv.clicar(c.x, c.y); else pdv.log.push(`perdeu clique ${c.x},${c.y}`); return { ok: true };
          case "cliques": for (const q of c.lista) { if (!pdv.perdeu(pdv.perdeClique)) pdv.clicar(q.x, q.y); else pdv.log.push(`perdeu clique ${q.x},${q.y}`); } return { ok: true };
          // semInput = PC onde o SendInput não chega no PDV+ (caso do PC de teste 09/12): só mensagens funcionam
          case "teclas": if (!pdv.semInput) for (const k of c.lista) { if (!pdv.perdeu(pdv.perdeTecla)) pdv.tecla(k); else pdv.log.push("perdeu tecla " + k); } return { ok: true };
          case "texto": if (!pdv.semInput) pdv.texto(pdv.perdeTecla ? [...c.t].filter(() => !pdv.perdeu(pdv.perdeTecla)).join("") : c.t); return { ok: true };
          // como no PDV+ de verdade: por mensagem só o caractere entra (WM_CHAR); "apagar" não funciona e, dentro
          // da comanda, o Enter da busca não escolhe o produto (no campo Identificador o Enter funciona).
          // msgDobra = robo.ps1 até a 0.2.9 (WM_KEYDOWN + WM_CHAR) no PDV+ 20.6.0: cada dígito entrava 2 vezes
          // ("1" virou "11", foto de 10/12 13:47)
          case "teclasmsg": for (const k of c.lista) { if (k === "back") continue; if (k === "enter" && pdv.tela !== "lista") continue; pdv.tecla(k); if (pdv.msgDobra && /^\d$/.test(k)) pdv.tecla(k); } return { ok: true };
          case "textomsg": pdv.texto(c.t); return { ok: true };
          case "teclado": return { ok: true, quem: "frente=pdv_mais/FLUTTER_RUNNER_WIN32_WINDOW foco=FLUTTERVIEW" };
        }
        return { ok: false, erro: "comando?" };
      },
      parar() {},
    };
  }
}
