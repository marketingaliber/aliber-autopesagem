// Aliber Autopesagem — processo principal (Electron).
//
// Duas janelas:
//   - QUIOSQUE: tela cheia para o cliente (prato, bebidas, comanda). O leitor de código no modo teclado
//     "digita" aqui; as teclas são lidas pelo processo principal (o cliente não precisa clicar em nada).
//   - PAINEL: para o atendente (pedidos, pendentes, robô) e para o técnico (configurações, versão, com senha).
//     Abre pelo ícone perto do relógio ou com Ctrl+Shift+P no quiosque.
import { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, net, screen, globalShortcut, nativeImage } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { Servico } from "../core/servico.js";
import { listarPortas } from "../core/balanca.js";
import { procurarBancos } from "../core/pdv.js";
import { entrar as entrarTecnico, conferir as conferirTecnico } from "../core/tecnico.js";
import { listarVersoes, urlInstalador } from "../core/versoes.js";
import { temaDaCor } from "../core/cores.js";
import { termosDoModo } from "../core/termos.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ICONE = path.join(here, "assets", "icon.png");
// 0.3.8: ícone novo (A da Aliber sobre a balança, fundo #060e5c; fontes em ferramentas/icone). Na bandeja do Windows
// o .ico (tem a versão simplificada de 16-32 px, que se lê no tamanho pequeno)
const ICONE_BANDEJA = path.join(here, "assets", process.platform === "win32" ? "icon.ico" : "bandeja.png");
app.setAppUserModelId("br.com.aliber.autopesagem");
if (!app.requestSingleInstanceLock()) app.quit();

let quiosque = null, painel = null, tray = null, srv = null;
let painelAtividade = 0;   // último clique/tecla no painel (o robô não usa a tela com alguém mexendo no painel)

/* ---------- MODO TÉCNICO (Ctrl+Shift+M) ----------
 * Esconde o quiosque para o técnico usar o computador (PDV+, configurações...). Enquanto isso o robô ESPERA
 * (não mexe na tela) e o quiosque não puxa o foco. Ctrl+Shift+M de novo (ou "Voltar ao quiosque") volta.
 * Esqueceu ligado: volta sozinho depois de 30 min, para o quiosque não ficar fora do ar. */
const VOLTA_TECNICO_MS = 30 * 60000;
const tecnico = {
  ligado: false, timer: null,
  /**
   * modo (Servico.modoDurante): "fundo" = o quiosque continua funcionando por cima, só não pega o foco do teclado
   * (o teclado do robô vai para o PDV+; as bipadas ficam com o gancho) e SEM tela "Aguarde" — o robô clica por
   * mensagem, então o clique não precisa atravessar; "aguarde" = jeito até a 0.3.1; "esconder" = some.
   */
  ligar(modo = "aguarde") {
    this.ligado = true; this.modo = modo;
    const desde = Date.now();
    if (srv) srv.modoTecnico = { ligado: true, desde, voltaEm: desde + VOLTA_TECNICO_MS };
    if (quiosque && !quiosque.isDestroyed()) {
      quiosque.setIgnoreMouseEvents(false); quiosque.setFocusable(true);
      quiosque.setAlwaysOnTop(false);
      // ESCONDE (não minimiza): em tela cheia o Windows às vezes não minimizava e o quiosque continuava na tela
      // com o modo técnico ligado — o robô parado esperando sem ninguém perceber (teste de 09/12)
      quiosque.hide();
    }
    srv?.gancho({ ligado: false }).catch(() => {});   // técnico mexendo no PDV+: o teclado é dele
    clearTimeout(this.timer); this.timer = setTimeout(() => this.desligar(), VOLTA_TECNICO_MS);
    montarMenu();
  },
  desligar() {
    this.ligado = false; clearTimeout(this.timer); this.timer = null;
    if (srv) srv.modoTecnico = null;
    abrirQuiosque();
    montarMenu();
  },
  alternar() { if (this.ligado) this.desligar(); else this.ligar(); },
};
/** "Abrir quiosque" (bandeja, painel, atalho do programa): sai do modo técnico se estiver nele. */
function voltarAoQuiosque() { if (tecnico.ligado) tecnico.desligar(); else abrirQuiosque(); }

/* ---------- troca de versão (área do técnico, com senha) ----------
 * Baixa o instalador da versão escolhida (release no GitHub), confere o tamanho e roda em modo silencioso:
 * o instalador fecha o programa, instala por cima e abre de novo. Dá para voltar para versões antigas.
 * Configuração, fila e histórico ficam em %APPDATA%\Aliber Autopesagem e nunca são apagados. */
const atualizacao = {
  estado: { estado: "parado" },
  set(e) { this.estado = { ...this.estado, ...e }; painel?.webContents.send("atualizacao", this.estado); },
  async instalarVersao(versao) {
    if (!app.isPackaged) throw new Error("A troca de versão só funciona no Aliber Autopesagem instalado.");
    if (["baixando", "instalando"].includes(this.estado.estado)) throw new Error("Já existe uma instalação em andamento.");
    const lista = await listarVersoes(app.getVersion(), (u, o) => net.fetch(u, o));
    const v = lista.find((x) => x.versao === versao);
    if (!v) throw new Error("Essa versão não está publicada.");
    this.set({ estado: "baixando", versao, pct: 0, erro: null });
    (async () => {
      const destino = path.join(app.getPath("temp"), `AliberAutopesagem-Instalador-${versao}.exe`);
      const r = await net.fetch(urlInstalador(versao));
      if (!r.ok) throw new Error(`O GitHub respondeu com erro ${r.status} ao baixar a versão.`);
      const total = Number(r.headers.get("content-length")) || v.bytes || 0;
      const arq = fs.createWriteStream(destino);
      let baixado = 0, ultimoPct = -1;
      const leitor = r.body.getReader();
      for (;;) {
        const { done, value } = await leitor.read();
        if (done) break;
        baixado += value.length;
        if (!arq.write(Buffer.from(value))) await new Promise((ok) => arq.once("drain", ok));
        const pct = total ? Math.floor((baixado / total) * 100) : 0;
        if (pct !== ultimoPct) { ultimoPct = pct; this.set({ estado: "baixando", pct }); }
      }
      await new Promise((ok, falha) => arq.end((e) => (e ? falha(e) : ok())));
      if (v.bytes && baixado !== v.bytes) throw new Error("O download veio incompleto. Tente de novo.");
      this.set({ estado: "instalando", pct: 100 });
      setTimeout(() => {
        try { srv?.parar(); } catch {}
        spawn(destino, ["/S"], { detached: true, stdio: "ignore", windowsHide: false }).unref();
        app.exit(0);
      }, 1200);
    })().catch((e) => this.set({ estado: "erro", erro: String(e?.message || e).split("\n")[0] }));
    return true;
  },
};

// autoplayPolicy: a VOZ do quiosque (speechSynthesis) fala sem o cliente ter clicado na tela — a bipada que vem pelo
// gancho de teclado não conta como "gesto" para o Chromium, que bloquearia a fala (erro "not-allowed")
const webPrefs = { preload: path.join(here, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true, autoplayPolicy: "no-user-gesture-required" };

function abrirQuiosque() {
  if (quiosque && !quiosque.isDestroyed()) {
    quiosque.restore(); quiosque.show();
    if (!process.env.ALIBER_DEV) quiosque.setFullScreen(true);
    vidro.preparar(); quiosque.focus();
    srv?.gancho({ hwnd: hwndDe(quiosque), ligado: true }).catch(() => {});
    return;
  }
  const d = screen.getPrimaryDisplay();
  quiosque = new BrowserWindow({
    x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
    fullscreen: !process.env.ALIBER_DEV, autoHideMenuBar: true, title: "Aliber Autopesagem",
    icon: ICONE, backgroundColor: "#0f2a55", webPreferences: webPrefs,
  });
  quiosque.setMenuBarVisibility(false);
  quiosque.loadFile(path.join(here, "..", "panel", "quiosque.html"));
  // F11 alterna tela cheia. As teclas do leitor (modo teclado) são lidas na própria tela (quiosque.html).
  quiosque.webContents.on("before-input-event", (_e, i) => {
    if (i.type === "keyDown" && i.key === "F11") quiosque.setFullScreen(!quiosque.isFullScreen());
  });
  quiosque.once("ready-to-show", () => {
    vidro.preparar();
    // gancho de teclado: bipada com o foco no PDV+ (robô lançando, foco perdido) vem para o quiosque
    srv?.gancho({ hwnd: hwndDe(quiosque), ligado: !tecnico.ligado }).catch(() => {});
  });
  quiosque.on("closed", () => { quiosque = null; srv?.gancho({ ligado: false }).catch(() => {}); });
}

/*
 * MODO VIDRO — uma tela só, sem hardware extra.
 * O quiosque fica SEMPRE por cima, em tela cheia, e nunca aparece nas fotos de tela (o robô "enxerga" o PDV+
 * que está por baixo). Enquanto o robô lança, o quiosque também deixa os cliques atravessarem e não pega o
 * foco: o mouse e o teclado do robô chegam no PDV+, e o cliente continua vendo só o quiosque.
 * É a mesma técnica da faixa "NÃO MEXA NO MOUSE" do Aliber Faturador (WS_EX_TRANSPARENT + exclusão da captura).
 */
const vidro = {
  ligado: false, timer: null, painelTinhaFoco: false,
  preparar() {
    if (!quiosque || quiosque.isDestroyed()) return;
    quiosque.setAlwaysOnTop(true, "screen-saver");
    quiosque.setContentProtection(true);          // Windows 10 2004+: fora das capturas de tela (o robô vê o PDV+)
  },
  /**
   * A barra de tarefas do Windows também fica "sempre por cima": quando o PDV+ (que não é tela cheia) vai para
   * frente no lançamento, o Windows mostra a barra POR CIMA do quiosque (teste de 09/12). Recoloca o quiosque
   * no topo durante o lançamento e logo depois. O cliente só vê o quiosque.
   */
  porCima() {
    if (!quiosque || quiosque.isDestroyed() || tecnico.ligado || !quiosque.isVisible() || quiosque.isMinimized()) return;
    quiosque.setAlwaysOnTop(true, "screen-saver");
    const h = hwndDe(quiosque);
    if (h) srv?.porCimaJanela(h).catch(() => {});
  },
  /**
   * modo (Servico.modoDurante): "fundo" = o quiosque continua funcionando por cima, só não pega o foco do teclado
   * (o teclado do robô vai para o PDV+; as bipadas ficam com o gancho) e SEM tela "Aguarde" — o robô clica por
   * mensagem, então o clique não precisa atravessar; "aguarde" = jeito até a 0.3.1; "esconder" = some.
   */
  ligar(modo = "aguarde") {
    this.ligado = true; this.modo = modo;
    clearInterval(this.topo); this.topo = setInterval(() => this.porCima(), 400);
    // segurança: se o lançamento travar, o vidro não pode ficar ligado para sempre (quiosque sem clique/teclado)
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (this.ligado) { console.warn("[vidro] ligado há 90 s: desligando"); this.desligar(); } }, 90000);
    // o painel fica por cima de tudo: em vez de sumir (atrapalhava quem estava usando), fica fora das fotos
    // de tela e deixa os cliques atravessarem enquanto o robô trabalha
    if (painel && !painel.isDestroyed() && painel.isVisible()) {
      this.painelTinhaFoco = painel.isFocused();
      painel.setContentProtection(true); painel.setIgnoreMouseEvents(true);
    } else this.painelTinhaFoco = false;
    if (!quiosque || quiosque.isDestroyed() || tecnico.ligado || quiosque.isMinimized() || !quiosque.isVisible()) return;   // técnico: quiosque escondido, nada a fazer
    if (modo === "esconder") {
      // reserva: o quiosque sai da frente por alguns segundos e o PDV+ aparece (sempre funciona)
      this.escondido = true;
      quiosque.hide();
      return;
    }
    quiosque.setFocusable(false);                  // o teclado do robô vai para o PDV+
    if (modo === "fundo") return;                  // quiosque segue normal para o cliente (sem "Aguarde")
    quiosque.setIgnoreMouseEvents(true);           // cliques atravessam para o PDV+
    quiosque.webContents.send("vidro", true);
  },
  desligar() {
    this.ligado = false; clearTimeout(this.timer); this.timer = null;
    clearInterval(this.topo); this.topo = null;
    this.porCima(); setTimeout(() => this.porCima(), 300); setTimeout(() => this.porCima(), 1200);
    if (painel && !painel.isDestroyed()) { painel.setIgnoreMouseEvents(false); painel.setContentProtection(false); }
    if (quiosque && !quiosque.isDestroyed()) {
      // sempre devolve clique/teclado ao quiosque (nunca fica "vidro" preso)
      quiosque.setIgnoreMouseEvents(false);
      quiosque.setFocusable(true);
      quiosque.webContents.send("vidro", false);
      if (this.escondido) {
        this.escondido = false;
        if (!tecnico.ligado) {
          quiosque.show();
          if (!process.env.ALIBER_DEV) quiosque.setFullScreen(true);
          this.preparar();
        }
      } else if (!tecnico.ligado && !quiosque.isMinimized() && quiosque.isVisible()) {
        quiosque.showInactive();
      }
    }
    if (tecnico.ligado) return;                    // modo técnico: não puxa nada para frente
    if (this.painelTinhaFoco && painel && !painel.isDestroyed() && painel.isVisible()) { painel.focus(); return; }
    // o Windows pode deixar o foco do teclado no PDV+: aí as bipadas iriam para o PDV+. Devolve à força.
    quiosque?.focus?.();
    setTimeout(() => focarQuiosque(), 150);
  },
};

const hwndDe = (w) => { try { const b = w.getNativeWindowHandle(); return b.length >= 8 ? b.readBigUInt64LE(0).toString() : String(b.readUInt32LE(0)); } catch { return null; } };

let ultimoFocarAjudante = 0;
async function focarQuiosque() {
  if (tecnico.ligado || !quiosque || quiosque.isDestroyed() || !quiosque.isVisible() || quiosque.isMinimized() || vidro.ligado) return;
  if (painel && !painel.isDestroyed() && painel.isFocused()) return;   // atendente/técnico usando o painel
  if (quiosque.isFocused()) return;
  quiosque.focus();
  await new Promise((r) => setTimeout(r, 120));
  // o ajudante do robô mexe nas janelas do Windows: no máximo uma vez a cada 10 s (antes era a cada 2 s)
  if (!quiosque.isFocused() && Date.now() - ultimoFocarAjudante > 10000) {
    ultimoFocarAjudante = Date.now();
    const h = hwndDe(quiosque);
    if (h) await srv?.focarJanela(h);
  }
}

function abrirPainel() {
  if (painel && !painel.isDestroyed()) { painel.show(); painel.focus(); return; }
  painel = new BrowserWindow({
    width: 1200, height: 800, minWidth: 900, minHeight: 600, title: "Aliber Autopesagem · Painel",
    icon: ICONE, backgroundColor: "#f3f5f9", webPreferences: webPrefs, show: false,
  });
  painel.setMenuBarVisibility(false);
  // o quiosque fica sempre por cima: o painel precisa ficar acima dele para o atendente/técnico conseguir usar
  painel.setAlwaysOnTop(true, "screen-saver", 1);
  painel.once("ready-to-show", () => { painel.show(); painel.focus(); });
  painel.loadFile(path.join(here, "..", "panel", "painel.html"));
  painel.on("closed", () => { painel = null; });
}

function canal(nome, fn) {
  ipcMain.handle(nome, async (_e, ...args) => {
    try { return { ok: true, valor: await fn(...args) }; }
    catch (e) { console.error(`[${nome}]`, e); return { ok: false, erro: String(e?.message || e) }; }
  });
}

/*
 * LOGO DO RESTAURANTE (0.3.8): abre a imagem (PNG ou JPG) com o leitor de imagens do Electron, reduz para até
 * 640 px (é o que o quiosque mostra) e tira uma versão pequena (~100 px) para ler as cores. O formato dos pixels
 * do toBitmap() muda conforme o computador (BGRA/RGBA, alfa pré-multiplicado ou não): uma imagem de 2 pixels
 * conhecida (vermelho opaco + azul 50%) diz qual é, uma vez só.
 */
let formatoBitmap = null;
function lerFormatoBitmap() {
  if (formatoBitmap) return formatoBitmap;
  const teste = nativeImage.createFromBuffer(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8AAQg0AD3oDfnfpf5cAAAAASUVORK5CYII=", "base64"));
  const b = teste.toBitmap();
  const bgra = b.length >= 8 && b[2] > b[0];                     // vermelho no 3º byte = BGRA
  const azul = bgra ? b[4] : b[6];
  formatoBitmap = { bgra, premultiplicado: b.length >= 8 && azul < 200 };
  return formatoBitmap;
}
function rgbaDe(bmp) {
  const { bgra, premultiplicado } = lerFormatoBitmap();
  const out = Buffer.alloc(bmp.length);
  for (let i = 0; i < bmp.length; i += 4) {
    let r = bgra ? bmp[i + 2] : bmp[i], g = bmp[i + 1], b = bgra ? bmp[i] : bmp[i + 2];
    const a = bmp[i + 3];
    if (premultiplicado && a > 0 && a < 255) { r = Math.min(255, (r * 255) / a); g = Math.min(255, (g * 255) / a); b = Math.min(255, (b * 255) / a); }
    out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = a;
  }
  return out;
}
function lerLogo(arquivo) {
  if (fs.statSync(arquivo).size > 20 * 1024 * 1024) throw new Error("Imagem muito grande (máximo 20 MB).");
  let img = nativeImage.createFromPath(arquivo);
  if (img.isEmpty()) throw new Error("Não consegui abrir esta imagem. Use um arquivo PNG ou JPG.");
  const { width, height } = img.getSize();
  const f = Math.min(1, 640 / Math.max(width, height));
  if (f < 1) img = img.resize({ width: Math.max(1, Math.round(width * f)), height: Math.max(1, Math.round(height * f)), quality: "best" });
  const t = img.getSize(), fp = Math.min(1, 100 / Math.max(t.width, t.height));
  const peq = fp < 1 ? img.resize({ width: Math.max(1, Math.round(t.width * fp)), height: Math.max(1, Math.round(t.height * fp)), quality: "good" }) : img;
  const sp = peq.getSize();
  return { png: img.toPNG(), px: rgbaDe(peq.toBitmap()), w: sp.width, h: sp.height };
}

// abrir o atalho com o programa já rodando (ex.: quiosque fechado, programa na bandeja): volta o quiosque
app.on("second-instance", () => voltarAoQuiosque());

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  srv = new Servico({ pasta: process.env.ALIBER_DADOS || path.join(app.getPath("appData"), "Aliber Autopesagem"), vidro });

  // estado do quiosque: manda no máximo 5 vezes por segundo
  let ultimoEnvio = 0, pendente = null, atrasado = null;
  const enviar = () => { atrasado = null; ultimoEnvio = Date.now(); quiosque?.webContents.send("estado", { ...pendente, mostrarValor: srv.cfg.mostrarValor }); };
  srv.on("estado", (e) => {
    pendente = e;
    const falta = 200 - (Date.now() - ultimoEnvio);
    // o último estado sempre chega (antes podia esperar até a próxima consulta de 1 s): a fala sai na hora
    if (falta > 0) { if (!atrasado) atrasado = setTimeout(enviar, falta); return; }
    enviar();
  });
  // a tela do quiosque conta qual voz achou (ou que não achou voz em português): vai para o registro
  canal("voz:info", (info) => { if (JSON.stringify(info) !== srv.vozInfo) { srv.vozInfo = JSON.stringify(info); srv.registrarEvento?.("voz", info); } return true; });

  canal("app:info", () => ({ versao: app.getVersion(), instalado: app.isPackaged, plataforma: process.platform }));
  canal("quiosque:estado", () => ({ ...srv.estadoQuiosque(), mostrarValor: srv.cfg.mostrarValor }));
  canal("painel:estado", () => srv.painel());
  canal("painel:abrirQuiosque", () => voltarAoQuiosque());
  canal("quiosque:modoTecnico", () => { tecnico.alternar(); return tecnico.ligado; });
  ipcMain.on("painel:atividade", () => { painelAtividade = Date.now(); });
  srv.painelEmUso = () => !!(painel && !painel.isDestroyed() && painel.isVisible() && painel.isFocused() && Date.now() - painelAtividade < 15000);
  canal("quiosque:abrirPainel", () => abrirPainel());
  canal("quiosque:minimizar", () => tecnico.ligar());   // Ctrl+Shift+M lido pela tela (se o atalho global falhar)
  canal("quiosque:codigo", (c) => { srv.codigo(String(c || "").slice(0, 64)); return true; });
  canal("fila:resolver", (id, comanda) => srv.fila.resolverPendente(id, comanda));
  canal("fila:repetir", (id) => srv.fila.repetir(id));
  canal("fila:confirmar", (id) => srv.fila.confirmarManual(id));
  canal("fila:descartar", (id, motivo) => srv.fila.descartar(id, motivo));
  canal("fila:descartarTodos", (tipo) => {
    if (tipo === "pendentes") return srv.fila.descartarTodos(["pendente"], "pendências descartadas de uma vez pelo atendente");
    if (tipo === "problemas") return srv.fila.descartarTodos(["erro", "duvida"], "erros/conferir descartados de uma vez pelo atendente");
    throw new Error("Tipo inválido.");
  });
  canal("robo:pausar", () => srv.robo.pausar("Pausado pelo atendente"));
  canal("robo:retomar", () => srv.robo.retomar());
  canal("robo:lancarAgora", (id) => srv.robo.lancarAgora(id));
  canal("balanca:liberar", () => srv.prato.liberar());
  canal("robo:diagnosticar", async () => {
    const r = await srv.diagnosticarRobo();
    if (r.foto) { try { r.fotoDados = "data:image/png;base64," + fs.readFileSync(r.foto).toString("base64"); } catch {} }
    return r;
  });
  canal("teste:comandas", (confirmar) => srv.iniciarTesteComandas({ confirmar: !!confirmar }));
  canal("teste:comandasParar", () => srv.pararTesteComandas());
  canal("relatorio:gerar", async () => {
    const dir = srv.relatorio(app.getPath("desktop"), app.getVersion());
    let arquivo = dir;
    if (process.platform === "win32") {
      const zip = dir + ".zip";
      await new Promise((ok) => {
        const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Compress-Archive -Path '${dir.replace(/'/g, "''")}\*' -DestinationPath '${zip.replace(/'/g, "''")}' -Force`], { windowsHide: true });
        p.on("exit", ok); p.on("error", ok);
      });
      if (fs.existsSync(zip)) { fs.rmSync(dir, { recursive: true, force: true }); arquivo = zip; }
    }
    // cópia em <dados>\relatorios (os 10 últimos): se o da Área de Trabalho for apagado, ainda dá para mandar (23/12)
    try {
      const copias = path.join(srv.pasta, "relatorios");
      fs.mkdirSync(copias, { recursive: true });
      if (fs.statSync(arquivo).isFile()) fs.copyFileSync(arquivo, path.join(copias, path.basename(arquivo)));
      const velhos = fs.readdirSync(copias).filter((n) => /^Relatorio-Autopesagem-.*\.zip$/.test(n)).sort().reverse().slice(10);
      for (const n of velhos) fs.rmSync(path.join(copias, n), { force: true });
    } catch {}
    shell.showItemInFolder(arquivo);
    return arquivo;
  });
  canal("teste:codigo", (c) => srv.codigo(c));
  canal("teste:peso", (kg) => srv.balanca.simular(kg));
  canal("catalogo:atualizar", () => srv.atualizarCatalogo().then(() => srv.painel().catalogo));

  // técnico (senha)
  canal("tecnico:entrar", (senha) => entrarTecnico(senha));
  canal("config:ler", (chave) => { conferirTecnico(chave); return srv.cfg; });
  canal("config:salvar", (chave, c) => { conferirTecnico(chave); return srv.configurar(c); });
  canal("balanca:portas", (chave) => { conferirTecnico(chave); return listarPortas(); });
  canal("balanca:detectar", (chave, porta) => { conferirTecnico(chave); return srv.detectarBalanca(porta); });
  canal("balanca:diagnostico", () => srv.balanca.diagnostico());
  canal("pdv:procurar", (chave) => { conferirTecnico(chave); return procurarBancos(); });
  canal("pasta:escolher", async (chave, atual) => {
    conferirTecnico(chave);
    const r = await dialog.showOpenDialog(painel, { title: "Pasta do PDV+", defaultPath: atual || "C:\\", properties: ["openDirectory"] });
    return r.canceled ? null : r.filePaths[0];
  });
  // aparência do quiosque (0.3.8): logo do restaurante e cor da tela
  canal("marca:escolherLogo", async (chave) => {
    conferirTecnico(chave);
    // ALIBER_LOGO_TESTE: só nos testes automáticos (testes/electron-marca.cjs), no lugar da janela de escolher arquivo
    const teste = process.env.ALIBER_DEV && process.env.ALIBER_LOGO_TESTE;
    const r = teste ? { canceled: false, filePaths: [teste] } : await dialog.showOpenDialog(painel, { title: "Logo do restaurante", properties: ["openFile"], filters: [{ name: "Imagem (PNG ou JPG)", extensions: ["png", "jpg", "jpeg"] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return srv.prepararLogo(lerLogo(r.filePaths[0]));
  });
  canal("marca:logoAtual", (chave) => { conferirTecnico(chave); return srv.logoAtual(); });
  canal("marca:tema", (cor) => temaDaCor(cor));
  canal("modo:termos", (modo) => termosDoModo(modo));   // frases do modo do quiosque (prévia no Técnico)
  canal("pasta:abrirDados", () => shell.openPath(srv.fila.arquivo.replace(/fila\.json$/, "")));
  canal("versoes:listar", async (chave) => {
    conferirTecnico(chave);
    return { atual: app.getVersion(), versoes: await listarVersoes(app.getVersion(), (u, o) => net.fetch(u, o)) };
  });
  canal("versoes:instalar", (chave, versao) => {
    conferirTecnico(chave);
    if (!/^\d+\.\d+\.\d+$/.test(String(versao))) throw new Error("Versão inválida.");
    return atualizacao.instalarVersao(String(versao));
  });
  canal("versoes:estado", () => atualizacao.estado);

  // vigia do foco: o quiosque precisa ter o teclado (o leitor de código no modo teclado "digita" nele)
  setInterval(() => { vidro.porCima(); if (!srv?.robo?.ocupado) focarQuiosque().catch(() => {}); }, 2000);

  // o quiosque abre primeiro: se algo falhar ao ligar balança/leitor/robô, a tela aparece mesmo assim
  abrirQuiosque();
  try { srv.iniciar(); } catch (e) { console.error("[iniciar]", e); }

  tray = new Tray(ICONE_BANDEJA);
  tray.setToolTip("Aliber Autopesagem");
  montarMenu();
  tray.on("click", () => abrirPainel());

  // Atalhos GLOBAIS: funcionam com qualquer janela na frente (antes só com o quiosque em foco, e no modo
  // vidro / com o foco no PDV+ eles não chegavam). Se outro programa já usa o atalho, fica o da tela.
  const atalhos = { "CommandOrControl+Shift+P": () => abrirPainel(), "CommandOrControl+Shift+M": () => tecnico.alternar() };
  for (const [tecla, fn] of Object.entries(atalhos)) {
    try { if (!globalShortcut.register(tecla, fn)) console.warn("[atalho] outro programa já usa", tecla); } catch (e) { console.warn("[atalho]", tecla, e); }
  }
});

function montarMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Abrir painel (Ctrl+Shift+P)", click: () => abrirPainel() },
    tecnico.ligado
      ? { label: "Voltar ao quiosque (Ctrl+Shift+M)", click: () => tecnico.desligar() }
      : { label: "Modo técnico: esconder o quiosque (Ctrl+Shift+M)", click: () => tecnico.ligar() },
    { label: "Abrir quiosque", click: () => voltarAoQuiosque() },
    { type: "separator" },
    { label: "Sair", click: () => app.quit() },
  ]));
}

app.on("will-quit", () => { try { globalShortcut.unregisterAll(); } catch {} });

app.on("before-quit", () => { try { srv?.parar(); } catch {} });
app.on("window-all-closed", (e) => { /* continua na bandeja: o robô e a fila seguem trabalhando */ });
