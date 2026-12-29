"use strict";
// Painel do atendente e do técnico.
const $ = (s) => document.querySelector(s);
const A = window.aliber;
const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const brl = (v) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const kg = (v) => Number(v || 0).toFixed(3).replace(".", ",");
const hora = (iso) => (iso ? new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "");
const NOMES = { aguardando: "Aguardando", lancando: "Lançando", conferido: "Lançado", erro: "Erro", duvida: "Conferir", pendente: "Sem comanda", descartado: "Descartado" };
let chave = null;

// abas
document.querySelectorAll("nav [data-aba]").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll("nav [data-aba]").forEach((x) => x.classList.toggle("on", x === b));
  document.querySelectorAll("main > section").forEach((s) => s.classList.toggle("oculto", s.id !== "aba-" + b.dataset.aba));
}));
$("#abrir-quiosque").addEventListener("click", () => A.abrirQuiosque());

let ITEM = "Prato";                         // "Prato" ou "Pão": modo do quiosque (Técnico > Modo do quiosque)
function itensTxt(p) {
  const l = [];
  if (p.prato) l.push(`${ITEM} ${kg(p.prato.liquidoKg)} kg (${brl(p.prato.valor)})`);
  for (const b of p.bebidas || []) l.push(`${b.qtd}x ${esc(b.nome)}`);
  return l.join("<br>") || "-";
}

async function agir(fn) { try { await fn(); } catch (e) { alert(e.message); } atualizar(); }

function desenhar(s) {
  ITEM = s.quiosque?.termos?.item || "Prato";
  // faixas de alerta
  const f = [];
  if ((c0 => (c0.erro || 0) + (c0.duvida || 0))(s.contagem) || s.robo.ultimoErro) f.push(`<div class="faixa aviso">O robô teve erros. <button class="b" data-a="relatorio">Gerar relatório para o suporte</button></div>`);
  if (s.modoTecnico?.ligado) f.push(`<div class="faixa aviso">Modo técnico: o quiosque está minimizado e o robô está esperando. Volta sozinho às ${hora(new Date(s.modoTecnico.voltaEm).toISOString())}. <button class="b" data-a="sair-tecnico">Voltar ao quiosque (Ctrl+Shift+M)</button></div>`);
  if (s.robo.pausado) f.push(`<div class="faixa erro">Robô parado: ${esc(s.robo.pausado)} <button class="b" data-a="retomar">Liberar robô</button></div>`);
  if (s.erroCatalogo) f.push(`<div class="faixa erro">${esc(s.erroCatalogo)}</div>`);
  if (!s.produtoKg) f.push(`<div class="faixa aviso">O produto vendido por quilo não está configurado (Técnico) ou não foi encontrado no PDV+. O quiosque não pesa sem ele.</div>`);
  if (s.robo.modo === "simulacao") f.push(`<div class="faixa aviso">Robô em SIMULAÇÃO: os pedidos não vão para o PDV+.</div>`);
  if (s.catalogo && !s.catalogo.codigosBarras) f.push(`<div class="faixa aviso">Nenhum produto tem código de barras cadastrado no PDV+. Cadastre o código dos produtos (bebidas etc.) para o cliente bipar.</div>`);
  $("#faixas").innerHTML = f.join("");

  const b = s.balanca;
  const balTxt = b.estado === "ok" ? `${kg(b.kg)} kg` : b.semLeitura ? "vazia" : b.estado;
  const c = s.contagem;
  $("#cartoes").innerHTML = [
    ["Quiosque", esc(s.quiosque.frase)],
    ["Balança", `<span class="${["erro", "sem-resposta", "desconectada"].includes(b.estado) ? "erro" : "ok"}">${esc(balTxt)}</span>`],
    ["Robô", s.robo.pausado ? `<span class="erro">parado</span>` : s.robo.ocupado ? "lançando…" : s.robo.esperandoQuiosque ? `<span class="aviso">esperando o quiosque ficar livre</span>${s.robo.motivoEspera ? `<br><small>${esc(s.robo.motivoEspera)}</small>` : ""}` : `<span class="ok">pronto</span> <small>(${esc(s.robo.modo)})</small>`],
    ["Na fila", `${(c.aguardando || 0) + (c.lancando || 0)}`],
    ["Para conferir", `<span class="${(c.erro || 0) + (c.duvida || 0) ? "erro" : ""}">${(c.erro || 0) + (c.duvida || 0)}</span>`],
    ["Produto por quilo", s.produtoKg ? `${esc(s.produtoKg.nome)} · ${brl(s.produtoKg.preco)}/kg` : `<span class="erro">não configurado</span>`],
  ].map(([t, v]) => `<div class="cartao"><b>${t}</b><span>${v}</span></div>`).join("");

  const pend = s.fila.filter((i) => i.status === "pendente");
  $("#pendentes").innerHTML = pend.length ? `<div style="margin:4px 0 10px"><button class="b per" data-a="descartar-pendentes" data-n="${pend.length}">Descartar todas as pendências (${pend.length})</button></div><table><tr><th>Quando</th><th>Itens</th><th>Comanda</th></tr>${pend.map((i) => `
    <tr><td>${hora(i.criadoEm)}</td><td>${itensTxt(i)}</td>
    <td><input class="n" data-cmd="${i.id}" placeholder="nº"> <button class="b pri" data-a="resolver" data-id="${i.id}">Lançar</button>
    <button class="b per" data-a="descartar" data-id="${i.id}">Descartar</button></td></tr>`).join("")}</table>` : `<div class="vazio">Nenhuma pesagem pendente.</div>`;

  const fila = s.fila.filter((i) => i.status !== "pendente");
  const problemas = fila.filter((i) => ["erro", "duvida"].includes(i.status)).length;
  $("#fila").innerHTML = fila.length ? `${problemas ? `<div style="margin:4px 0 10px"><button class="b per" data-a="descartar-problemas" data-n="${problemas}">Descartar todos os erros / conferir (${problemas})</button></div>` : ""}<table><tr><th>Quando</th><th>Comanda</th><th>Itens</th><th>Situação</th><th></th></tr>${fila.map((i) => `
    <tr><td>${hora(i.criadoEm)}</td><td><b>${esc(i.comanda)}</b></td><td>${itensTxt(i)}</td>
    <td><span class="tag ${i.status}">${NOMES[i.status] || i.status}</span>${i.tentativas ? ` <small>tentativa ${i.tentativas}</small>` : ""}${i.erro || i.ultimoErro ? `<br><small class="${i.erro ? "" : "aviso"}">${i.erro ? "" : "Último erro: "}${esc(i.erro || i.ultimoErro)}</small>` : ""}</td>
    <td>${i.status === "aguardando" && s.robo.modo === "pdv" ? `<button class="b" data-a="agora" data-id="${i.id}">Lançar agora</button> ` : ""}${i.status === "aguardando" ? `<button class="b per" data-a="descartar" data-id="${i.id}">Descartar</button> ` : ""}${["erro", "duvida"].includes(i.status) ? `<button class="b" data-a="repetir" data-id="${i.id}">Lançar de novo</button> <button class="b" data-a="confirmar" data-id="${i.id}">Já está no PDV+</button> <button class="b per" data-a="descartar" data-id="${i.id}">Descartar</button>` : ""}</td></tr>`).join("")}</table>` : `<div class="vazio">Fila vazia.</div>`;

  $("#historico").innerHTML = s.historico.length ? `<table><tr><th>Quando</th><th>Comanda</th><th>Itens</th><th>Situação</th></tr>${s.historico.map((i) => `
    <tr><td>${hora(i.atualizadoEm)}</td><td>${esc(i.comanda ?? "-")}</td><td>${itensTxt(i)}</td><td><span class="tag ${i.status}">${NOMES[i.status]}</span>${i.conferidoPor ? " <small>(atendente)</small>" : ""}</td></tr>`).join("")}</table>` : `<div class="vazio">Nada ainda.</div>`;
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-a]");
  if (!b) return;
  const id = b.dataset.id;
  const a = b.dataset.a;
  if (a === "retomar") agir(() => A.retomarRobo());
  if (a === "relatorio") gerarRelatorio();
  if (a === "agora" && confirm("Lançar este pedido agora? O robô vai usar o PDV+ mesmo com alguém no quiosque: peça para ninguém bipar por alguns segundos.")) agir(() => A.lancarAgora(id));
  if (a === "resolver") agir(() => A.resolver(id, document.querySelector(`[data-cmd="${id}"]`).value));
  if (a === "repetir" && confirm("Confira no PDV+ se os itens NÃO estão na comanda. Lançar de novo?")) agir(() => A.repetir(id));
  if (a === "confirmar") agir(() => A.confirmar(id));
  if (a === "descartar" && confirm("Descartar este pedido? Ele não será lançado.")) agir(() => A.descartar(id, "descartado pelo atendente"));
  if (a === "descartar-pendentes" && confirm(`Descartar TODAS as ${b.dataset.n} pendências (pesagens sem comanda)?\n\nEles não serão lançados no PDV+ (ficam no histórico como descartados).`)) agir(() => A.descartarTodos("pendentes"));
  if (a === "descartar-problemas" && confirm(`Descartar TODOS os ${b.dataset.n} pedidos com erro / para conferir?\n\nEles não serão lançados. Os que estão em "Conferir" podem ter entrado em parte no PDV+: confira as comandas.`)) agir(() => A.descartarTodos("problemas"));
  if (a === "sair-tecnico") agir(() => A.modoTecnico());
});

// o robô não usa a tela enquanto alguém mexe no painel (o teclado iria para o PDV+ no meio do lançamento)
let ultimaAtividade = 0;
const avisarAtividade = () => { const t = Date.now(); if (t - ultimaAtividade > 2000) { ultimaAtividade = t; try { A.atividade(); } catch {} } };
for (const ev of ["keydown", "mousedown", "mousemove", "wheel"]) document.addEventListener(ev, avisarAtividade, { passive: true });

async function atualizar() { try { const s = await A.painel(); desenhar(s); desenharTeste(s.testeComandas); } catch (e) { console.error(e); } }
setInterval(atualizar, 1500);
atualizar();
A.info().then((i) => { $("#versao").textContent = "Versão " + i.versao; });

/* ---------- teste ---------- */
const saida = (t) => { const p = $("#t-saida"); p.classList.remove("oculto"); p.textContent = t; };
$("#t-bipar").addEventListener("click", () => agir(async () => { await A.testeCodigo($("#t-codigo").value); $("#t-codigo").value = ""; }));
$("#t-pesar").addEventListener("click", () => agir(() => A.testePeso(parseFloat($("#t-peso").value.replace(",", ".")))));
$("#t-tirar").addEventListener("click", () => agir(() => A.testePeso(0)));
$("#t-liberar").addEventListener("click", () => agir(() => A.liberarBalanca()));
$("#t-diag").addEventListener("click", async () => { const d = await A.diagnosticoBalanca(); saida(JSON.stringify(d, null, 2)); });

async function gerarRelatorio() {
  const m = $("#t-rel-msg");
  m.textContent = "Gerando…";
  try { const arq = await A.gerarRelatorio(); m.textContent = "Salvo na Área de Trabalho: " + arq.split(/[\\/]/).pop(); alert("Relatório salvo na Área de Trabalho:\n" + arq + "\n\nMande esse arquivo para o suporte."); }
  catch (e) { m.textContent = e.message; alert(e.message); }
}
$("#t-relatorio").addEventListener("click", gerarRelatorio);

$("#t-robo").addEventListener("click", async () => {
  const box = $("#t-robo-res");
  box.classList.remove("oculto");
  box.innerHTML = "Olhando o PDV+… (o painel some por alguns segundos)";
  try {
    const r = await A.diagnosticarRobo();
    if (!r.ok) { box.innerHTML = `<div class="faixa erro">${esc(r.erro)}</div>`; return; }
    const NOMES_TELA = { lista: "Comandas (pronto para lançar)", comanda: "dentro de uma comanda", inicio: "tela inicial", quantidade: "teclado de quantidade", aviso: "aviso na tela", descartar: "pergunta de descartar", desconhecida: "tela que o robô não reconhece" };
    const ok = r.tela.tela === "lista" || r.tela.tela === "inicio";
    box.innerHTML = `<div class="faixa ${ok ? "" : "erro"}" style="background:${ok ? "#e3f6ee" : ""}">O robô vê: <b>${esc(NOMES_TELA[r.tela.tela] || r.tela.tela)}${r.tela.numero ? " " + r.tela.numero : ""}</b>. PDV+ na frente: ${r.naFrente ? "sim" : "<b>não</b>"}. Janela ${r.janela.w}×${r.janela.h}, escala ${r.janela.escala}.</div>
      ${r.fotoDados ? `<img src="${r.fotoDados}" style="max-width:100%;border:1px solid var(--linha);border-radius:10px">` : ""}
      <pre>${esc(r.textos.join("\n"))}</pre>`;
  } catch (e) { box.innerHTML = `<div class="faixa erro">${esc(e.message)}</div>`; }
});

/* ---------- teste das comandas (0.3.4) ---------- */
const seg = (ms) => (ms == null ? "" : (ms / 1000).toFixed(1).replace(".", ",") + " s");
function desenharTeste(t) {
  const box = $("#t-comandas-res");
  $("#t-comandas").classList.toggle("oculto", !!t?.rodando);
  $("#t-comandas-parar").classList.toggle("oculto", !t?.rodando);
  if (!t) return;
  box.classList.remove("oculto");
  const res = t.resultados || [];
  const mud = t.mudancas || [];
  let topo;
  if (t.rodando) {
    topo = `<div class="faixa" style="background:#e8f0fe">Testando a comanda <b>${esc(t.atual ?? "")}</b> — ${t.feitos} de ${t.total} feitas. Não mexa no PDV+ até o fim.</div>`;
  } else {
    const tudoOk = t.motivoFim === "concluído" && t.falhas === 0 && t.feitos === t.total && !mud.length;
    topo = `<div class="faixa ${tudoOk ? "" : "erro"}" style="background:${tudoOk ? "#e3f6ee" : ""}">${tudoOk ? "✓ " : ""}Teste das comandas (${esc(hora(t.fim))}): <b>${t.ok} de ${t.total}</b> abriram certo${t.falhas ? `, <b>${t.falhas} ${t.falhas === 1 ? "falhou" : "falharam"}</b>` : ""}${t.feitos < t.total ? ` — ${esc(t.motivoFim)} (testou ${t.feitos})` : ""}.</div>`;
  }
  const falhas = res.filter((r) => !r.ok);
  const lentos = res.filter((r) => r.ok && r.ms > 15000);
  const tempos = res.filter((r) => r.ok && r.ms != null).map((r) => r.ms);
  const media = tempos.length ? tempos.reduce((a, b) => a + b, 0) / tempos.length : null;
  box.innerHTML = topo
    + (mud.length ? `<div class="faixa erro">Atenção: estas comandas MUDARAM no PDV+ durante o teste (confira no PDV+): ${mud.map((m) => `<b>${m.numero}</b> (${m.antes.aberta ? "aberta" : "fechada"} → ${m.depois.aberta ? "aberta" : "fechada"}${m.antes.itens !== m.depois.itens ? ", itens mudaram" : ""})`).join(", ")}</div>` : "")
    + (!t.rodando && !mud.length && !t.erroBanco && res.length ? `<p>Banco do PDV+ conferido: nenhuma comanda testada mudou (o teste não salvou nada).</p>` : "")
    + (t.erroBanco ? `<p class="erro">Não consegui conferir o banco do PDV+: ${esc(t.erroBanco)}</p>` : "")
    + (falhas.length ? `<p><b>Falharam:</b></p><ul>${falhas.map((r) => `<li>Comanda <b>${r.numero}</b>: ${esc(r.erro)}</li>`).join("")}</ul>` : "")
    + (res.length ? `<p style="color:var(--mut)">Tempo médio para abrir e sair: ${seg(media)}. Conferidas pelo título (número do campo ilegível): ${t.peloTitulo}. ${lentos.length ? `Lentas (mais de 15 s): ${lentos.map((r) => r.numero).join(", ")}.` : ""}</p>` : "")
    + `<div style="display:flex;flex-wrap:wrap;gap:6px">${res.map((r) => `<span class="tag" title="${esc(r.ok ? `${seg(r.ms)}${r.campo === "título" ? " · pelo título" : ""}${r.repeticoes ? ` · ${r.repeticoes} repetição(ões)` : ""}` : r.erro)}" style="background:${r.ok ? (r.campo === "título" ? "#fff4d6" : "#e3f6ee") : "#fde2e1"}">${r.numero} ${r.ok ? "✓" : "✗"}</span>`).join("")}</div>`;
}
$("#t-comandas").addEventListener("click", async () => {
  if (!confirm("O teste abre cada comanda do PDV+ e sai SEM salvar (não lança nada).\n\nLeva uns 6 a 8 minutos. Durante o teste não mexa no PDV+ nem no quiosque; os pedidos do quiosque esperam.\n\nComeçar?")) return;
  try {
    let r = await A.testarComandas(false);
    if (r.confirmar) {
      if (!confirm(`Há ${r.abertas.length} comanda(s) ABERTA(S) no PDV+ agora: ${r.abertas.join(", ")}.\n\nO teste também abre essas e sai sem salvar (não mexe nos itens). O ideal é fazer com o restaurante fechado.\n\nContinuar mesmo assim?`)) return;
      r = await A.testarComandas(true);
    }
  } catch (e) { alert(e.message); }
  atualizar();
});
$("#t-comandas-parar").addEventListener("click", () => agir(() => A.pararTesteComandas()));

/* ---------- técnico ---------- */
const CAMPOS = [
  ["c-pastaPdv", "pastaPdv"], ["c-produtoKg", "produtoKg"], ["c-mostrarValor", "mostrarValor", "bool"], ["c-robo", "robo.modo"], ["c-r-durante", "robo.quiosqueDurante"], ["c-r-atendente", "robo.atendente"],
  ["c-b-origem", "balanca.origem"], ["c-b-porta", "balanca.porta"], ["c-b-baud", "balanca.baud", "num"],
  ["c-p-minimoGramas", "prato.minimoGramas", "num"], ["c-p-taraGramas", "prato.taraGramas", "num"],
  ["c-p-estabilidadeMs", "prato.estabilidadeMs", "num"], ["c-p-toleranciaGramas", "prato.toleranciaGramas", "num"],
  ["c-f-inatividadeS", "fluxo.inatividadeS", "num"], ["c-f-modo", "fluxo.modo"], ["c-f-comandaMaxDigitos", "fluxo.comandaMaxDigitos", "num"], ["c-f-comandaPrefixo", "fluxo.comandaPrefixo"], ["c-f-ean8", "fluxo.aceitarEan8", "bool"],
  ["c-l-modo", "leitor.modo"], ["c-l-porta", "leitor.porta"], ["c-l-segurar", "leitor.segurarBipadas", "bool"],
  ["c-v-ligada", "voz.ligada", "bool"], ["c-v-volume", "voz.volume", "num"], ["c-v-velocidade", "voz.velocidade", "num"], ["c-v-sinal", "voz.sinal", "bool"],
  ["c-m-logo", "marca.logo"], ["c-m-cor", "marca.cor"], ["c-m-placa", "marca.placa"], ["c-m-cores", "marca.cores"], ["c-m-boasvindas", "marca.boasvindas"],
];

/* ---------- modo do quiosque (0.3.8): restaurante (prato) ou padaria (pão) ---------- */
let termosModo = null;                      // frases do modo escolhido (prévia da aparência e "Testar voz")
async function mudouModo() {
  termosModo = await A.termosModo($("#c-f-modo").value).catch(() => null);
  if (!termosModo) return;
  $("#pv-frase").textContent = termosModo.inicio; $("#pv-det").textContent = termosModo.inicioDetalhe;
}
$("#c-f-modo").addEventListener("change", mudouModo);

/* ---------- aparência do quiosque (0.3.8): logo do restaurante e cor da tela ---------- */
let dadosLogo = null;                       // a logo (imagem) para a prévia
let placaDetectada = "";                    // cor do cartão que a logo pede (fundo dela, ou branco)
async function desenharMarca() {
  const cor = $("#c-m-cor").value.trim(), placa = $("#c-m-placa").value.trim();
  const pv = $("#m-previa");
  const tema = cor ? await A.temaMarca(cor).catch(() => null) : null;
  pv.removeAttribute("style");
  if (tema) for (const [k, v] of Object.entries(tema)) pv.style.setProperty(k, v);
  pv.style.setProperty("--placa", placa || "transparent");
  const img = $("#pv-logo");
  if (dadosLogo) { img.src = dadosLogo; img.classList.remove("oculto"); img.classList.toggle("placa", !!placa); $("#pv-semlogo").classList.add("oculto"); }
  else { img.removeAttribute("src"); img.classList.add("oculto"); $("#pv-semlogo").classList.remove("oculto"); }
  $("#m-placa-on").checked = !!placa; $("#m-placa-on").disabled = !dadosLogo;
  $("#pv-bv").textContent = $("#c-m-boasvindas").value.trim();
  if (/^#[0-9a-f]{6}$/i.test(cor)) $("#m-cor-pick").value = cor;
  const cores = $("#c-m-cores").value.split(",").filter((h) => /^#[0-9a-f]{6}$/i.test(h));
  $("#m-cores").innerHTML = cores.map((h) => `<button type="button" data-cor="${esc(h)}" title="Usar esta cor da logo" style="background:${esc(h)}" class="${h.toLowerCase() === cor.toLowerCase() ? "on" : ""}"></button>`).join("");
  $("#m-cor-txt").textContent = cor ? (cores.some((h) => h.toLowerCase() === cor.toLowerCase()) ? "cor da logo" : "cor escolhida") : "cores da Aliber";
}
$("#m-escolher").addEventListener("click", async () => {
  const msg = $("#m-msg");
  try {
    msg.textContent = "Abrindo…";
    const r = await A.escolherLogo(chave);
    if (!r) { msg.textContent = 'A logo e a cor só vão para o quiosque depois de "Salvar configurações".'; return; }
    dadosLogo = r.dados; placaDetectada = r.placa || "";
    $("#c-m-logo").value = r.arquivo; $("#c-m-placa").value = r.placa || ""; $("#c-m-cores").value = (r.cores || []).join(",");
    if (r.cor) $("#c-m-cor").value = r.cor;
    msg.textContent = `Logo lida${r.cores?.length ? ` (${r.cores.length} cor${r.cores.length > 1 ? "es" : ""})` : ""}. Confira a prévia, troque a cor se quiser e clique em "Salvar configurações".`;
    await desenharMarca();
  } catch (e) { msg.textContent = e.message; }
});
$("#m-remover").addEventListener("click", () => { dadosLogo = null; $("#c-m-logo").value = ""; $("#c-m-placa").value = ""; $("#c-m-cores").value = ""; $("#m-msg").textContent = 'Sem logo. Clique em "Salvar configurações" para valer no quiosque.'; desenharMarca(); });
$("#m-placa-on").addEventListener("change", () => { $("#c-m-placa").value = $("#m-placa-on").checked ? (placaDetectada || "#ffffff") : ""; desenharMarca(); });
$("#m-padrao").addEventListener("click", () => { $("#c-m-cor").value = ""; desenharMarca(); });
$("#m-cor-pick").addEventListener("input", () => { $("#c-m-cor").value = $("#m-cor-pick").value; desenharMarca(); });
$("#m-cores").addEventListener("click", (e) => { const b = e.target.closest("[data-cor]"); if (b) { $("#c-m-cor").value = b.dataset.cor; desenharMarca(); } });
$("#c-m-boasvindas").addEventListener("input", () => { $("#pv-bv").textContent = $("#c-m-boasvindas").value.trim(); });

// "Ouvir o sinal": o mesmo "plim" que o quiosque toca quando o peso registra
$("#c-v-sinal-ouvir").addEventListener("click", () => {
  try {
    const ctx = new AudioContext(), vol = Math.max(0, Math.min(1, Number($("#c-v-volume").value || 100) / 100)) * 0.32;
    for (const [freq, ini, dur] of [[880, 0, 0.14], [1318.5, 0.12, 0.3]]) {
      const o = ctx.createOscillator(), g = ctx.createGain(), t0 = ctx.currentTime + ini;
      o.type = "sine"; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g).connect(ctx.destination); o.start(t0); o.stop(t0 + dur + 0.03);
    }
    setTimeout(() => ctx.close().catch(() => {}), 1200);
  } catch (e) { alert(e.message); }
});

// Testar voz: fala aqui no painel com a mesma voz que o quiosque usa (voz do Windows em português)
function vozPt() {
  const vs = (window.speechSynthesis && speechSynthesis.getVoices()) || [];
  const pt = (v) => /^pt[-_]?BR/i.test(v.lang || "") || /portugu.s.*brasil|brazil/i.test(v.name || "");
  return { vs, v: vs.find((v) => pt(v) && /maria/i.test(v.name)) || vs.find((v) => pt(v) && v.localService) || vs.find(pt) || vs.find((v) => /^pt/i.test(v.lang || "")) || null };
}
document.addEventListener("click", (ev) => {
  if (ev.target?.id !== "c-v-testar") return;
  const msg = document.getElementById("c-v-msg");
  if (!window.speechSynthesis) { msg.textContent = "Este computador não tem leitor de voz."; return; }
  const falarAgora = () => {
    const { vs, v } = vozPt();
    if (!v) { msg.textContent = `Nenhuma voz em português instalada (${vs.length} voz(es) no Windows). Instale em Configurações > Hora e idioma > Fala > Adicionar vozes > Português (Brasil).`; return; }
    const u = new SpeechSynthesisUtterance(termosModo?.pesoRegistradoFala || "Peso registrado. Retire o prato e bipe sua comanda.");
    u.voice = v; u.lang = v.lang || "pt-BR";
    u.volume = Math.max(0, Math.min(1, Number(document.getElementById("c-v-volume").value || 100) / 100));
    u.rate = Number(document.getElementById("c-v-velocidade").value || 1);
    speechSynthesis.cancel(); speechSynthesis.speak(u);
    msg.textContent = `Falando com: ${v.name} (${v.lang}).`;
  };
  if (!speechSynthesis.getVoices().length) { speechSynthesis.onvoiceschanged = falarAgora; setTimeout(falarAgora, 800); } else falarAgora();
});
const pegar = (o, k) => k.split(".").reduce((x, p) => x?.[p], o);
function colocar(o, k, v) { const ps = k.split("."); let x = o; while (ps.length > 1) { const p = ps.shift(); x = x[p] = x[p] || {}; } x[ps[0]] = v; }

async function portas(atual) {
  const l = await A.portas(chave).catch(() => []);
  const opts = l.map((p) => `<option value="${esc(p.porta)}">${esc(p.nome)}</option>`);
  if (atual && !l.some((p) => p.porta === atual)) opts.unshift(`<option value="${esc(atual)}">${esc(atual)}</option>`);
  $("#c-b-porta").innerHTML = opts.join("") || `<option value="COM1">COM1</option>`;
  $("#c-b-porta").value = atual || "COM1";
}

async function carregarConfig() {
  const c = await A.config(chave);
  for (const [id, k, t] of CAMPOS) { const el = $("#" + id); if (t === "bool") el.checked = !!pegar(c, k); else if (id !== "c-b-porta") el.value = pegar(c, k) ?? ""; }
  await portas(c.balanca.porta);
  mudouModo();
  dadosLogo = await A.logoAtual(chave).catch(() => null);
  placaDetectada = c.marca?.placa || "";
  desenharMarca().catch(() => {});
  carregarVersoes();
}

$("#tec-entrar").addEventListener("click", async () => {
  try { chave = await A.entrarTecnico($("#tec-senha").value); $("#tec-login").classList.add("oculto"); $("#tec-area").classList.remove("oculto"); await carregarConfig(); }
  catch (e) { alert(e.message); }
});
$("#tec-senha").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#tec-entrar").click(); });
$("#c-b-portas").addEventListener("click", () => portas($("#c-b-porta").value));
$("#c-b-detectar").addEventListener("click", async () => {
  $("#c-msg").textContent = "Procurando a balança… Enquanto testa (até 20 s), coloque e tire um peso da balança algumas vezes.";
  try { const r = await A.detectarBalanca(chave, $("#c-b-porta").value); $("#c-msg").textContent = r.ok ? (r.jaLendo ? `A balança já está funcionando nesta porta em ${r.baud} (o programa está recebendo as leituras). Não precisa mudar nada.` : `Balança respondeu em ${r.baud}.`) : r.motivo; if (r.ok) $("#c-b-baud").value = String(r.baud); }
  catch (e) { $("#c-msg").textContent = e.message; }
});
$("#c-procurar").addEventListener("click", async () => {
  try { const l = await A.procurarPdv(chave); if (l.length) $("#c-pastaPdv").value = l[0]; alert(l.length ? "Encontrado: " + l.join(", ") : "Não encontrei o banco do PDV+ neste computador."); }
  catch (e) { alert(e.message); }
});
$("#c-escolher").addEventListener("click", async () => { const p = await A.escolherPasta(chave, $("#c-pastaPdv").value).catch(() => null); if (p) $("#c-pastaPdv").value = p; });
$("#c-salvar").addEventListener("click", async () => {
  const c = {};
  for (const [id, k, t] of CAMPOS) { const el = $("#" + id); colocar(c, k, t === "bool" ? el.checked : t === "num" ? Number(String(el.value).replace(",", ".")) || 0 : el.value.trim()); }
  try { await A.salvarConfig(chave, c); $("#c-msg").textContent = "Salvo."; await A.atualizarCatalogo(); atualizar(); }
  catch (e) { $("#c-msg").textContent = e.message; }
});

async function carregarVersoes() {
  const el = $("#versoes");
  el.innerHTML = "Buscando versões…";
  try {
    const { atual, versoes } = await A.versoes(chave);
    el.innerHTML = `<p>Instalada: <b>${esc(atual)}</b></p>` + (versoes.length ? `<table><tr><th>Versão</th><th>Data</th><th>Notas</th><th></th></tr>${versoes.map((v) => `
      <tr><td><b>${esc(v.versao)}</b>${v.instalada ? " <small>(instalada)</small>" : ""}</td><td>${hora(v.data)}</td><td><small>${esc(v.notas).slice(0, 300)}</small></td>
      <td>${v.instalada ? "" : `<button class="b" data-v="${esc(v.versao)}">${v.maisAntiga ? "Voltar para esta" : "Instalar"}</button>`}</td></tr>`).join("")}</table>` : "<p>Nenhuma versão publicada ainda.</p>");
  } catch (e) { el.innerHTML = `<p class="erro">${esc(e.message)}</p>`; }
}
$("#versoes").addEventListener("click", async (e) => {
  const v = e.target.closest("[data-v]")?.dataset.v;
  if (!v || !confirm(`Instalar a versão ${v}? O programa fecha e abre de novo.`)) return;
  try { await A.instalarVersao(chave, v); } catch (er) { alert(er.message); }
});
A.aoMudarAtualizacao((s) => {
  $("#c-msg").textContent = s.estado === "baixando" ? `Baixando a versão ${s.versao}: ${s.pct}%…`
    : s.estado === "instalando" ? "Instalando… o programa vai fechar e abrir de novo sozinho."
    : s.estado === "erro" ? "Não foi possível trocar a versão: " + s.erro : "";
});
