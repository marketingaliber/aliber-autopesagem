// Configuração do Aliber Autopesagem, em %APPDATA%\Aliber Autopesagem (nunca apagar).
import fs from "node:fs";
import path from "node:path";
import { PADRAO_PRATO } from "./prato.js";
import { PADRAO_FLUXO } from "./fluxo.js";

let pasta = null;

export const PADRAO = {
  pastaPdv: "C:\\PDV+",
  produtoKg: "",            // código do produto do self-service (por quilo) no PDV+
  mostrarValor: true,
  // 0.3.3: o quiosque fala as instruções (voz do Windows em português); volume 0-100, velocidade 0.8-1.3
  // 0.3.8: sinal = som curto quando o peso registra (a tela diz "aguarde o sinal"); usa o volume da voz
  voz: { ligada: true, volume: 100, velocidade: 1, sinal: true },
  // 0.3.8: logo do restaurante (<dados>\marca\logo-<hash>.png) e a cor da tela; cor "" = cores da Aliber.
  // placa = cartão atrás da logo (logo com fundo próprio ou desenho escuro); boasvindas = frase na tela inicial
  marca: { logo: "", cor: "", placa: "", boasvindas: "", cores: "" },   // cores: as cores lidas da logo (para o Técnico)
  balanca: { ativa: true, origem: "serial", porta: "COM1", baud: 9600, dataBits: 8, paridade: "None", stopBits: "One",
    protocolo: "auto", intervaloMs: 300, casasDecimais: 3, capacidadeKg: 15 },
  prato: { ...PADRAO_PRATO },
  fluxo: { ...PADRAO_FLUXO },
  // segurarBipadas: com o quiosque na tela e o foco em outro programa (PDV+), a bipada vai para o quiosque (gancho)
  leitor: { modo: "teclado", porta: "COM3", baud: 9600, segurarBipadas: true },
  // processos: processo do PDV+ (pdv_mais.exe); quiosqueDurante: "fundo" (0.3.2: quiosque continua funcionando
  // por cima e o robô lança por baixo; "vidro" das versões antigas = fundo), "aguarde" (tela Aguarde) ou "esconder"
  // atendente: nome que o robô escolhe quando o PDV+ pergunta "Selecione o atendente" ao salvar (Galpão 17/12)
  robo: { modo: "simulacao", processos: "pdv_mais", quiosqueDurante: "fundo", atendente: "Geilson" },
};

export function iniciar(p) { pasta = p; fs.mkdirSync(pasta, { recursive: true }); }
export const pastaDados = () => pasta;
const arq = () => path.join(pasta, "config.json");

function juntar(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    out[k] = v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object" ? juntar(base[k], v) : v;
  }
  return out;
}

export function config() {
  let salvo = {};
  try { salvo = JSON.parse(fs.readFileSync(arq(), "utf8")); } catch {}
  const c = juntar(PADRAO, salvo);
  // até a 0.3.1 o padrão era "vidro" (tela Aguarde); desde a 0.3.2 o vidro trabalha em segundo plano ("fundo")
  if (c.robo && c.robo.quiosqueDurante === "vidro") c.robo.quiosqueDurante = "fundo";
  return c;
}

export function salvarConfig(c) {
  const nova = juntar(config(), c);
  const tmp = arq() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(nova, null, 2));
  try { if (fs.existsSync(arq())) fs.copyFileSync(arq(), arq() + ".anterior"); } catch {}
  fs.renameSync(tmp, arq());
  return nova;
}

/** Registro do dia a dia (para o suporte), um arquivo por mês. */
export function registrar(evento, dados) {
  if (!pasta) return;
  const agora = new Date();
  const linha = JSON.stringify({ em: agora.toISOString(), evento, dados }) + "\n";
  try { fs.appendFileSync(path.join(pasta, `registro-${agora.toISOString().slice(0, 7)}.log`), linha); } catch {}
}
