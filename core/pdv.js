// LEITURA DO PDV+ (Aliber Sistema). SOMENTE LEITURA — regra do fornecedor: nunca gravar no banco.
//
// O banco está em uso enquanto o sistema trabalha. Para nunca atrapalhar, copiamos o arquivo (e o -wal,
// onde ficam as últimas alterações) para uma pasta temporária e lemos a CÓPIA. O original nunca é aberto.
// As colunas são conferidas na hora (PRAGMA): versões diferentes do PDV+ não quebram o programa.
//
// Usos:
//   lerCatalogo   produtos (código interno + códigos de barras) e números de comanda, para o quiosque
//   itensDaComanda  itens lançados numa comanda aberta, para o robô conferir o que lançou
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const caminhoBanco = (pasta) => {
  const p = String(pasta || "");
  if (/\.db$/i.test(p)) return p;
  if (/databases[\\/]?$/i.test(p)) return path.join(p, "navi_db.db");
  return path.join(p, ".dart_tool", "sqflite_common_ffi", "databases", "navi_db.db");
};

let sqlite = null;
async function abrir(arquivo) {
  if (!sqlite) {
    const avisar = process.emitWarning;
    process.emitWarning = () => {};
    try { sqlite = await import("node:sqlite"); } finally { process.emitWarning = avisar; }
  }
  return new sqlite.DatabaseSync(arquivo);   // é uma cópia temporária: o original nunca é aberto
}

function copiar(origem) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aliber-autopesagem-"));
  const destino = path.join(dir, "navi_db.db");
  fs.copyFileSync(origem, destino);
  if (fs.existsSync(origem + "-wal")) fs.copyFileSync(origem + "-wal", destino + "-wal");
  return { dir, destino };
}

const tabelas = (db) => new Set(db.prepare("select name from sqlite_master where type='table'").all().map((t) => t.name));
const colunas = (db, t) => new Set(db.prepare(`pragma table_info("${t.replace(/"/g, "")}")`).all().map((c) => c.name));

/** Abre uma cópia do banco, roda fn(db) e apaga a cópia. Tenta 3 vezes (cópia pegou gravação no meio). */
async function comCopia(pasta, fn) {
  const origem = caminhoBanco(pasta);
  if (!fs.existsSync(origem)) {
    const e = new Error(`Não encontrei o banco do PDV+ em ${origem}. Confira a pasta do PDV+ em Configurações.`);
    e.semBanco = true;
    throw e;
  }
  let ultimo = null;
  for (let t = 0; t < 3; t++) {
    let copia = null, db = null;
    try {
      copia = copiar(origem);
      db = await abrir(copia.destino);
      return await fn(db);
    } catch (e) {
      ultimo = e;
      if (e.semEstrutura) break;
      await new Promise((r) => setTimeout(r, 400));
    } finally {
      try { db?.close(); } catch {}
      if (copia) fs.rm(copia.dir, { recursive: true, force: true }, () => {});
    }
  }
  throw new Error("Não consegui ler o banco do PDV+: " + (ultimo?.message || "erro desconhecido"));
}

function exigir(cond, msg) { if (!cond) { const e = new Error(msg); e.semEstrutura = true; throw e; } }

/**
 * Catálogo para o quiosque:
 *   produtos: Map código -> { id, codigo, nome, preco, unidade }   (chaves: código interno e códigos de barras)
 *   comandas: Set de números cadastrados
 */
export async function lerCatalogo(pasta) {
  return comCopia(pasta, (db) => {
    const ts = tabelas(db);
    exigir(ts.has("produto"), "O banco do PDV+ não tem a tabela de produtos.");
    const pc = colunas(db, "produto");
    exigir(pc.has("descricao") && pc.has("preco_venda") && pc.has("codigo_produto"), "O banco do PDV+ não tem as colunas esperadas em produto.");
    const vivo = (col, alias) => (col.has("data_hora_deletado") ? ` and ${alias}.data_hora_deletado is null` : "");
    const temUn = ts.has("prod_unidade") && pc.has("id_prod_unidade");
    const linhas = db.prepare(`select p.id_produto as id, p.codigo_produto as codigo, p.descricao as nome, p.preco_venda as preco,
        ${temUn ? "u.descricao" : "null"} as unidade
      from produto p ${temUn ? "left join prod_unidade u on u.id_prod_unidade = p.id_prod_unidade" : ""}
      where 1=1 ${vivo(pc, "p")}`).all();
    const produtos = new Map();
    const porId = new Map();
    for (const r of linhas) {
      const p = { id: String(r.id), codigo: String(r.codigo ?? "").trim(), nome: String(r.nome ?? "").trim(), preco: Number(r.preco) || 0, unidade: r.unidade ? String(r.unidade) : "" };
      if (!p.codigo || !p.nome) continue;
      produtos.set(p.codigo, p);
      porId.set(p.id, p);
    }
    let codigosBarras = 0;
    if (ts.has("prod_cod_barras")) {
      const bc = colunas(db, "prod_cod_barras");
      for (const b of db.prepare(`select b.codigo_barra as cb, b.id_produto as id from prod_cod_barras b where 1=1 ${vivo(bc, "b")}`).all()) {
        const p = porId.get(String(b.id)), cb = String(b.cb ?? "").trim();
        if (p && cb) { produtos.set(cb, p); codigosBarras++; }
      }
    }
    const comandas = new Set();
    if (ts.has("comanda_config")) {
      const cc = colunas(db, "comanda_config");
      for (const c of db.prepare(`select numero from comanda_config c where 1=1 ${vivo(cc, "c")}`).all()) {
        const n = parseInt(c.numero, 10);
        if (n > 0) comandas.add(n);
      }
    }
    return { produtos, comandas, codigosBarras, totalProdutos: porId.size, lidoEm: Date.now() };
  });
}

/**
 * Itens de uma comanda ABERTA (venda não finalizada, não cancelada), para conferir o lançamento do robô.
 * Devolve [{ id, codigo, descricao, qtd, valorUnitario, criadoEm, cancelado }] e se a comanda está em fechamento.
 */
export async function itensDaComanda(pasta, numero) {
  return comCopia(pasta, (db) => {
    const ts = tabelas(db);
    exigir(["venda", "venda_item", "venda_atendimento", "comanda_config"].every((t) => ts.has(t)), "O banco do PDV+ não tem as tabelas de comanda.");
    const vendas = db.prepare(`select v.id_venda as id, a.em_fechamento as fechando
        from venda_atendimento a
        join comanda_config c on c.id_comanda_config = a.id_comanda_config
        join venda v on v.id_venda = a.id_venda
       where cast(c.numero as integer) = ? and c.data_hora_deletado is null
         and a.data_hora_deletado is null and v.data_hora_deletado is null
         and v.data_hora_finalizada is null and coalesce(v.cancelada_pelo_usuario, 0) = 0`).all(Number(numero));
    if (!vendas.length) return { aberta: false, emFechamento: false, itens: [] };
    const ids = vendas.map((v) => v.id);
    const itens = db.prepare(`select i.id_venda_item as id, p.codigo_produto as codigo, i.descricao, i.qtd, i.valor_unitario as valorUnitario,
          i.data_hora_criado as criadoEm, coalesce(i.cancelado, 0) as cancelado
        from venda_item i left join produto p on p.id_produto = i.id_produto
       where i.id_venda in (${ids.map(() => "?").join(",")}) and i.data_hora_deletado is null
       order by i.data_hora_criado`).all(...ids);
    return {
      aberta: true, emFechamento: vendas.some((v) => Number(v.fechando) === 1),
      itens: itens.map((i) => ({ ...i, id: String(i.id), codigo: i.codigo == null ? "" : String(i.codigo), qtd: Number(i.qtd), valorUnitario: Number(i.valorUnitario), cancelado: !!Number(i.cancelado) })),
    };
  });
}

/** Procura o banco do PDV+ nos lugares de costume (pasta do sistema pode ter o nome da marca, ex.: "Aliber Sistema"). */
export function procurarBancos() {
  if (process.platform !== "win32") return [];
  const achados = new Set();
  const raizes = [];
  for (const l of "CDEFG") if (fs.existsSync(`${l}:\\`)) raizes.push(`${l}:\\`);
  for (const v of ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA", "APPDATA"]) if (process.env[v]) raizes.push(process.env[v]);
  for (const r of raizes) {
    let nomes = [];
    try { nomes = fs.readdirSync(r); } catch { continue; }
    for (const n of nomes) {
      const arq = caminhoBanco(path.join(r, n));
      try { if (fs.existsSync(arq)) achados.add(path.join(r, n)); } catch {}
    }
  }
  return [...achados];
}
