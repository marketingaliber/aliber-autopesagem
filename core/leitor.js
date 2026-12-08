// LEITOR DE CÓDIGO DE BARRAS
//
// Dois jeitos:
//   - teclado (padrão de fábrica dos leitores): o leitor "digita" o código + Enter. A tela do quiosque
//     separa o que veio do leitor (muito rápido) do que alguém digitou devagar. Ver `MontadorTeclado`.
//     Cuidado: se o robô estiver operando o PDV+ na hora da bipada, o código cai na tela do PDV+.
//   - serial (recomendado): o leitor configurado como "USB COM / porta serial virtual" não digita nada;
//     o código chega por aqui e nunca atrapalha o robô.
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { caminhoScript } from "./balanca.js";

/** Junta as teclas do leitor. Teclas com mais de `maxIntervaloMs` entre elas = digitação humana (ignorada). */
export class MontadorTeclado {
  constructor({ maxIntervaloMs = 60, minTamanho = 1 } = {}) { this.max = maxIntervaloMs; this.min = minTamanho; this.buf = ""; this.ult = 0; }
  tecla(key, agora = Date.now()) {
    if (key === "Enter" || key === "Tab") {
      const c = this.buf; this.buf = "";
      return c.length >= this.min ? c : null;
    }
    if (key.length !== 1) return null;
    if (this.buf && agora - this.ult > this.max) this.buf = "";
    this.buf += key; this.ult = agora;
    return null;
  }
}

/** Separa os códigos que chegam pela serial (terminados em CR, LF ou ambos). */
export function separarCodigos(texto) {
  const partes = texto.split(/\r\n|\r|\n/);
  const resto = partes.pop();
  return { codigos: partes.map((p) => p.replace(/[\x00-\x1f]/g, "").trim()).filter(Boolean), resto };
}

export class LeitorSerial extends EventEmitter {
  constructor() { super(); this.proc = null; this.parado = true; this.buf = ""; this.erro = null; this.aberta = false; this.tentativas = 0; }

  iniciar(cfg) {
    this.parar();
    this.cfg = cfg; this.parado = false; this.erro = null;
    if (process.platform !== "win32") { this.erro = "Leitor serial só funciona no Windows."; return; }
    this.abrir();
  }

  abrir() {
    const c = this.cfg;
    const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", caminhoScript("balanca.ps1"),
      "-Porta", c.porta, "-Baud", String(c.baud || 9600), "-DataBits", "8", "-Paridade", "None", "-StopBits", "One", "-Enq", "0", "-IntervaloMs", "50"], { windowsHide: true });
    this.proc = p; let linha = "";
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", (d) => {
      linha += d; let k;
      while ((k = linha.indexOf("\n")) >= 0) {
        const l = linha.slice(0, k).trim(); linha = linha.slice(k + 1);
        if (l === "OPEN") { this.aberta = true; this.tentativas = 0; this.erro = null; }
        else if (l.startsWith("ERR:")) this.erro = l.slice(4);
        else if (l.startsWith("D:")) {
          const { codigos, resto } = separarCodigos(this.buf + Buffer.from(l.slice(2), "base64").toString("latin1"));
          this.buf = resto.slice(-200);
          for (const cod of codigos) this.emit("codigo", cod);
        }
      }
    });
    p.on("exit", () => {
      if (this.proc !== p) return;
      this.proc = null; this.aberta = false;
      if (this.parado) return;
      setTimeout(() => { if (!this.parado && !this.proc) this.abrir(); }, Math.min(15000, 1000 * 2 ** this.tentativas++));
    });
  }

  parar() { this.parado = true; if (this.proc) { try { this.proc.kill(); } catch {} this.proc = null; } this.aberta = false; }
  status() { return { modo: "serial", porta: this.cfg?.porta, aberta: this.aberta, erro: this.erro }; }
}
