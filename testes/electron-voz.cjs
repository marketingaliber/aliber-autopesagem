// Voz do quiosque: troca o leitor de voz do Chromium por um gravador e mostra o que o quiosque "falou" (+ painel).
//   S=/pasta/fotos DADOS=/pasta/dados NODE_PATH=/opt/npm-tools/node_modules xvfb-run -a node testes/electron-voz.cjs
const { _electron: electron } = require("playwright");
const path = require("path");
(async () => {
  const S = process.env.S;
  const app = await electron.launch({ executablePath: require("electron"), args: [path.join(__dirname, ".."), "--no-sandbox"], env: { ...process.env, ALIBER_DADOS: process.env.DADOS, ALIBER_DEV: "1" } });
  const w = await app.firstWindow();
  w.on("pageerror", (e) => console.log("erro:", e.message));
  w.on("console", (m) => console.log("console:", m.text()));
  await w.setViewportSize({ width: 1366, height: 768 });
  await w.waitForTimeout(1500);
  console.log("vozes reais no Linux:", await w.evaluate(() => speechSynthesis.getVoices().length));
  await w.evaluate(() => {
    window.__falas = [];
    window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
    const maria = { name: "Microsoft Maria - Portuguese (Brazil)", lang: "pt-BR", localService: true };
    speechSynthesis.getVoices = () => [{ name: "Microsoft David", lang: "en-US", localService: true }, maria];
    speechSynthesis.speak = (u) => window.__falas.push([u.text, u.voice && u.voice.name, u.volume, u.rate]);
    speechSynthesis.cancel = () => {};
    speechSynthesis.onvoiceschanged && speechSynthesis.onvoiceschanged();
  });
  const falas = () => w.evaluate(() => window.__falas.map((f) => f[0]));
  await w.evaluate(() => window.aliber.testePeso(0.452));
  await w.waitForTimeout(1200);
  console.log("pesando:", JSON.stringify(await falas()));
  await w.waitForTimeout(4000);
  console.log("registrado:", JSON.stringify(await falas()));
  await w.evaluate(() => window.aliber.testePeso(0));
  await w.waitForTimeout(1500);
  await w.keyboard.type("7896569405737"); await w.keyboard.press("Enter");
  await w.waitForTimeout(700);
  await w.keyboard.type("1234567890123"); await w.keyboard.press("Enter");
  await w.waitForTimeout(700);
  await w.keyboard.type("12"); await w.keyboard.press("Enter");
  await w.waitForTimeout(1500);
  await w.screenshot({ path: `${S}/concluido.png` });
  const tudo = await w.evaluate(() => window.__falas);
  console.log("todas:"); for (const f of tudo) console.log("  ", JSON.stringify(f));
  // painel: aba técnico tem a seção de voz
  const [painel] = await Promise.all([app.waitForEvent("window", { timeout: 15000 }), w.keyboard.press("Control+Shift+P")]);
  painel.on("pageerror", (e) => console.log("erro painel:", e.message));
  await painel.setViewportSize({ width: 1280, height: 900 });
  await painel.waitForTimeout(1500);
  console.log("painel tem voz:", await painel.evaluate(() => [!!document.getElementById("c-v-ligada"), document.getElementById("c-v-volume")?.value, document.getElementById("c-v-velocidade")?.value, document.getElementById("c-v-ligada")?.checked]));
  await painel.evaluate(() => document.getElementById("c-v-testar").click());
  await painel.waitForTimeout(1200);
  console.log("testar voz (Linux, sem voz pt):", await painel.evaluate(() => document.getElementById("c-v-msg").textContent));
  await painel.evaluate(() => { const s = document.getElementById("c-v-msg"); s.closest(".form").scrollIntoView(); });
  await painel.screenshot({ path: `${S}/painel-voz.png` });
  await app.close();
})().catch((e) => { console.error(e); process.exit(1); });
