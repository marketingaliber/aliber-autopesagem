// Foto do produto no quiosque: abre o app de verdade (Electron) com um banco do PDV+ que tem fotos e bipa bebidas.
//   S=/pasta/fotos DADOS=/pasta/dados BANCO_PDV=/caminho/navi_db.db CODIGOS=7894900010015,7896569405737 \
//   NODE_PATH=/opt/npm-tools/node_modules xvfb-run -a node testes/electron-fotos.cjs
// Cria DADOS/config.json com a balança "simulador" (sem balança o quiosque fica em "Chame um atendente" e a
// foto grande não aparece, de propósito). CODIGOS = códigos de barras de bebidas que existem nesse banco.
const { _electron: electron } = require("playwright");
const fs = require("fs");
const path = require("path");
(async () => {
  const S = process.env.S, DADOS = process.env.DADOS, BANCO = process.env.BANCO_PDV;
  if (!S || !DADOS || !BANCO) throw new Error("Use S=, DADOS= e BANCO_PDV=");
  const [cod1, cod2] = (process.env.CODIGOS || "7894900010015,7896569405737").split(",");
  fs.mkdirSync(S, { recursive: true }); fs.mkdirSync(DADOS, { recursive: true });
  fs.writeFileSync(path.join(DADOS, "config.json"), JSON.stringify({ pastaPdv: BANCO, produtoKg: process.env.PRODUTO_KG || "2000000000017",
    mostrarValor: true, robo: { modo: "simulacao" }, balanca: { ativa: true, origem: "simulador" } }));
  const app = await electron.launch({ executablePath: require("electron"), args: [path.join(__dirname, ".."), "--no-sandbox"], env: { ...process.env, ALIBER_DADOS: DADOS, ALIBER_DEV: "1" } });
  const w = await app.firstWindow();
  w.on("console", (m) => { if (m.type() !== "log") console.log("console:", m.type(), m.text()); });
  w.on("pageerror", (e) => console.log("ERRO quiosque:", e.message));
  await w.setViewportSize({ width: 1600, height: 900 });
  await w.waitForTimeout(3500);
  const foto = async (n) => {
    await w.screenshot({ path: `${S}/${n}.png` });
    const i = await w.evaluate(() => ({ frase: document.querySelector("#frase").textContent, fotoGrande: document.querySelector("#centro").classList.contains("com-adic"),
      nome: document.querySelector("#adic-nome").textContent, fotosNaLista: [...document.querySelectorAll("#linhas img")].map((x) => x.naturalWidth > 0) }));
    console.log(n, JSON.stringify(i));
  };
  const bipar = async (c) => { await w.keyboard.type(c); await w.keyboard.press("Enter"); await w.waitForTimeout(500); };
  await foto("1-inicio");
  await bipar(cod1); await foto("2-adicionado");
  await w.waitForTimeout(3600); await foto("3-lista-depois-de-3s");
  await bipar(cod2); await foto("4-adicionado-outra");
  await bipar(cod1); await foto("5-mesma-de-novo-2x");
  await w.waitForTimeout(3600);
  await w.evaluate(() => window.aliber.testePeso(0.458));
  await w.waitForTimeout(4500); await foto("6-prato-retire");
  await w.evaluate(() => window.aliber.testePeso(0));
  await w.waitForTimeout(1500);
  const fotos = path.join(DADOS, "fotos");
  console.log("fotos guardadas:", fs.existsSync(fotos) ? fs.readdirSync(fotos).length : 0);
  await app.close();
})().catch((e) => { console.error(e); process.exit(1); });
