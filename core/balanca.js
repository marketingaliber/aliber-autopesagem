/**
 * BALANÇA — leitura do peso (Toledo Prix 3 e compatíveis).
 *
 * Como lê: um pequeno script PowerShell (src/ps/balanca.ps1) abre a porta COM com o .NET do próprio
 * Windows e repassa os bytes para cá. Assim o programa não depende de drivers nem de módulos
 * nativos, e funciona com cabo serial ou adaptador USB-serial.
 *
 * Protocolos (ver parsearToledo):
 *  - "auto" (padrão): manda ENQ a cada intervalo E aceita o que a balança mandar sozinha. Serve para
 *    a Prix 3 em Prt2/contínuo (modo "L", configuração do documento da Cervantes: 9600 8N1) e para
 *    balanças que só respondem quando perguntadas.
 *  - "continuo": só escuta. "toledo-enq": pergunta e espera a resposta (mesmo efeito do auto).
 * Respostas especiais: "IIIII" instável, "NNNNN" negativo, "SSSSS" sobrecarga.
 *
 * Também há um SIMULADOR, para testar o quiosque sem balança ligada.
 */
import { spawn, execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const STX = 0x02, ETX = 0x03;

const CR = 0x0d;

/**
 * Extrai leituras dos bytes recebidos. Devolve { leituras: [...], resto: Buffer }.
 *
 * Aceita os formatos que a Toledo usa:
 *  - pergunta/resposta (ENQ):  STX + 5 ou 6 dígitos + ETX            ex.: STX 00352 ETX
 *  - contínuo (Prix 3 em "L"): STX + 3 bytes de estado + 6 dígitos de peso + 6 de tara + CR (+ checksum)
 *  - linhas de texto:          "  0.352 kg" + CR/LF
 * O quadro termina em ETX ou em CR, o que vier primeiro.
 */
function parsearToledo(buf, casas = 3) {
  const leituras = [];
  let i = 0, ultimoFim = 0;
  while (i < buf.length) {
    const ini = buf.indexOf(STX, i);
    if (ini < 0) break;
    let fim = -1;
    for (let k = ini + 1; k < buf.length; k++) { if (buf[k] === ETX || buf[k] === CR) { fim = k; break; } if (buf[k] === STX) { fim = -2; i = k; break; } }
    if (fim === -2) { ultimoFim = i; continue; }               // quadro cortado: recomeça no próximo STX
    if (fim < 0) { ultimoFim = (buf.length - ini > 64) ? buf.length : ini; break; }  // incompleto: espera o resto
    const corpo = buf.slice(ini + 1, fim).toString("latin1");
    const l = interpretar(corpo, casas);
    leituras.push(l ? { ...l, bruto: corpo } : { estado: "ilegivel", kg: null, bruto: corpo });
    i = fim + 1; ultimoFim = i;
  }
  // Balanças em modo contínuo sem STX/ETX: linhas com número (ex.: "  0.352 kg\r\n")
  if (!leituras.length && buf.indexOf(STX) < 0) {
    const txt = buf.toString("latin1");
    const linhas = txt.split(/\r?\n|\r/);
    const restoTxt = linhas.pop();
    for (const l of linhas) {
      const m = /(-?\d+[.,]\d+|\d{4,6})/.exec(l);
      if (m) { const x = interpretar(m[1], casas); if (x) leituras.push({ ...x, bruto: l }); }
      else if (l.trim()) leituras.push({ estado: "ilegivel", kg: null, bruto: l });
    }
    return { leituras: leituras.filter(Boolean), resto: Buffer.from(restoTxt || "", "latin1") };
  }
  return { leituras: leituras.filter(Boolean), resto: buf.slice(ultimoFim) };
}

function interpretar(corpoBruto, casas) {
  if (corpoBruto == null) return null;
  // Contínuo Toledo: 3 bytes de estado + 6 dígitos de peso + 6 de tara
  const semEspaco = corpoBruto.replace(/[\r\n]/g, "");
  if (semEspaco.length >= 15 && /^\d{12}$/.test(semEspaco.slice(-12))) {
    const swa = semEspaco.charCodeAt(semEspaco.length - 15), swb = semEspaco.charCodeAt(semEspaco.length - 14);
    const peso = Number(semEspaco.slice(-12, -6));
    if (swb & 0x04) return { estado: "sobrecarga", kg: null };
    if (swb & 0x08) return { estado: "instavel", kg: null };          // balança em movimento
    if (swb & 0x02) return { estado: "negativo", kg: null };
    // casas decimais vêm nos 3 bits baixos do primeiro byte (código 5 = XXX.XXX); se vier estranho, usa a configuração
    const cod = swa & 0x07, dec = cod >= 3 && cod <= 6 ? cod - 2 : casas;
    return { estado: "ok", kg: peso / Math.pow(10, dec) };
  }
  const corpo = corpoBruto.trim();
  if (!corpo || /^[\s.,-]+$/.test(corpo)) return { estado: "vazia", kg: null };   // quadro em branco: prato vazio
  if (/^I+$/i.test(corpo)) return { estado: "instavel", kg: null };
  if (/^N+$/i.test(corpo)) return { estado: "negativo", kg: null };
  if (/^S+$/i.test(corpo)) return { estado: "sobrecarga", kg: null };
  const dec = /-?\d+[.,]\d+/.exec(corpo);
  if (dec) { const v = parseFloat(dec[0].replace(",", ".")); return isFinite(v) ? { estado: v < 0 ? "negativo" : "ok", kg: v < 0 ? null : v } : null; }
  const m = /\d{5,7}/.exec(corpo);                                   // primeiro grupo de 5 a 7 dígitos
  if (!m) { const d = corpo.replace(/\D/g, ""); if (d.length < 4 || d.length > 7) return null; return { estado: "ok", kg: Number(d) / Math.pow(10, casas) }; }
  return { estado: "ok", kg: Number(m[0]) / Math.pow(10, casas) };
}

/** Lista as portas COM do Windows com o nome amigável (ex.: "USB-SERIAL CH340 (COM4)"). */
function listarPortas() {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve([]);
    const ps = "$n=[System.IO.Ports.SerialPort]::GetPortNames(); $d=@{}; try{ Get-CimInstance Win32_PnPEntity -ErrorAction Stop | Where-Object { $_.Name -match '\\(COM\\d+\\)' } | ForEach-Object { if($_.Name -match '\\((COM\\d+)\\)'){ $d[$matches[1]]=$_.Name } } }catch{}; $n | Sort-Object -Unique | ForEach-Object { $_ + '|' + $d[$_] }";
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true, timeout: 15000 }, (err, out) => {
      if (err) return resolve([]);
      resolve(String(out).split(/\r?\n/).filter(Boolean).map((l) => { const [porta, nome] = l.split("|"); return { porta: porta.trim(), nome: (nome || porta).trim() }; }));
    });
  });
}

function caminhoScript(nome) {
  // Dentro do .exe os scripts ficam "embutidos"; o PowerShell precisa deles num arquivo de verdade.
  const destDir = path.join(os.tmpdir(), "AliberAutopesagem");
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, nome);
  fs.writeFileSync(dest, fs.readFileSync(path.join(__dirname, "ps", nome)));
  return dest;
}

class Balanca extends EventEmitter {
  constructor() {
    super();
    this.cfg = null; this.proc = null; this.sim = null; this.buf = Buffer.alloc(0);
    this.ultima = { estado: "desconectada", kg: null, em: 0, estavel: false };
    this.historico = []; this.tentativas = 0; this.parado = true; this.erro = null;
    this.zerarAprendizado();
    // DIAGNÓSTICO: os últimos bytes que chegaram da balança, como vieram (para o técnico ver na tela)
    this.diag = { bytesTotal: 0, ultimosBytes: Buffer.alloc(0), ultimoEm: 0, leiturasValidas: 0, aberta: false, quadros: [] };
  }

  iniciar(cfg) {
    this.parar();
    this.diag = { bytesTotal: 0, ultimosBytes: Buffer.alloc(0), ultimoEm: 0, leiturasValidas: 0, aberta: false, quadros: [] };
    this.cfg = { ...cfg }; this.parado = false; this.erro = null;
    this.zerarAprendizado();
    if (!cfg.ativa) { this.atualizar({ estado: "desligada", kg: null }); return; }
    if (cfg.origem === "simulador") return this.iniciarSimulador();
    this.iniciarSerial();
  }

  /**
   * O que o programa aprende sobre a balança enquanto lê:
   *  - mandaVazio: ela manda leitura com o prato vazio (0,000 ou quadro em branco)? Se manda, silêncio
   *    significa balança desligada/cabo solto. Se não manda (Prix 3 em "L"), silêncio significa prato vazio.
   *  - intervalos: de quanto em quanto tempo chegam as leituras com peso (para saber quando é "silêncio").
   */
  zerarAprendizado() { this.mandaVazio = false; this.intervalos = []; this.ultimaChegada = 0; }

  limiteSilencioMs() {
    if (!this.intervalos.length) return 2500;
    const ord = [...this.intervalos].sort((a, b) => a - b), med = ord[Math.floor(ord.length / 2)];
    return Math.max(2500, Math.min(8000, med * 4));
  }

  parar() {
    this.parado = true;
    if (this.vigia) { clearInterval(this.vigia); this.vigia = null; }
    if (this.proc) { try { this.proc.kill(); } catch {} this.proc = null; }
    if (this.sim) { clearInterval(this.sim.timer); this.sim = null; }
  }

  iniciarSerial() {
    const c = this.cfg;
    if (process.platform !== "win32") { this.erro = "Leitura serial só funciona no Windows."; this.atualizar({ estado: "erro", kg: null }); return; }
    const script = caminhoScript("balanca.ps1");
    const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
      "-Porta", c.porta, "-Baud", String(c.baud), "-DataBits", String(c.dataBits), "-Paridade", c.paridade,
      "-StopBits", c.stopBits, "-Enq", c.protocolo === "continuo" ? "0" : "1", "-IntervaloMs", String(c.intervaloMs || 300)];
    const p = spawn("powershell.exe", args, { windowsHide: true });
    this.proc = p; let linha = "";
    if (!this.vigia) this.vigia = setInterval(() => {
      // Balança que responde até vazia ficou muda por 10 s: reabre a porta (adaptador USB que "travou").
      if (this.proc && this.mandaVazio && this.diag.ultimoEm && Date.now() - this.diag.ultimoEm > 10000) {
        console.warn("[balanca] sem dados há 10 s, reabrindo a porta"); this.diag.ultimoEm = Date.now(); try { this.proc.kill(); } catch {}
      }
    }, 2000);
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", (d) => {
      linha += d;
      let k;
      while ((k = linha.indexOf("\n")) >= 0) { this.linhaScript(linha.slice(0, k).trim()); linha = linha.slice(k + 1); }
    });
    p.stderr.on("data", (d) => { this.erro = String(d).trim().slice(0, 300); });
    p.on("exit", () => {
      if (this.proc !== p) return;
      this.proc = null;
      if (this.parado) return;
      this.atualizar({ estado: "erro", kg: null });
      // tenta de novo com espera crescente (cabo solto, porta ocupada por outro programa)
      const espera = Math.min(15000, 1000 * Math.pow(2, this.tentativas++));
      setTimeout(() => { if (!this.parado && !this.proc) this.iniciarSerial(); }, espera);
    });
  }

  linhaScript(l) {
    if (!l) return;
    if (l === "OPEN") { this.tentativas = 0; this.erro = null; this.diag.aberta = true; return; }
    if (l.startsWith("ERR:")) { this.erro = l.slice(4).trim(); return; }
    if (l.startsWith("D:")) this.receberBytes(Buffer.from(l.slice(2), "base64"));
  }

  receberBytes(bytes) {
    this.diag.bytesTotal += bytes.length; this.diag.ultimoEm = Date.now();
    this.diag.ultimosBytes = Buffer.concat([this.diag.ultimosBytes, bytes]).slice(-96);
    this.buf = Buffer.concat([this.buf, bytes]);
    if (this.buf.length > 4096) this.buf = this.buf.slice(-256);
    const { leituras, resto } = parsearToledo(this.buf, this.cfg ? this.cfg.casasDecimais : 3);
    this.buf = resto;
    for (const l of leituras) {
      this.registrarQuadro(l);
      if (l.estado === "ilegivel") { this.historico = []; continue; }   // alguém mexeu no teclado da balança, ruído: recomeça a estabilidade
      if (l.estado === "ok") this.diag.leiturasValidas++;
      this.atualizar(l);
    }
  }

  /** Guarda os últimos quadros (só quando muda, ou a cada 5 s) para o técnico ver o que chega. */
  registrarQuadro(l) {
    const q = this.diag.quadros, ult = q[q.length - 1], agora = Date.now();
    const bruto = String(l.bruto || "").replace(/[\x00-\x1f\x7f-\xff]/g, (c) => `<${c.charCodeAt(0).toString(16).padStart(2, "0")}>`);
    if (ult && ult.bruto === bruto && agora - ult.em < 5000) { ult.vezes++; return; }
    q.push({ em: agora, bruto, estado: l.estado, kg: l.kg, vezes: 1 });
    if (q.length > 40) q.shift();
  }

  /** O que chegou da balança, em texto e em hexadecimal, para a tela de diagnóstico. */
  diagnostico() {
    const b = this.diag.ultimosBytes;
    const texto = Array.from(b).map((x) => x === 2 ? "<STX>" : x === 3 ? "<ETX>" : x === 13 ? "<CR>" : x === 10 ? "<LF>" : x === 5 ? "<ENQ>" : (x >= 32 && x < 127) ? String.fromCharCode(x) : `<${x.toString(16).padStart(2, "0")}>`).join("");
    const hex = Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join(" ");
    return { porta: this.cfg && this.cfg.porta, baud: this.cfg && this.cfg.baud, protocolo: this.cfg && this.cfg.protocolo, origem: this.cfg && this.cfg.origem,
      portaAberta: this.diag.aberta && !!this.proc, bytesTotal: this.diag.bytesTotal, ultimoEm: this.diag.ultimoEm, leiturasValidas: this.diag.leiturasValidas,
      texto, hex, erro: this.erro, ultima: this.ultima, quadros: this.diag.quadros.slice(-25) };
  }

  /** Recebe uma leitura e calcula se o peso está estável (o mesmo valor há algum tempo). */
  atualizar(l) {
    const agora = Date.now();
    const cap = Number(this.cfg && this.cfg.capacidadeKg) || 30;
    if (l.estado === "ok" && !(Number.isFinite(l.kg) && l.kg >= 0 && l.kg <= cap)) l = { estado: "fora-da-faixa", kg: null };
    if (this.cfg && this.cfg.origem === "serial") {
      if ((l.estado === "ok" && l.kg < 0.010) || l.estado === "vazia") this.mandaVazio = true;
      if (l.estado === "ok" && l.kg >= 0.010 && this.ultimaChegada) {
        const gap = agora - this.ultimaChegada;
        if (gap > 0 && gap < 10000) { this.intervalos.push(gap); if (this.intervalos.length > 15) this.intervalos.shift(); }
      }
      this.ultimaChegada = agora;
    }
    if (l.estado === "ok") {
      this.historico.push({ kg: l.kg, em: agora });
      this.historico = this.historico.filter((h) => agora - h.em <= 15000);
    } else {
      this.historico = [];
    }
    this.ultima = { estado: l.estado, kg: l.kg, em: agora };
    this.emit("leitura", this.ultima);
  }

  /**
   * Há quanto tempo (e por quantas leituras seguidas) o peso está parado dentro da tolerância.
   * Leituras com buraco de mais de 1,5 s entre elas não contam como sequência.
   */
  estabilidade(toleranciaKg) {
    const agora = Date.now(), h = this.historico;
    if (this.ultima.estado !== "ok" || agora - this.ultima.em > 1500 || !h.length) return { ms: 0, leituras: 0 };
    const ref = this.ultima.kg;
    let desde = agora, n = 0, anterior = agora;
    for (let i = h.length - 1; i >= 0; i--) {
      if (Math.abs(h[i].kg - ref) > toleranciaKg || anterior - h[i].em > 1500) break;
      desde = h[i].em; anterior = h[i].em; n++;
    }
    return { ms: agora - desde, leituras: n };
  }

  /** O peso ficou parado por pelo menos `ms` e por pelo menos `minLeituras` leituras seguidas? */
  estavelPor(ms, toleranciaKg, minLeituras = 1) {
    const e = this.estabilidade(toleranciaKg);
    return e.ms >= ms && e.leituras >= minLeituras;
  }

  /* ---------- SIMULADOR ----------
     O peso alvo é definido pela tela de testes (ou pela API /api/balanca/simular). A leitura
     oscila um pouco antes de estabilizar, como numa balança de verdade. */
  iniciarSimulador() {
    this.sim = { alvo: 0, atual: 0, timer: null };
    this.sim.timer = setInterval(() => {
      const s = this.sim; if (!s) return;
      const dif = s.alvo - s.atual;
      if (Math.abs(dif) > 0.006) {
        // oscila menos à medida que chega perto do peso final, como o prato assentando
        s.atual += dif * 0.5 + (Math.random() - 0.5) * Math.min(0.01, Math.abs(dif) * 0.3);
        this.atualizar({ estado: "instavel", kg: null });
      } else {
        s.atual = s.alvo;
        this.atualizar({ estado: "ok", kg: Math.round(s.atual * 1000) / 1000 });
      }
    }, 250);
  }
  simular(kg) { if (this.sim) this.sim.alvo = Math.max(0, Number(kg) || 0); }

  status() {
    const idadeMs = this.ultima.em ? Date.now() - this.ultima.em : null;
    const base = { idadeMs, semLeitura: false, mandaVazio: this.mandaVazio, origem: this.cfg ? this.cfg.origem : null, porta: this.cfg ? this.cfg.porta : null, erro: this.erro };
    const serialOk = this.cfg && this.cfg.origem === "serial" && this.ultima.em && this.ultima.estado !== "erro";
    if (serialOk && idadeMs > this.limiteSilencioMs()) {
      // Balança que manda o zero ficou muda = desligada ou cabo solto. A que não manda (Prix 3 em "L") = prato vazio.
      if (this.mandaVazio) return { ...this.ultima, ...base, estado: "sem-resposta", kg: null, erro: "A balança parou de responder (desligada ou cabo solto)." };
      return { ...this.ultima, ...base, semLeitura: true };
    }
    return { ...this.ultima, ...base };
  }
}

/** Procura a velocidade certa: abre a porta em cada baud, manda ENQ e vê se vem leitura válida. */
async function detectar(porta, bauds = [9600, 4800, 2400, 19200]) {
  if (process.platform !== "win32") return { ok: false, motivo: "Só no Windows." };
  const script = caminhoScript("balanca.ps1");
  for (const baud of bauds) {
    const r = await new Promise((resolve) => {
      const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
        "-Porta", porta, "-Baud", String(baud), "-DataBits", "8", "-Paridade", "None", "-StopBits", "One", "-Enq", "1", "-IntervaloMs", "250"], { windowsHide: true });
      let buf = Buffer.alloc(0), linha = "", erro = null;
      const fim = (v) => { try { p.kill(); } catch {} resolve(v); };
      const to = setTimeout(() => fim(null), 3500);
      p.stdout.setEncoding("utf8");
      p.stdout.on("data", (d) => {
        linha += d; let k;
        while ((k = linha.indexOf("\n")) >= 0) {
          const l = linha.slice(0, k).trim(); linha = linha.slice(k + 1);
          if (l.startsWith("ERR:")) erro = l.slice(4);
          if (l.startsWith("D:")) {
            buf = Buffer.concat([buf, Buffer.from(l.slice(2), "base64")]);
            const { leituras } = parsearToledo(buf, 3);
            if (leituras.length) { clearTimeout(to); fim({ baud, leitura: leituras[leituras.length - 1] }); }
          }
        }
      });
      p.on("exit", () => { clearTimeout(to); resolve(erro ? { erro } : null); });
    });
    if (r && r.erro) return { ok: false, motivo: r.erro };
    if (r) return { ok: true, baud: r.baud, leitura: r.leitura };
  }
  return { ok: false, motivo: "Nenhuma resposta válida. Confira o cabo (saída Prt2 da balança), a porta COM, o driver do adaptador USB-serial e a configuração da balança (9600, modo L). Veja também o painel Balança: diagnóstico." };
}

export { Balanca, parsearToledo, interpretar, listarPortas, detectar, caminhoScript };
