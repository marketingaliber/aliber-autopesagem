// 0.3.8: faixa da balança sempre na tela + logo/cores do restaurante. Abre o app de verdade (balança simulada),
// tira fotos do quiosque e do Técnico > Aparência do quiosque.
//   S=/pasta/fotos DADOS=/pasta/dados APP=/copia/do/app SENHA=senha-da-copia LOGO=/caminho/logo.png \
//   NODE_PATH=/opt/npm-tools/node_modules xvfb-run -a node testes/electron-marca.cjs
// APP = cópia do programa com outra senha de técnico em core/marca.json (a senha de verdade não entra em teste).
const { _electron: electron } = require("playwright");
const path = require("path");
(async () => {
  const S = process.env.S, APP = process.env.APP || path.join(__dirname, "..");
  const tam = (process.env.TAM || "1366x768").split("x").map(Number);
  const app = await electron.launch({ executablePath: require("electron"), args: [APP, "--no-sandbox"], env: { ...process.env, ALIBER_DADOS: process.env.DADOS, ALIBER_DEV: "1", ALIBER_LOGO_TESTE: process.env.LOGO || "" } });
  const w = await app.firstWindow();
  w.on("pageerror", (e) => console.log("ERRO quiosque:", e.message));
  w.on("console", (m) => { if (m.type() === "error") console.log("console:", m.text()); });
  await w.setViewportSize({ width: tam[0], height: tam[1] });
  const ler = () => w.evaluate(() => ({ frase: document.querySelector("#frase").textContent, detalhe: document.querySelector("#detalhe").textContent,
    balanca: document.querySelector("#balanca").className, rotulo: document.querySelector("#bal-texto").textContent, barra: document.querySelector("#barra-in").style.width,
    barraVisivel: (() => { const r = document.querySelector("#barra").getBoundingClientRect(); return r.height > 10 && r.width > 100 && r.bottom <= innerHeight; })(),
    cabe: document.querySelector("#miolo").offsetHeight <= document.querySelector("#centro").clientHeight, cmd: document.querySelector("#ped-cmd").textContent }));
  const foto = async (n) => { await w.screenshot({ path: `${S}/${n}.png` }); console.log(n.padEnd(22), JSON.stringify(await ler())); };
  const pesagem = async (prefixo, comanda) => {
    await w.evaluate(() => window.aliber.testePeso(0.452));
    await w.waitForTimeout(1300); await foto(prefixo + "-2-pesando");
    if (comanda) {
      await w.keyboard.type(comanda); await w.keyboard.press("Enter");   // bipou a comanda NO MEIO da pesagem
      await w.waitForTimeout(350); await foto(prefixo + "-3-comanda-no-peso");
      await w.waitForTimeout(2600); await foto(prefixo + "-4-registrado");
    } else {
      await w.waitForTimeout(2900); await foto(prefixo + "-3-sinal");
      await w.evaluate(() => window.aliber.testePeso(0));
      await w.waitForTimeout(3200); await foto(prefixo + "-4-bipe-comanda");
      await w.keyboard.type("12"); await w.keyboard.press("Enter");
      await w.waitForTimeout(400); await foto(prefixo + "-5-registrado");
    }
    await w.evaluate(() => window.aliber.testePeso(0));
    await w.waitForTimeout(5000);
  };
  await w.waitForTimeout(2500);
  await foto("a-1-inicio");
  await pesagem("a", "12");

  // Técnico > Aparência do quiosque: escolhe a logo (ALIBER_LOGO_TESTE no lugar da janela de arquivo) e salva
  const [painel] = await Promise.all([app.waitForEvent("window", { timeout: 15000 }), w.keyboard.press("Control+Shift+P")]);
  painel.on("pageerror", (e) => console.log("ERRO painel:", e.message));
  await painel.setViewportSize({ width: 1280, height: 900 });
  await painel.waitForTimeout(800);
  await painel.click('nav [data-aba="tecnico"]');
  await painel.fill("#tec-senha", process.env.SENHA || "");
  await painel.click("#tec-entrar");
  await painel.waitForTimeout(1200);
  await painel.evaluate(() => document.querySelector("#c-f-modo").scrollIntoView({ block: "center" }));
  await painel.waitForTimeout(300);
  console.log("modo no Técnico:", await painel.evaluate(() => document.querySelector("#c-f-modo").selectedOptions[0]?.textContent));
  await painel.screenshot({ path: `${S}/b-tecnico-modo.png` });
  await painel.click("#m-escolher");
  await painel.waitForTimeout(1200);
  await painel.fill("#c-m-boasvindas", process.env.BOASVINDAS || "Bem-vindo à Cantina Exemplo!");
  await painel.evaluate(() => document.querySelector("#m-previa").closest(".form").scrollIntoView());
  await painel.waitForTimeout(500);
  console.log("técnico:", await painel.evaluate(() => ({ msg: document.querySelector("#m-msg").textContent, cor: document.querySelector("#c-m-cor").value, placa: document.querySelector("#c-m-placa").value, cores: document.querySelector("#c-m-cores").value, logo: document.querySelector("#c-m-logo").value })));
  await painel.screenshot({ path: `${S}/b-tecnico-aparencia.png` });
  if (process.env.PLACA) { await painel.click("#m-placa-on"); await painel.waitForTimeout(300); await painel.screenshot({ path: `${S}/b-tecnico-placa.png` }); }
  if (process.env.COR) { await painel.evaluate((c) => { document.querySelector("#c-m-cor").value = c; }, process.env.COR); }
  await painel.click("#c-salvar");
  await painel.waitForTimeout(800);
  console.log("salvar:", await painel.textContent("#c-msg"));
  await painel.close().catch(() => {});

  await w.bringToFront();
  await w.waitForTimeout(1500);
  await foto("c-1-inicio-logo");
  await pesagem("c", null);
  await pesagem("d", "12");
  await app.close();
})().catch((e) => { console.error(e); process.exit(1); });
