// Aliber Autopesagem — processo principal (Electron).
//
// Duas janelas:
//   - QUIOSQUE: tela cheia para o cliente (prato, bebidas, comanda). O leitor de código no modo teclado
//     "digita" aqui; as teclas são lidas pelo processo principal (o cliente não precisa clicar em nada).
//   - PAINEL: para o atendente (pedidos, pendentes, robô) e para o técnico (configurações, versão, com senha).
//     Abre pelo ícone perto do relógio ou com Ctrl+Shift+P no quiosque.
import { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, net, screen } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { Servico } from "../core/servico.js";
import { listarPortas, detectar } from "../core/balanca.js";
import { procurarBancos } from "../core/pdv.js";
import { entrar as entrarTecnico, conferir as conferirTecnico } from "../core/tecnico.js";
import { listarVersoes, urlInstalador } from "../core/versoes.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ICONE = path.join(here, "assets", "icon.png");
app.setAppUserModelId("br.com.aliber.autopesagem");
if (!app.requestSingleInstanceLock()) app.quit();

let quiosque = null, painel = null, tray = null, srv = null;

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

const webPrefs = { preload: path.join(here, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true };

function abrirQuiosque() {
  if (quiosque && !quiosque.isDestroyed()) {
    quiosque.restore(); quiosque.show();
    if (!process.env.ALIBER_DEV) quiosque.setFullScreen(true);
    vidro.preparar(); quiosque.focus(); return;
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
  quiosque.once("ready-to-show", () => vidro.preparar());
  quiosque.on("closed", () => { quiosque = null; });
}

/*
 * MODO VIDRO — uma tela só, sem hardware extra.
 * O quiosque fica SEMPRE por cima, em tela cheia, e nunca aparece nas fotos de tela (o robô "enxerga" o PDV+
 * que está por baixo). Enquanto o robô lança, o quiosque também deixa os cliques atravessarem e não pega o
 * foco: o mouse e o teclado do robô chegam no PDV+, e o cliente continua vendo só o quiosque.
 * É a mesma técnica da faixa "NÃO MEXA NO MOUSE" do Aliber Faturador (WS_EX_TRANSPARENT + exclusão da captura).
 */
const vidro = {
  ligado: false,
  preparar() {
    if (!quiosque || quiosque.isDestroyed()) return;
    quiosque.setAlwaysOnTop(true, "screen-saver");
    quiosque.setContentProtection(true);          // Windows 10 2004+: fora das capturas de tela (o robô vê o PDV+)
  },
  painelEscondido: false,
  ligar() {
    this.ligado = true;
    // o painel fica por cima de tudo e aparece nas fotos de tela: some enquanto o robô trabalha
    if (painel && !painel.isDestroyed() && painel.isVisible()) { this.painelEscondido = true; painel.hide(); }
    if (!quiosque || quiosque.isDestroyed()) return;
    if (srv?.cfg?.robo?.quiosqueDurante === "esconder") {
      // reserva: o quiosque sai da frente por alguns segundos e o PDV+ aparece (sempre funciona)
      this.escondido = true;
      quiosque.hide();
      return;
    }
    quiosque.setIgnoreMouseEvents(true);           // cliques atravessam para o PDV+
    quiosque.setFocusable(false);                  // o teclado do robô vai para o PDV+
    quiosque.webContents.send("vidro", true);
  },
  desligar() {
    this.ligado = false;
    if (quiosque && !quiosque.isDestroyed() && this.escondido) {
      this.escondido = false;
      quiosque.show();
      if (!process.env.ALIBER_DEV) quiosque.setFullScreen(true);
      this.preparar();
      quiosque.focus();
    } else if (quiosque && !quiosque.isDestroyed()) {
      quiosque.setIgnoreMouseEvents(false);
      quiosque.setFocusable(true);
      quiosque.showInactive();
      quiosque.focus();                            // o leitor (modo teclado) volta a "digitar" no quiosque
      quiosque.webContents.send("vidro", false);
    }
    if (this.painelEscondido && painel && !painel.isDestroyed()) { painel.showInactive(); }
    this.painelEscondido = false;
    // o Windows pode deixar o foco do teclado no PDV+: aí as bipadas iriam para o PDV+. Devolve à força.
    setTimeout(() => focarQuiosque(), 150);
  },
};

const hwndDe = (w) => { try { const b = w.getNativeWindowHandle(); return b.length >= 8 ? b.readBigUInt64LE(0).toString() : String(b.readUInt32LE(0)); } catch { return null; } };

async function focarQuiosque() {
  if (!quiosque || quiosque.isDestroyed() || !quiosque.isVisible() || quiosque.isMinimized() || vidro.ligado) return;
  if (painel && !painel.isDestroyed() && painel.isFocused()) return;   // atendente/técnico usando o painel
  if (quiosque.isFocused()) return;
  quiosque.focus();
  await new Promise((r) => setTimeout(r, 120));
  if (!quiosque.isFocused()) {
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

// abrir o atalho com o programa já rodando (ex.: quiosque fechado, programa na bandeja): volta o quiosque
app.on("second-instance", () => abrirQuiosque());

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  srv = new Servico({ pasta: process.env.ALIBER_DADOS || path.join(app.getPath("appData"), "Aliber Autopesagem"), vidro });

  // estado do quiosque: manda no máximo 5 vezes por segundo
  let ultimoEnvio = 0, pendente = null;
  srv.on("estado", (e) => {
    pendente = e;
    const agora = Date.now();
    if (agora - ultimoEnvio < 200) return;
    ultimoEnvio = agora;
    quiosque?.webContents.send("estado", { ...pendente, mostrarValor: srv.cfg.mostrarValor });
  });

  canal("app:info", () => ({ versao: app.getVersion(), instalado: app.isPackaged, plataforma: process.platform }));
  canal("quiosque:estado", () => ({ ...srv.fluxo.estado(), mostrarValor: srv.cfg.mostrarValor }));
  canal("painel:estado", () => srv.painel());
  canal("painel:abrirQuiosque", () => abrirQuiosque());
  canal("quiosque:abrirPainel", () => abrirPainel());
  canal("quiosque:minimizar", () => { if (quiosque) { quiosque.setFullScreen(false); quiosque.setAlwaysOnTop(false); quiosque.minimize(); } });
  canal("quiosque:codigo", (c) => { srv.codigo(String(c || "").slice(0, 64)); return true; });
  canal("fila:resolver", (id, comanda) => srv.fila.resolverPendente(id, comanda));
  canal("fila:repetir", (id) => srv.fila.repetir(id));
  canal("fila:confirmar", (id) => srv.fila.confirmarManual(id));
  canal("fila:descartar", (id, motivo) => srv.fila.descartar(id, motivo));
  canal("robo:pausar", () => srv.robo.pausar("Pausado pelo atendente"));
  canal("robo:retomar", () => srv.robo.retomar());
  canal("robo:lancarAgora", (id) => srv.robo.lancarAgora(id));
  canal("balanca:liberar", () => srv.prato.liberar());
  canal("robo:diagnosticar", async () => {
    const r = await srv.diagnosticarRobo();
    if (r.foto) { try { r.fotoDados = "data:image/png;base64," + fs.readFileSync(r.foto).toString("base64"); } catch {} }
    return r;
  });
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
  canal("balanca:detectar", (chave, porta) => { conferirTecnico(chave); return detectar(porta); });
  canal("balanca:diagnostico", () => srv.balanca.diagnostico());
  canal("pdv:procurar", (chave) => { conferirTecnico(chave); return procurarBancos(); });
  canal("pasta:escolher", async (chave, atual) => {
    conferirTecnico(chave);
    const r = await dialog.showOpenDialog(painel, { title: "Pasta do PDV+", defaultPath: atual || "C:\\", properties: ["openDirectory"] });
    return r.canceled ? null : r.filePaths[0];
  });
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
  setInterval(() => { if (!srv?.robo?.ocupado) focarQuiosque().catch(() => {}); }, 2000);

  // o quiosque abre primeiro: se algo falhar ao ligar balança/leitor/robô, a tela aparece mesmo assim
  abrirQuiosque();
  try { srv.iniciar(); } catch (e) { console.error("[iniciar]", e); }

  tray = new Tray(ICONE);
  tray.setToolTip("Aliber Autopesagem");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Abrir painel", click: () => abrirPainel() },
    { label: "Abrir quiosque", click: () => abrirQuiosque() },
    { type: "separator" },
    { label: "Sair", click: () => app.quit() },
  ]));
  tray.on("click", () => abrirPainel());
});

app.on("before-quit", () => { try { srv?.parar(); } catch {} });
app.on("window-all-closed", (e) => { /* continua na bandeja: o robô e a fila seguem trabalhando */ });
