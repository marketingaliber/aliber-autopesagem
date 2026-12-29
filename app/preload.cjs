// Ponte segura entre as telas e o processo principal.
const { contextBridge, ipcRenderer } = require("electron");
const chamar = async (canal, ...args) => {
  const r = await ipcRenderer.invoke(canal, ...args);
  if (!r.ok) throw new Error(r.erro);
  return r.valor;
};
contextBridge.exposeInMainWorld("aliber", {
  info: () => chamar("app:info"),
  // quiosque
  estadoQuiosque: () => chamar("quiosque:estado"),
  aoMudar: (fn) => ipcRenderer.on("estado", (_e, estado) => fn(estado)),
  codigo: (c) => chamar("quiosque:codigo", c),
  aoVidro: (fn) => ipcRenderer.on("vidro", (_e, ligado) => fn(ligado)),
  vozInfo: (info) => chamar("voz:info", info),
  abrirPainel: () => chamar("quiosque:abrirPainel"),
  minimizar: () => chamar("quiosque:minimizar"),
  // painel do atendente
  painel: () => chamar("painel:estado"),
  abrirQuiosque: () => chamar("painel:abrirQuiosque"),
  resolver: (id, comanda) => chamar("fila:resolver", id, comanda),
  repetir: (id) => chamar("fila:repetir", id),
  confirmar: (id) => chamar("fila:confirmar", id),
  descartar: (id, motivo) => chamar("fila:descartar", id, motivo),
  descartarTodos: (tipo) => chamar("fila:descartarTodos", tipo),
  modoTecnico: () => chamar("quiosque:modoTecnico"),
  atividade: () => ipcRenderer.send("painel:atividade"),
  pausarRobo: () => chamar("robo:pausar"),
  retomarRobo: () => chamar("robo:retomar"),
  lancarAgora: (id) => chamar("robo:lancarAgora", id),
  liberarBalanca: () => chamar("balanca:liberar"),
  diagnosticarRobo: () => chamar("robo:diagnosticar"),
  testarComandas: (confirmar) => chamar("teste:comandas", confirmar),
  pararTesteComandas: () => chamar("teste:comandasParar"),
  gerarRelatorio: () => chamar("relatorio:gerar"),
  testeCodigo: (c) => chamar("teste:codigo", c),
  testePeso: (kg) => chamar("teste:peso", kg),
  atualizarCatalogo: () => chamar("catalogo:atualizar"),
  diagnosticoBalanca: () => chamar("balanca:diagnostico"),
  abrirPastaDados: () => chamar("pasta:abrirDados"),
  // técnico
  entrarTecnico: (senha) => chamar("tecnico:entrar", senha),
  config: (chave) => chamar("config:ler", chave),
  salvarConfig: (chave, c) => chamar("config:salvar", chave, c),
  portas: (chave) => chamar("balanca:portas", chave),
  detectarBalanca: (chave, porta) => chamar("balanca:detectar", chave, porta),
  procurarPdv: (chave) => chamar("pdv:procurar", chave),
  escolherPasta: (chave, atual) => chamar("pasta:escolher", chave, atual),
  escolherLogo: (chave) => chamar("marca:escolherLogo", chave),
  logoAtual: (chave) => chamar("marca:logoAtual", chave),
  temaMarca: (cor) => chamar("marca:tema", cor),
  termosModo: (modo) => chamar("modo:termos", modo),
  versoes: (chave) => chamar("versoes:listar", chave),
  instalarVersao: (chave, versao) => chamar("versoes:instalar", chave, versao),
  estadoAtualizacao: () => chamar("versoes:estado"),
  aoMudarAtualizacao: (fn) => ipcRenderer.on("atualizacao", (_e, estado) => fn(estado)),
});
