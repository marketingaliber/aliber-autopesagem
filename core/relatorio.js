// RELATÓRIO PARA O SUPORTE — junta numa pasta tudo o que ajuda a ajustar o robô:
//   relatorio.txt   resumo legível (versão, configuração, robô, pedidos com erro e o passo a passo de cada falha)
//   fila.json       pedidos (sem dados de cartão/senha: aqui só há comanda, peso e produtos)
//   registro-*.log  registro do dia a dia (últimos 2 meses)
//   diagnostico/    fotos da tela do PDV+ tiradas nas falhas (o quiosque não aparece nelas)
// Quem compacta em .zip é o app/main.js (PowerShell Compress-Archive, só no Windows).
import fs from "node:fs";
import path from "node:path";

const linha = (t = "") => t + "\n";
const quando = (iso) => (iso ? new Date(iso).toLocaleString("pt-BR") : "-");

export function gerarRelatorio({ pastaDados, destino, versao, cfg, painel, fila }) {
  const carimbo = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dir = path.join(destino, `Relatorio-Autopesagem-${carimbo}`);
  fs.mkdirSync(dir, { recursive: true });

  const itens = fila.listar();
  const comProblema = itens.filter((i) => i.ultimoErro || i.erro || ["erro", "duvida", "pendente"].includes(i.status) || (i.tentativas || 0) > 1);
  let t = "";
  t += linha("ALIBER AUTOPESAGEM - RELATÓRIO PARA O SUPORTE");
  t += linha(`Gerado em: ${new Date().toLocaleString("pt-BR")}   Versão: ${versao}   Windows: ${process.platform} ${process.arch}`);
  t += linha();
  t += linha("CONFIGURAÇÃO");
  t += linha(`  Pasta do PDV+: ${cfg.pastaPdv}`);
  t += linha(`  Produto do self-service: ${cfg.produtoKg || "(não configurado)"}${painel.produtoKg ? ` = ${painel.produtoKg.nome} R$ ${painel.produtoKg.preco}/kg` : ""}`);
  t += linha(`  Robô: ${cfg.robo.modo}   Processo do PDV+: ${cfg.robo.processos || "pdv_mais"}   Durante o lançamento: ${cfg.robo.quiosqueDurante === "vidro" ? "fundo" : (cfg.robo.quiosqueDurante || "fundo")}   Atendente: ${cfg.robo.atendente || "-"}`);
  t += linha(`  Voz do quiosque: ${cfg.voz?.ligada === false ? "desligada" : `ligada (volume ${cfg.voz?.volume ?? 100}, velocidade ${cfg.voz?.velocidade ?? 1})`}`);
  t += linha(`  Balança: ${cfg.balanca.origem} ${cfg.balanca.porta} ${cfg.balanca.baud}   Leitor: ${cfg.leitor.modo}${cfg.leitor.modo === "serial" ? " " + cfg.leitor.porta : ""}`);
  t += linha(`  Inatividade: ${cfg.fluxo.inatividadeS}s   Comanda: até ${cfg.fluxo.comandaMaxDigitos} dígitos${cfg.fluxo.comandaPrefixo ? ", prefixo " + cfg.fluxo.comandaPrefixo : ""}`);
  t += linha();
  t += linha("SITUAÇÃO AGORA");
  t += linha(`  Quiosque: ${painel.quiosque.frase}   Balança: ${painel.balanca.estado}${painel.balanca.erro ? " (" + painel.balanca.erro + ")" : ""}`);
  t += linha(`  Robô: ${painel.robo.pausado ? "PARADO - " + painel.robo.pausado : painel.robo.ocupado ? "lançando" : "pronto"}${painel.robo.esperandoQuiosque ? " (esperando o quiosque ficar livre: " + (painel.robo.motivoEspera || "?") + ")" : ""}`);
  t += linha(`  Último erro do robô: ${painel.robo.ultimoErro || "-"}`);
  t += linha(`  Catálogo do PDV+: ${painel.catalogo ? `${painel.catalogo.produtos} produtos, ${painel.catalogo.codigosBarras} códigos de barras, ${painel.catalogo.comandas} comandas, ${painel.catalogo.fotos || 0} fotos` : "não lido"}${painel.erroCatalogo ? " - " + painel.erroCatalogo : ""}`);
  t += linha(`  Pedidos: ${Object.entries(painel.contagem).map(([k, v]) => `${k} ${v}`).join(", ") || "nenhum"}`);
  t += linha();
  const tc = painel.testeComandas;
  if (tc) {
    t += linha("TESTE DAS COMANDAS (Painel > Teste)");
    t += linha(`  ${quando(tc.inicio)} a ${tc.rodando ? "(rodando)" : quando(tc.fim)}: ${tc.ok} de ${tc.total} abriram certo, ${tc.falhas} falharam, ${tc.peloTitulo} conferidas pelo título; fim: ${tc.motivoFim || "-"}`);
    for (const r of (tc.resultados || []).filter((x) => !x.ok)) t += linha(`    comanda ${r.numero}: ${r.erro}`);
    if ((tc.mudancas || []).length) t += linha(`  COMANDAS QUE MUDARAM NO PDV+: ${tc.mudancas.map((m) => `${m.numero} (${m.antes.aberta ? "aberta" : "fechada"} -> ${m.depois.aberta ? "aberta" : "fechada"})`).join(", ")}`);
    if (tc.erroBanco) t += linha(`  banco não conferido: ${tc.erroBanco}`);
    const ms = (tc.resultados || []).filter((x) => x.ok && x.ms != null).map((x) => x.ms);
    if (ms.length) t += linha(`  tempo por comanda: média ${(ms.reduce((a, b) => a + b, 0) / ms.length / 1000).toFixed(1)} s, maior ${(Math.max(...ms) / 1000).toFixed(1)} s`);
    t += linha();
  }
  t += linha(`PEDIDOS COM PROBLEMA (${comProblema.length})`);
  for (const i of comProblema.slice(0, 40)) {
    t += linha(`- ${quando(i.criadoEm)}  comanda ${i.comanda ?? "-"}  situação ${i.status}  tentativas ${i.tentativas || 0}`);
    if (i.prato) t += linha(`    prato ${i.prato.liquidoKg} kg (${i.prato.nome}, código ${i.prato.codigo})`);
    for (const b of i.bebidas || []) t += linha(`    ${b.qtd}x ${b.nome} (lido ${b.lido || b.codigo})`);
    if (i.erro || i.ultimoErro) t += linha(`    ERRO: ${i.erro || i.ultimoErro}`);
    if (i.diagnostico) {
      if (i.diagnostico.foto) t += linha(`    foto: diagnostico/${path.basename(i.diagnostico.foto)}`);
      t += linha("    passo a passo:");
      for (const p of i.diagnostico.trilha || []) t += linha(`      ${p.em} ${p.passo} ${Object.entries(p).filter(([k]) => !["em", "passo"].includes(k)).map(([k, v]) => `${k}=${v}`).join(" ")}`);
    }
    for (const h of (i.historico || []).slice(-8)) t += linha(`    ${quando(h.em)} -> ${h.status}${h.erro ? " (" + h.erro + ")" : ""}`);
  }
  fs.writeFileSync(path.join(dir, "relatorio.txt"), t);
  fs.writeFileSync(path.join(dir, "fila.json"), JSON.stringify(itens.slice(0, 500), null, 1));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(cfg, null, 2));
  try { fs.copyFileSync(path.join(pastaDados, "teste-comandas.json"), path.join(dir, "teste-comandas.json")); } catch {}

  // registros dos últimos 2 meses
  try {
    const logs = fs.readdirSync(pastaDados).filter((f) => /^registro-\d{4}-\d{2}\.log$/.test(f)).sort().slice(-2);
    for (const f of logs) fs.copyFileSync(path.join(pastaDados, f), path.join(dir, f));
  } catch {}
  // fotos das falhas
  try {
    const diag = path.join(pastaDados, "diagnostico");
    if (fs.existsSync(diag)) {
      fs.mkdirSync(path.join(dir, "diagnostico"), { recursive: true });
      for (const f of fs.readdirSync(diag).filter((x) => x.endsWith(".png")).sort().slice(-40)) fs.copyFileSync(path.join(diag, f), path.join(dir, "diagnostico", f));
    }
  } catch {}
  return dir;
}
