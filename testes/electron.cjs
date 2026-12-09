// Abre o app de verdade (Electron) com balança simulada e tira fotos das telas:
//   S=/pasta/fotos DADOS=/pasta/dados xvfb-run node testes/electron.cjs
const { _electron: electron } = require("playwright");
const path = require("path");
(async () => {
  const S = process.env.S;
  const app = await electron.launch({ executablePath: require("electron"), args: [path.join(__dirname, ".."), "--no-sandbox"], env: { ...process.env, ALIBER_DADOS: process.env.DADOS, ALIBER_DEV: "1" } });
  const w = await app.firstWindow();
  w.on("console", (m) => console.log("console:", m.text()));
  w.on("pageerror", (e) => console.log("erro:", e.message));
  await w.setViewportSize({ width: 1366, height: 768 });
  const foto = async (n) => { await w.waitForTimeout(450); await w.screenshot({ path: `${S}/${n}.png` }); console.log(n, "|", (await w.textContent("#frase")).trim(), "|", (await w.textContent("#detalhe")).trim()); };
  await w.waitForTimeout(2500);
  await foto("1-inicio");
  await w.evaluate(() => window.aliber.testePeso(0.452));
  await w.waitForTimeout(1200); await foto("2-pesando");
  await w.waitForTimeout(4000); await foto("3-retire");
  await w.evaluate(() => window.aliber.testePeso(0));
  await w.waitForTimeout(1500); await foto("4-comanda");
  await w.keyboard.type("7894900011517"); await w.keyboard.press("Enter");   // leitor no modo teclado
  await foto("5-bebida");
  await w.keyboard.type("12"); await w.keyboard.press("Enter");
  await foto("6-registrado");
  await w.waitForTimeout(3000);
  const p = await w.evaluate(() => window.aliber.painel());
  console.log("fila:", JSON.stringify(p.fila.map((i) => [i.comanda, i.status, i.prato && i.prato.liquidoKg, i.bebidas.map((b) => b.nome)])), "hist:", p.historico.length);
  // painel
  const [painel] = await Promise.all([app.waitForEvent("window", { timeout: 15000 }), w.keyboard.press("Control+Shift+P")]);
  painel.on("pageerror", (e) => console.log("erro painel:", e.message));
  await painel.setViewportSize({ width: 1280, height: 800 });
  await painel.waitForTimeout(2500);
  await painel.screenshot({ path: `${S}/7-painel.png` });
  // pendente: pesa e deixa sem comanda até a inatividade
  await w.evaluate(() => window.aliber.testePeso(0.61));
  await w.waitForTimeout(5000);
  await w.evaluate(() => window.aliber.testePeso(0));
  await w.waitForTimeout(22000);
  await painel.waitForTimeout(2000);
  await painel.screenshot({ path: `${S}/8-pendente.png` });
  await painel.click("nav [data-aba=teste]"); await painel.waitForTimeout(500);
  await painel.screenshot({ path: `${S}/10-teste.png` });
  await painel.click("nav [data-aba=historico]"); await painel.waitForTimeout(500);
  await painel.screenshot({ path: `${S}/9-historico.png` });
  await app.close();
})().catch((e) => { console.error(e); process.exit(1); });
