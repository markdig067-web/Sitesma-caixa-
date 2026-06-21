const path = require('path');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const crypto = require('crypto');
const zlib = require('zlib');
const { XMLParser } = require('fast-xml-parser');
const { initDatabase, run, get, all } = require('./db/database');
const { requireAuth, requireAdmin, redirectIfAuthenticated } = require('./middleware/auth');

const app = express();
const PORT = process.env.PORT || 3000;
const uploadLimitMb = 80;
const sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const loginAttempts = new Map();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: uploadLimitMb * 1024 * 1024 },
  fileFilter: (req, file, callback) => {
    const isXml =
      file.mimetype === 'text/xml' ||
      file.mimetype === 'application/xml' ||
      file.originalname.toLowerCase().endsWith('.xml');
    const isPdf =
      file.mimetype === 'application/pdf' ||
      file.originalname.toLowerCase().endsWith('.pdf');
    callback(isXml || isPdf ? null : new Error('Envie apenas arquivo XML da NF-e ou PDF da revista.'), isXml || isPdf);
  }
});

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));

app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'microphone=(), geolocation=()');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

app.use(express.urlencoded({ extended: true, limit: '2mb', parameterLimit: 50000 }));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(
  session({
    name: 'caixa.sid',
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 1000 * 60 * 60 * 8
    }
  })
);

app.use((req, res, next) => {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(24).toString('hex');
  }

  if (req.method === 'POST' && req.path !== '/stock/nfe' && req.body._csrf !== req.session.csrfToken) {
    req.session.error = 'Sessao expirada ou formulario invalido. Tente novamente.';
    return res.redirect(req.get('Referrer') || '/');
  }

  res.locals.user = req.session.user;
  res.locals.error = req.session.error;
  res.locals.success = req.session.success;
  res.locals.csrfToken = req.session.csrfToken;
  delete req.session.error;
  delete req.session.success;
  next();
});

function money(value) {
  return Number(value || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  });
}

function todayIso() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

app.locals.money = money;

async function getOpenCash() {
  return get("SELECT * FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1");
}

function asArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function onlyNumbers(value) {
  return String(value || '').replace(/\D/g, '');
}

function numberFromNfe(value) {
  return Number(String(value || '0').replace(',', '.'));
}

function cleanText(value, maxLength = 120) {
  return String(value || '').trim().slice(0, maxLength);
}

function nonNegativeNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function positiveNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function parseNfeXml(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw new Error('XML invalido para importacao.');
  }

  const parser = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: true
  });
  const parsed = parser.parse(xml);
  const nfe = parsed.nfeProc?.NFe || parsed.NFe;
  const infNFe = nfe?.infNFe;
  const ide = infNFe?.ide || {};
  const invoiceKey = onlyNumbers(infNFe?.['@_Id']);
  const detItems = asArray(infNFe?.det);

  return {
    invoiceKey,
    invoiceNumber: ide.nNF || '',
    items: detItems
      .map((det) => {
        const product = det.prod || {};
        const quantity = numberFromNfe(product.qCom);
        const unitPrice = numberFromNfe(product.vUnCom);
        const itemTotal = numberFromNfe(product.vProd) || unitPrice * quantity;
        const discountTotal = numberFromNfe(product.vDesc);
        const unitDiscount = quantity > 0 ? discountTotal / quantity : 0;
        const unitCost = quantity > 0 ? Math.max(0, (itemTotal - discountTotal) / quantity) : unitPrice;

        return {
          sku: cleanText(product.cProd, 80),
          name: cleanText(product.xProd, 180),
          quantity,
          unitPrice,
          unitDiscount,
          unitCost
        };
      })
      .filter(
        (item) =>
          item.name &&
          Number.isFinite(item.quantity) &&
          Number.isFinite(item.unitPrice) &&
          Number.isFinite(item.unitCost) &&
          item.quantity > 0 &&
          item.unitPrice >= 0 &&
          item.unitCost >= 0
      )
  };
}

function decodePdfString(value) {
  return String(value || '')
    .replace(/\\([\\()nrtbf])/g, (match, escaped) => {
      const replacements = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
      return replacements[escaped] || escaped;
    })
    .replace(/\\(\d{1,3})/g, (match, octal) => String.fromCharCode(parseInt(octal, 8)))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractPdfText(buffer) {
  const source = buffer.toString('latin1');
  const chunks = [];
  const streamRegex = /<<([\s\S]*?)>>\s*stream\r?\n?([\s\S]*?)\r?\n?endstream/g;
  let match;

  while ((match = streamRegex.exec(source))) {
    const dictionary = match[1];
    let stream = Buffer.from(match[2], 'latin1');

    if (/\/FlateDecode/.test(dictionary)) {
      try {
        stream = zlib.inflateSync(stream);
      } catch (error) {
        continue;
      }
    }

    const content = stream.toString('latin1');
    const textParts = [];
    const textRegex = /\((?:\\.|[^\\)])*\)\s*Tj|\[(.*?)\]\s*TJ/g;
    let textMatch;

    while ((textMatch = textRegex.exec(content))) {
      const token = textMatch[0];
      if (token.endsWith('Tj')) {
        textParts.push(decodePdfString(token.slice(1, token.lastIndexOf(')'))));
      } else {
        const arrayText = [];
        const stringRegex = /\((?:\\.|[^\\)])*\)/g;
        let stringMatch;
        while ((stringMatch = stringRegex.exec(textMatch[1] || ''))) {
          arrayText.push(decodePdfString(stringMatch[0].slice(1, -1)));
        }
        textParts.push(arrayText.join(''));
      }
    }

    if (textParts.length) chunks.push(textParts.join(' '));
  }

  return chunks.join('\n');
}

function numberFromImport(value) {
  return numberFromNfe(value);
}

function parseCatalogPdf(buffer) {
  const text = extractPdfText(buffer);
  const lines = text
    .split(/\r?\n/)
    .flatMap((line) => line.split(/\s{3,}/))
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const items = [];
  const seen = new Set();

  for (const line of lines) {
    if (!/[A-Za-z]{3}/.test(line)) continue;

    const priceMatch = line.match(/(?:R\$\s*)?(\d{1,4}(?:[.,]\d{2}))\s*$/);
    if (!priceMatch) continue;

    const unitPrice = numberFromImport(priceMatch[1]);
    const beforePrice = line.slice(0, priceMatch.index).replace(/[-:]+$/, '').trim();
    if (!beforePrice || unitPrice <= 0) continue;

    const skuMatch = beforePrice.match(/^(\d{3,14}|[A-Z0-9-]{4,20})\s+(.+)$/i);
    const sku = skuMatch ? cleanText(skuMatch[1], 80) : '';
    const name = cleanText(skuMatch ? skuMatch[2] : beforePrice, 180);
    const key = `${sku || name}-${unitPrice}`.toLowerCase();
    if (!name || seen.has(key)) continue;

    seen.add(key);
    items.push({
      sku,
      name,
      quantity: 0,
      unitPrice,
      unitDiscount: 0,
      unitCost: unitPrice
    });
  }

  if (!items.length) {
    throw new Error('Nao consegui ler produtos com preco nesse PDF. Use um PDF com texto selecionavel da revista.');
  }

  return {
    type: 'catalog',
    invoiceKey: '',
    invoiceNumber: '',
    items
  };
}

async function parseDanfePdf(buffer) {
  const text = extractPdfText(buffer);
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const compactText = text.replace(/\D/g, '');
  const invoiceKey = (compactText.match(/\d{44}/) || [''])[0];
  const invoiceNumberMatch = text.match(/N[ºo.]*\s*(\d{1,9})/i);

  const items = lines
    .map((line) => {
      const match = line.match(
        /^(\S+)\s+(.+?)\s+\d{8}\s+\S+\s+\d{4}\s+\S+\s+([\d.,]+)\s+([\d.,]+)\s+([\d.,]+)(?:\s+([\d.,]+))?/
      );
      if (!match) return null;

      const quantity = numberFromImport(match[3]);
      const unitPrice = numberFromImport(match[4]);
      const itemTotal = numberFromImport(match[5]) || quantity * unitPrice;
      const discountTotal = numberFromImport(match[6]);
      const unitDiscount = quantity > 0 ? discountTotal / quantity : 0;
      const unitCost = quantity > 0 ? Math.max(0, (itemTotal - discountTotal) / quantity) : unitPrice;

      return {
        sku: String(match[1] || '').trim(),
        name: String(match[2] || '').trim(),
        quantity,
        unitPrice,
        unitDiscount,
        unitCost
      };
    })
    .filter((item) => item && item.name && item.quantity > 0);

  if (!items.length) {
    return parseCatalogPdf(buffer);
  }

  return {
    type: 'nfe',
    invoiceKey,
    invoiceNumber: invoiceNumberMatch ? invoiceNumberMatch[1] : '',
    danfeCode: invoiceKey,
    items
  };
}

app.get('/login', redirectIfAuthenticated, (req, res) => {
  res.render('login', { layout: false });
});

app.post('/login', redirectIfAuthenticated, async (req, res, next) => {
  try {
    const clientKey = req.ip || req.connection.remoteAddress || 'local';
    const attempt = loginAttempts.get(clientKey) || { count: 0, blockedUntil: 0 };
    if (attempt.blockedUntil > Date.now()) {
      req.session.error = 'Muitas tentativas de login. Aguarde alguns minutos e tente novamente.';
      return res.redirect('/login');
    }

    const username = String(req.body.username || '').trim().slice(0, 80);
    const password = String(req.body.password || '').slice(0, 200);
    const user = await get('SELECT * FROM users WHERE username = ?', [username]);

    if (!user || !(await bcrypt.compare(password || '', user.password_hash))) {
      const nextCount = attempt.count + 1;
      loginAttempts.set(clientKey, {
        count: nextCount,
        blockedUntil: nextCount >= 5 ? Date.now() + 1000 * 60 * 10 : 0
      });
      req.session.error = 'Usuario ou senha invalidos.';
      return res.redirect('/login');
    }

    loginAttempts.delete(clientKey);
    req.session.regenerate((error) => {
      if (error) return next(error);
      req.session.csrfToken = crypto.randomBytes(24).toString('hex');
      req.session.user = {
        id: user.id,
        name: user.name,
        username: user.username,
        role: user.role || 'operator'
      };
      return res.redirect('/');
    });
  } catch (error) {
    return next(error);
  }
});

app.post('/logout', requireAuth, (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

async function getComboItems(comboProductId) {
  return all(
    `SELECT combo_items.*, products.name AS component_name, products.stock AS component_stock,
            products.cost AS component_cost
     FROM combo_items
     JOIN products ON products.id = combo_items.component_product_id
     WHERE combo_items.combo_product_id = ?
     ORDER BY products.name ASC`,
    [comboProductId]
  );
}

async function getComboAvailableStock(comboProductId) {
  const components = await getComboItems(comboProductId);
  if (!components.length) return 0;

  return components.reduce((available, component) => {
    const componentAvailable = Math.floor(
      Number(component.component_stock || 0) / Number(component.quantity || 1)
    );
    return Math.min(available, componentAvailable);
  }, Number.POSITIVE_INFINITY);
}

async function getProductsWithCombos() {
  const products = await all('SELECT * FROM products WHERE active = 1 ORDER BY name ASC');
  const comboRows = await all(
    `SELECT combo_items.*, products.name AS component_name
     FROM combo_items
     JOIN products ON products.id = combo_items.component_product_id
     ORDER BY combo_items.combo_product_id ASC, products.name ASC`
  );
  const combosByProduct = comboRows.reduce((grouped, item) => {
    grouped[item.combo_product_id] = grouped[item.combo_product_id] || [];
    grouped[item.combo_product_id].push(item);
    return grouped;
  }, {});

  return products.map((product) => ({
    ...product,
    combo_items: combosByProduct[product.id] || []
  }));
}

async function getSaleProducts() {
  const products = await getProductsWithCombos();
  const saleProducts = [];

  for (const product of products) {
    if (Number(product.is_combo || 0) === 1) {
      const availableStock = await getComboAvailableStock(product.id);
      if (availableStock > 0) {
        saleProducts.push({ ...product, available_stock: availableStock });
      }
      continue;
    }

    if (Number(product.stock || 0) > 0) {
      saleProducts.push({ ...product, available_stock: Number(product.stock || 0) });
    }
  }

  return saleProducts;
}

async function calculateSaleProfit(saleId) {
  const items = await all(
    `SELECT sale_items.*, products.name AS product_name, products.sku, products.cost,
            products.is_combo
     FROM sale_items
     JOIN products ON products.id = sale_items.product_id
     WHERE sale_items.sale_id = ?
     ORDER BY sale_items.id ASC`,
    [saleId]
  );
  const detailedItems = [];
  let totalCost = 0;

  for (const item of items) {
    let unitCost = Number(item.cost || 0);

    if (Number(item.is_combo || 0) === 1) {
      const components = await getComboItems(item.product_id);
      unitCost = components.reduce(
        (sum, component) =>
          sum + Number(component.component_cost || 0) * Number(component.quantity || 0),
        0
      );
    }

    const itemCost = unitCost * Number(item.quantity || 0);
    const itemProfit = Number(item.subtotal || 0) - itemCost;
    totalCost += itemCost;
    detailedItems.push({
      ...item,
      unit_cost: unitCost,
      total_cost: itemCost,
      profit: itemProfit
    });
  }

  return {
    items: detailedItems,
    totalCost,
    profit: detailedItems.reduce((sum, item) => sum + Number(item.profit || 0), 0)
  };
}

app.get('/', requireAuth, async (req, res, next) => {
  try {
    const openCash = await getOpenCash();
    const today = todayIso();
    const stats = await get(
      `SELECT COUNT(*) AS sales_count, COALESCE(SUM(total), 0) AS sales_total
       FROM sales
       WHERE date(created_at) = date(?)`,
      [today]
    );
    const lowStock = await all(
      `SELECT * FROM products
       WHERE active = 1 AND is_combo = 0 AND stock <= min_stock
       ORDER BY stock ASC, name ASC`
    );
    const recentSales = await all(
      `SELECT sales.*, users.name AS user_name
       FROM sales
       JOIN users ON users.id = sales.user_id
       ORDER BY sales.id DESC`
    );

    res.render('dashboard', { openCash, stats, lowStock, recentSales });
  } catch (error) {
    next(error);
  }
});

app.get('/admin', requireAdmin, async (req, res, next) => {
  try {
    const stats = await get(
      `SELECT
         (SELECT COUNT(*) FROM users) AS users_count,
         (SELECT COUNT(*) FROM products WHERE active = 1) AS products_count,
         (SELECT COUNT(*) FROM products WHERE active = 1 AND is_combo = 1) AS combos_count,
         (SELECT COUNT(*) FROM sales) AS sales_count`
    );
    const checks = [
      {
        label: 'Sessao protegida por cookie httpOnly',
        ok: true
      },
      {
        label: 'Protecao CSRF nos formularios',
        ok: true
      },
      {
        label: 'Limite de tentativa de login ativo',
        ok: true
      },
      {
        label: 'Upload restrito a XML da NF-e',
        ok: true
      },
      {
        label: 'SESSION_SECRET configurado no ambiente',
        ok: Boolean(process.env.SESSION_SECRET)
      },
      {
        label: 'ADMIN_PASSWORD configurado no ambiente',
        ok: Boolean(process.env.ADMIN_PASSWORD)
      }
    ];

    res.render('admin', {
      stats,
      checks,
      nodeVersion: process.version,
      projectPath: path.join(__dirname, '..')
    });
  } catch (error) {
    next(error);
  }
});

app.get('/products', requireAuth, async (req, res, next) => {
  try {
    const products = await getProductsWithCombos();
    const componentProducts = products.filter((product) => Number(product.is_combo || 0) === 0);
    res.render('products', { products, componentProducts });
  } catch (error) {
    next(error);
  }
});

app.post('/products', requireAuth, async (req, res, next) => {
  try {
    const name = cleanText(req.body.name);
    const sku = cleanText(req.body.sku, 80);
    const price = nonNegativeNumber(req.body.price, -1);
    const cost = nonNegativeNumber(req.body.cost);
    const stock = nonNegativeNumber(req.body.stock);
    const minStock = nonNegativeNumber(req.body.min_stock);
    if (!name || price < 0) {
      req.session.error = 'Informe pelo menos nome e preco valido.';
      return res.redirect('/products');
    }

    await run(
      `INSERT INTO products (name, sku, price, cost, stock, min_stock, is_combo)
      VALUES (?, ?, ?, ?, ?, ?, 0)`,
      [
        name,
        sku,
        price,
        cost,
        stock,
        minStock
      ]
    );
    req.session.success = 'Produto cadastrado.';
    res.redirect('/products');
  } catch (error) {
    next(error);
  }
});

app.post('/products/combos', requireAuth, async (req, res, next) => {
  try {
    const name = cleanText(req.body.name);
    const sku = cleanText(req.body.sku, 80);
    const price = nonNegativeNumber(req.body.price, -1);
    const componentIds = Array.isArray(req.body.component_product_id)
      ? req.body.component_product_id
      : [req.body.component_product_id].filter(Boolean);
    const quantities = Array.isArray(req.body.component_quantity)
      ? req.body.component_quantity
      : [req.body.component_quantity].filter(Boolean);

    if (!name || price < 0) {
      req.session.error = 'Informe nome e preco valido para o combo.';
      return res.redirect('/products');
    }

    const components = [];
    for (let index = 0; index < componentIds.length; index += 1) {
      const componentId = Number(componentIds[index]);
      const quantity = positiveNumber(quantities[index]);
      if (!componentId || quantity <= 0) continue;

      const component = await get('SELECT * FROM products WHERE id = ? AND active = 1 AND is_combo = 0', [
        componentId
      ]);
      if (!component) continue;
      components.push({ product: component, quantity });
    }

    if (!components.length) {
      req.session.error = 'Adicione pelo menos um produto dentro do combo.';
      return res.redirect('/products');
    }

    const cost = components.reduce(
      (sum, component) => sum + Number(component.product.cost || 0) * component.quantity,
      0
    );

    await run('BEGIN TRANSACTION');
    try {
      const inserted = await run(
        `INSERT INTO products (name, sku, price, cost, stock, min_stock, is_combo)
         VALUES (?, ?, ?, ?, 0, 0, 1)`,
        [name, sku, price, cost]
      );

      for (const component of components) {
        await run(
          `INSERT INTO combo_items (combo_product_id, component_product_id, quantity)
           VALUES (?, ?, ?)`,
          [inserted.id, component.product.id, component.quantity]
        );
      }

      await run('COMMIT');
    } catch (error) {
      await run('ROLLBACK');
      throw error;
    }

    req.session.success = 'Combo cadastrado.';
    return res.redirect('/products');
  } catch (error) {
    return next(error);
  }
});

app.post('/products/bulk', requireAuth, async (req, res, next) => {
  try {
    const products = req.body.products || {};
    const entries = Object.entries(products);

    if (!entries.length) {
      req.session.error = 'Nenhum produto para atualizar.';
      return res.redirect('/products');
    }

    await run('BEGIN TRANSACTION');
    try {
      for (const [productKey, product] of entries) {
        const id = String(productKey || '').replace(/^p/, '');
        const name = cleanText(product.name);
        const sku = cleanText(product.sku, 80);
        const price = nonNegativeNumber(product.price, -1);
        const existing = await get('SELECT is_combo, cost, stock, min_stock FROM products WHERE id = ? AND active = 1', [
          id
        ]);
        if (!existing) continue;

        const isCombo = Number(existing?.is_combo || 0) === 1;
        const cost = isCombo ? Number(existing.cost || 0) : nonNegativeNumber(product.cost, -1);
        const stock = isCombo ? Number(existing.stock || 0) : nonNegativeNumber(product.stock, -1);
        const minStock = isCombo ? Number(existing.min_stock || 0) : nonNegativeNumber(product.min_stock, -1);
        if (!name || price < 0 || cost < 0 || stock < 0 || minStock < 0) {
          throw new Error('Produto com nome, preco, custo ou estoque invalido.');
        }

        await run(
          `UPDATE products
           SET name = ?, sku = ?, price = ?, cost = ?, stock = ?, min_stock = ?
           WHERE id = ? AND active = 1`,
          [
            name,
            sku,
            price,
            cost,
            stock,
            minStock,
            id
          ]
        );
      }
      await run('COMMIT');
    } catch (error) {
      await run('ROLLBACK');
      throw error;
    }

    req.session.success = 'Alteracoes dos produtos salvas.';
    return res.redirect('/products');
  } catch (error) {
    if (error.message === 'Produto com nome, preco, custo ou estoque invalido.') {
      req.session.error = error.message;
      return res.redirect('/products');
    }

    return next(error);
  }
});

app.post('/products/:id', requireAuth, async (req, res, next) => {
  try {
    const name = cleanText(req.body.name);
    const sku = cleanText(req.body.sku, 80);
    const price = nonNegativeNumber(req.body.price, -1);
    const cost = nonNegativeNumber(req.body.cost, -1);
    const stock = nonNegativeNumber(req.body.stock, -1);
    const minStock = nonNegativeNumber(req.body.min_stock, -1);
    if (!name || price < 0 || cost < 0 || stock < 0 || minStock < 0) {
      req.session.error = 'Produto com dados invalidos. Confira nome, preco, custo e estoque.';
      return res.redirect('/products');
    }

    await run(
      `UPDATE products
       SET name = ?, sku = ?, price = ?, cost = ?, stock = ?, min_stock = ?
       WHERE id = ?`,
      [
        name,
        sku,
        price,
        cost,
        stock,
        minStock,
        req.params.id
      ]
    );
    req.session.success = 'Produto atualizado.';
    res.redirect('/products');
  } catch (error) {
    next(error);
  }
});

app.post('/products/:id/delete', requireAuth, async (req, res, next) => {
  try {
    await run('UPDATE products SET active = 0 WHERE id = ?', [req.params.id]);
    req.session.success = 'Produto removido da lista.';
    res.redirect('/products');
  } catch (error) {
    next(error);
  }
});

app.get('/stock', requireAuth, async (req, res, next) => {
  try {
    const products = await all(
      'SELECT * FROM products WHERE active = 1 AND is_combo = 0 ORDER BY name ASC'
    );
    const entries = await all(
      `SELECT inventory_entries.*, products.name AS product_name, users.name AS user_name
       FROM inventory_entries
       JOIN products ON products.id = inventory_entries.product_id
       JOIN users ON users.id = inventory_entries.user_id
       ORDER BY inventory_entries.id DESC`
    );
    const resellerSummary = entries.reduce(
      (summary, entry) => {
        const quantity = Number(entry.quantity || 0);
        const unitPrice = Number(entry.unit_price || entry.unit_cost || 0);
        const unitDiscount = Number(entry.unit_discount || 0);
        const unitCost = Number(entry.unit_cost || 0);

        summary.grossTotal += quantity * unitPrice;
        summary.discountTotal += quantity * unitDiscount;
        summary.costTotal += quantity * unitCost;
        return summary;
      },
      { grossTotal: 0, discountTotal: 0, costTotal: 0 }
    );
    resellerSummary.discountPercent =
      resellerSummary.grossTotal > 0
        ? (resellerSummary.discountTotal / resellerSummary.grossTotal) * 100
        : 0;
    res.render('stock', { products, entries, resellerSummary });
  } catch (error) {
    next(error);
  }
});

app.get('/replenishment', requireAuth, async (req, res, next) => {
  try {
    const products = await all(
      `SELECT
         id,
         name,
         sku,
         cost,
         stock,
         min_stock,
         CASE
           WHEN min_stock > stock THEN min_stock - stock
           WHEN stock <= 0 THEN 1
           ELSE 0
         END AS replenish_quantity,
         CASE
           WHEN min_stock > stock THEN (min_stock - stock) * cost
           WHEN stock <= 0 THEN cost
           ELSE 0
         END AS replenish_cost
       FROM products
       WHERE active = 1
         AND is_combo = 0
         AND (stock < min_stock OR stock <= 0)
       ORDER BY replenish_cost DESC, name ASC`
    );
    const summary = products.reduce(
      (totals, product) => {
        totals.items += 1;
        totals.quantity += Number(product.replenish_quantity || 0);
        totals.cost += Number(product.replenish_cost || 0);
        return totals;
      },
      { items: 0, quantity: 0, cost: 0 }
    );

    res.render('replenishment', { products, summary });
  } catch (error) {
    next(error);
  }
});

app.post('/stock/manual', requireAuth, async (req, res, next) => {
  try {
    const productId = Number(req.body.product_id);
    const quantity = positiveNumber(req.body.quantity);
    const unitPrice = nonNegativeNumber(req.body.unit_price);
    const discountPercent = nonNegativeNumber(req.body.discount_percent);
    const unitDiscountInput = nonNegativeNumber(req.body.unit_discount);
    const unitCostInput = nonNegativeNumber(req.body.unit_cost);
    const calculatedDiscount =
      unitDiscountInput > 0
        ? unitDiscountInput
        : discountPercent > 0
          ? unitPrice * (discountPercent / 100)
          : Math.max(0, unitPrice - unitCostInput);
    const unitDiscount = Math.min(unitPrice, calculatedDiscount);
    const unitCost =
      unitPrice > 0 && (discountPercent > 0 || unitDiscountInput > 0 || unitDiscount > 0)
        ? Math.max(0, unitPrice - unitDiscount)
        : unitCostInput;

    if (!productId || quantity <= 0) {
      req.session.error = 'Informe produto e quantidade validos.';
      return res.redirect('/stock');
    }

    const product = await get('SELECT id FROM products WHERE id = ? AND active = 1 AND is_combo = 0', [
      productId
    ]);
    if (!product) {
      req.session.error = 'Produto invalido para entrada de estoque.';
      return res.redirect('/stock');
    }

    await run('BEGIN TRANSACTION');
    try {
      await run('UPDATE products SET stock = stock + ?, cost = ? WHERE id = ?', [
        quantity,
        unitCost,
        productId
      ]);
      await run(
        `INSERT INTO inventory_entries
         (product_id, user_id, quantity, unit_price, unit_discount, unit_cost, source)
         VALUES (?, ?, ?, ?, ?, ?, 'manual')`,
        [productId, req.session.user.id, quantity, unitPrice || unitCost, unitDiscount, unitCost]
      );
      await run('COMMIT');
    } catch (error) {
      await run('ROLLBACK');
      throw error;
    }

    req.session.success = 'Entrada de estoque registrada.';
    res.redirect('/stock');
  } catch (error) {
    next(error);
  }
});

app.post('/stock/products/bulk', requireAuth, async (req, res, next) => {
  try {
    const products = req.body.products || {};
    const entries = Object.entries(products);

    if (!entries.length) {
      req.session.error = 'Nenhum produto para atualizar.';
      return res.redirect('/stock');
    }

    await run('BEGIN TRANSACTION');
    try {
      for (const [productKey, product] of entries) {
        const id = String(productKey || '').replace(/^p/, '');
        const price = nonNegativeNumber(product.price, -1);
        const cost = nonNegativeNumber(product.cost, -1);

        if (!id || price < 0 || cost < 0) {
          throw new Error('Produto com preco ou custo invalido.');
        }

        await run(
          `UPDATE products
           SET price = ?, cost = ?
           WHERE id = ? AND active = 1 AND is_combo = 0`,
          [price, cost, id]
        );
      }
      await run('COMMIT');
    } catch (error) {
      await run('ROLLBACK');
      throw error;
    }

    req.session.success = 'Precos dos produtos atualizados.';
    return res.redirect('/stock');
  } catch (error) {
    req.session.error = error.message || 'Nao foi possivel atualizar os produtos.';
    return res.redirect('/stock');
  }
});

app.post('/stock/entries/:id/cost', requireAuth, async (req, res, next) => {
  try {
    const entryId = Number(req.params.id);
    const unitPrice = nonNegativeNumber(req.body.unit_price, -1);
    const unitDiscount = nonNegativeNumber(req.body.unit_discount, -1);
    const unitCost = nonNegativeNumber(req.body.unit_cost, -1);

    if (!entryId || unitPrice < 0 || unitDiscount < 0 || unitCost < 0 || unitDiscount > unitPrice) {
      req.session.error = 'Informe preco, desconto e custo validos.';
      return res.redirect('/stock');
    }

    const entry = await get(
      `SELECT inventory_entries.*, products.is_combo
       FROM inventory_entries
       JOIN products ON products.id = inventory_entries.product_id
       WHERE inventory_entries.id = ? AND products.active = 1`,
      [entryId]
    );
    if (!entry || Number(entry.is_combo || 0) === 1) {
      req.session.error = 'Entrada de estoque invalida.';
      return res.redirect('/stock');
    }

    await run('BEGIN TRANSACTION');
    try {
      await run('UPDATE inventory_entries SET unit_price = ?, unit_discount = ?, unit_cost = ? WHERE id = ?', [
        unitPrice,
        unitDiscount,
        unitCost,
        entryId
      ]);
      await run('UPDATE products SET price = ?, cost = ? WHERE id = ?', [
        unitPrice,
        unitCost,
        entry.product_id
      ]);
      await run('COMMIT');
    } catch (error) {
      await run('ROLLBACK');
      throw error;
    }

    req.session.success = 'Preco, desconto e custo atualizados.';
    return res.redirect('/stock');
  } catch (error) {
    return next(error);
  }
});

app.post('/stock/nfe', requireAuth, upload.single('nfe_xml'), async (req, res, next) => {
  try {
    if (req.body._csrf !== req.session.csrfToken) {
      req.session.error = 'Sessao expirada ou formulario invalido. Tente novamente.';
      return res.redirect('/stock');
    }

    if (!req.file) {
      req.session.error = 'Selecione o XML da nota fiscal.';
      return res.redirect('/stock');
    }

    let invoice;
    try {
      invoice =
        req.file.mimetype === 'application/pdf' || req.file.originalname.toLowerCase().endsWith('.pdf')
          ? await parseDanfePdf(req.file.buffer)
          : parseNfeXml(req.file.buffer.toString('utf8'));
    } catch (error) {
      req.session.error = error.message;
      return res.redirect('/stock');
    }

    if (!invoice.items.length) {
      req.session.error = 'Nao encontrei itens nesse arquivo.';
      return res.redirect('/stock');
    }

    if (invoice.type === 'catalog') {
      let created = 0;
      let updated = 0;

      await run('BEGIN TRANSACTION');
      try {
        for (const item of invoice.items) {
          let product = item.sku
            ? await get('SELECT * FROM products WHERE sku = ? AND active = 1 AND is_combo = 0', [item.sku])
            : null;

          if (!product) {
            product = await get(
              'SELECT * FROM products WHERE lower(name) = lower(?) AND active = 1 AND is_combo = 0',
              [item.name]
            );
          }

          if (!product) {
            await run(
              `INSERT INTO products (name, sku, price, cost, stock, min_stock)
               VALUES (?, ?, ?, ?, 0, 0)`,
              [item.name, item.sku, item.unitPrice, item.unitCost]
            );
            created += 1;
          } else {
            await run('UPDATE products SET price = ?, cost = ? WHERE id = ?', [
              item.unitPrice,
              item.unitCost,
              product.id
            ]);
            updated += 1;
          }
        }
        await run('COMMIT');
      } catch (error) {
        await run('ROLLBACK');
        throw error;
      }

      req.session.success = `PDF importado: ${updated} produto(s) atualizados e ${created} criado(s).`;
      return res.redirect('/stock');
    }

    const duplicateInvoice = invoice.invoiceKey
      ? await get(
          `SELECT invoice_key, invoice_number, created_at
           FROM inventory_entries
           WHERE source = 'nfe'
             AND invoice_key = ?
             AND datetime(created_at) >= datetime('now', '-24 hours')
           ORDER BY id DESC
           LIMIT 1`,
          [invoice.invoiceKey]
        )
      : invoice.invoiceNumber
        ? await get(
            `SELECT invoice_key, invoice_number, created_at
             FROM inventory_entries
             WHERE source = 'nfe'
               AND invoice_number = ?
               AND datetime(created_at) >= datetime('now', '-24 hours')
             ORDER BY id DESC
             LIMIT 1`,
            [invoice.invoiceNumber]
          )
        : null;

    if (duplicateInvoice) {
      req.session.error = `Essa NF-e ja foi importada nas ultimas 24 horas. Nota: ${
        duplicateInvoice.invoice_number || invoice.invoiceNumber || duplicateInvoice.invoice_key || invoice.invoiceKey
      }.`;
      return res.redirect('/stock');
    }

    let created = 0;
    let updated = 0;

    await run('BEGIN TRANSACTION');
    try {
      for (const item of invoice.items) {
        let product = item.sku
          ? await get('SELECT * FROM products WHERE sku = ? AND active = 1 AND is_combo = 0', [item.sku])
          : null;

        if (!product) {
          const inserted = await run(
            `INSERT INTO products (name, sku, price, cost, stock, min_stock)
             VALUES (?, ?, ?, ?, 0, 0)`,
            [item.name, item.sku, item.unitPrice, item.unitCost]
          );
          product = { id: inserted.id };
          created += 1;
        } else {
          updated += 1;
        }

        await run('UPDATE products SET stock = stock + ?, price = ?, cost = ? WHERE id = ?', [
          item.quantity,
          item.unitPrice,
          item.unitCost,
          product.id
        ]);
        await run(
          `INSERT INTO inventory_entries
           (product_id, user_id, quantity, unit_price, unit_discount, unit_cost, source, invoice_key, invoice_number)
           VALUES (?, ?, ?, ?, ?, ?, 'nfe', ?, ?)`,
          [
            product.id,
            req.session.user.id,
            item.quantity,
            item.unitPrice,
            item.unitDiscount,
            item.unitCost,
            invoice.invoiceKey,
            invoice.invoiceNumber
          ]
        );
      }
      await run('COMMIT');
    } catch (error) {
      await run('ROLLBACK');
      throw error;
    }

    req.session.success = `NF-e importada: ${updated} produto(s) atualizados e ${created} criado(s).`;
    res.redirect('/stock');
  } catch (error) {
    next(error);
  }
});

app.get('/sales/new', requireAuth, async (req, res, next) => {
  try {
    const openCash = await getOpenCash();
    const products = await getSaleProducts();
    res.render('sale-new', { openCash, products });
  } catch (error) {
    next(error);
  }
});

app.post('/sales', requireAuth, async (req, res, next) => {
  try {
    const openCash = await getOpenCash();
    if (!openCash) {
      req.session.error = 'Abra o caixa antes de registrar vendas.';
      return res.redirect('/cash');
    }

    const productIds = Array.isArray(req.body.product_id)
      ? req.body.product_id
      : [req.body.product_id].filter(Boolean);
    const quantities = Array.isArray(req.body.quantity)
      ? req.body.quantity
      : [req.body.quantity].filter(Boolean);

    const items = [];
    const stockDeductions = new Map();
    for (let index = 0; index < productIds.length; index += 1) {
      const productId = Number(productIds[index]);
      const quantity = positiveNumber(quantities[index]);
      if (!productId || quantity <= 0) continue;

      const product = await get('SELECT * FROM products WHERE id = ? AND active = 1', [productId]);
      if (!product) throw new Error('Produto nao encontrado.');

      if (Number(product.is_combo || 0) === 1) {
        const components = await getComboItems(product.id);
        if (!components.length) {
          req.session.error = `Combo ${product.name} sem produtos cadastrados.`;
          return res.redirect('/sales/new');
        }

        for (const component of components) {
          const deduction = Number(component.quantity || 0) * quantity;
          const current = stockDeductions.get(component.component_product_id) || {
            name: component.component_name,
            stock: Number(component.component_stock || 0),
            quantity: 0
          };
          current.quantity += deduction;
          stockDeductions.set(component.component_product_id, current);
        }
      } else {
        const current = stockDeductions.get(product.id) || {
          name: product.name,
          stock: Number(product.stock || 0),
          quantity: 0
        };
        current.quantity += quantity;
        stockDeductions.set(product.id, current);
      }

      items.push({
        product,
        quantity,
        unitPrice: Number(product.price),
        subtotal: Number(product.price) * quantity
      });
    }

    for (const deduction of stockDeductions.values()) {
      if (deduction.stock < deduction.quantity) {
        req.session.error = `Estoque insuficiente para ${deduction.name}.`;
        return res.redirect('/sales/new');
      }
    }

    if (items.length === 0) {
      req.session.error = 'Adicione pelo menos um item na venda.';
      return res.redirect('/sales/new');
    }

    const total = items.reduce((sum, item) => sum + item.subtotal, 0);

    await run('BEGIN TRANSACTION');
    try {
      const allowedPayments = ['dinheiro', 'pix', 'debito', 'credito', 'ticket'];
      const paymentMethod = allowedPayments.includes(req.body.payment_method)
        ? req.body.payment_method
        : 'dinheiro';
      const sale = await run(
        `INSERT INTO sales (cash_session_id, user_id, total, payment_method, note)
         VALUES (?, ?, ?, ?, ?)`,
        [openCash.id, req.session.user.id, total, paymentMethod, cleanText(req.body.note, 300)]
      );

      for (const item of items) {
        await run(
          `INSERT INTO sale_items (sale_id, product_id, quantity, unit_price, subtotal)
           VALUES (?, ?, ?, ?, ?)`,
          [sale.id, item.product.id, item.quantity, item.unitPrice, item.subtotal]
        );
      }

      for (const [productId, deduction] of stockDeductions.entries()) {
        await run('UPDATE products SET stock = stock - ? WHERE id = ?', [deduction.quantity, productId]);
      }

      await run('COMMIT');
      req.session.success = `Venda registrada: ${money(total)}.`;
      return res.redirect('/');
    } catch (error) {
      await run('ROLLBACK');
      throw error;
    }
  } catch (error) {
    return next(error);
  }
});

app.get('/cash', requireAuth, async (req, res, next) => {
  try {
    const openCash = await getOpenCash();
    const lastSessions = await all(
      `SELECT cash_sessions.*, users.name AS opened_name
       FROM cash_sessions
       JOIN users ON users.id = cash_sessions.opened_by
       ORDER BY cash_sessions.id DESC
       LIMIT 10`
    );
    const salesTotal = openCash
      ? await get('SELECT COALESCE(SUM(total), 0) AS total FROM sales WHERE cash_session_id = ?', [
          openCash.id
        ])
      : { total: 0 };

    res.render('cash', { openCash, lastSessions, salesTotal });
  } catch (error) {
    next(error);
  }
});

app.post('/cash/open', requireAuth, async (req, res, next) => {
  try {
    const openCash = await getOpenCash();
    if (openCash) {
      req.session.error = 'Ja existe um caixa aberto.';
      return res.redirect('/cash');
    }

    await run('INSERT INTO cash_sessions (opened_by, opening_amount) VALUES (?, ?)', [
      req.session.user.id,
      nonNegativeNumber(req.body.opening_amount)
    ]);
    req.session.success = 'Caixa aberto.';
    res.redirect('/cash');
  } catch (error) {
    next(error);
  }
});

app.post('/cash/close', requireAuth, async (req, res, next) => {
  try {
    const openCash = await getOpenCash();
    if (!openCash) {
      req.session.error = 'Nenhum caixa aberto.';
      return res.redirect('/cash');
    }

    const sales = await get('SELECT COALESCE(SUM(total), 0) AS total FROM sales WHERE cash_session_id = ?', [
      openCash.id
    ]);
    const expected = Number(openCash.opening_amount) + Number(sales.total || 0);
    const closing = nonNegativeNumber(req.body.closing_amount);
    const difference = closing - expected;

    await run(
      `UPDATE cash_sessions
       SET closed_by = ?, closing_amount = ?, expected_amount = ?, difference = ?,
           status = 'closed', closed_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [req.session.user.id, closing, expected, difference, openCash.id]
    );

    req.session.success = 'Caixa fechado.';
    res.redirect('/reports');
  } catch (error) {
    next(error);
  }
});

app.get('/reports', requireAuth, async (req, res, next) => {
  try {
    const date = req.query.date || todayIso();
    const profitMargin = Math.max(0, Number(req.query.profit_margin || 22));
    const summary = await get(
      `SELECT COUNT(*) AS sales_count, COALESCE(SUM(total), 0) AS sales_total
       FROM sales
       WHERE date(created_at) = date(?)`,
      [date]
    );
    const byPayment = await all(
      `SELECT payment_method, COUNT(*) AS count, COALESCE(SUM(total), 0) AS total
       FROM sales
       WHERE date(created_at) = date(?)
       GROUP BY payment_method
       ORDER BY total DESC`,
      [date]
    );
    const sales = await all(
      `SELECT sales.*, users.name AS user_name
       FROM sales
       JOIN users ON users.id = sales.user_id
       WHERE date(sales.created_at) = date(?)
       ORDER BY sales.id DESC`,
      [date]
    );
    const closedCash = await all(
      `SELECT * FROM cash_sessions
       WHERE date(opened_at) = date(?) OR date(closed_at) = date(?)
       ORDER BY id DESC`,
      [date, date]
    );

    let totalCost = 0;
    const salesWithProfit = [];
    for (const sale of sales) {
      const saleProfit = await calculateSaleProfit(sale.id);
      totalCost += saleProfit.totalCost;
      salesWithProfit.push({
        ...sale,
        total_cost: saleProfit.totalCost,
        profit: saleProfit.profit
      });
    }
    const profitAmount = Number(summary.sales_total || 0) * (profitMargin / 100);
    const realProfit = salesWithProfit.reduce((sum, sale) => sum + Number(sale.profit || 0), 0);

    res.render('reports', {
      date,
      profitMargin,
      profitAmount,
      summary,
      byPayment,
      sales: salesWithProfit,
      closedCash,
      totalCost,
      realProfit
    });
  } catch (error) {
    next(error);
  }
});

app.get('/reports/sales/:id', requireAuth, async (req, res, next) => {
  try {
    const saleId = Number(req.params.id);
    const sale = await get(
      `SELECT sales.*, users.name AS user_name
       FROM sales
       JOIN users ON users.id = sales.user_id
       WHERE sales.id = ?`,
      [saleId]
    );

    if (!sale) {
      return res.status(404).render('error', { message: 'Venda nao encontrada.' });
    }

    const saleProfit = await calculateSaleProfit(saleId);
    const profitPercent =
      Number(sale.total || 0) > 0 ? (Number(saleProfit.profit || 0) / Number(sale.total || 0)) * 100 : 0;

    res.render('sale-report', {
      sale,
      items: saleProfit.items,
      totalCost: saleProfit.totalCost,
      profit: saleProfit.profit,
      profitPercent
    });
  } catch (error) {
    next(error);
  }
});

app.use((req, res) => {
  res.status(404).render('error', { message: 'Pagina nao encontrada.' });
});

app.use((error, req, res, next) => {
  if (error instanceof multer.MulterError || error.message === 'Envie apenas arquivo XML da NF-e ou PDF da revista.') {
    req.session.error =
      error.code === 'LIMIT_FILE_SIZE'
        ? `Arquivo muito grande. Envie um XML ou PDF de ate ${uploadLimitMb} MB.`
        : error.message;
    return res.redirect('/stock');
  }

  console.error(error);
  res.status(500).render('error', { message: 'Algo deu errado. Tente novamente.' });
});

initDatabase()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Sistema de caixa rodando em http://localhost:${PORT}`);
    });
  })
  .catch((error) => {
    console.error('Erro ao iniciar banco de dados:', error);
    process.exit(1);
  });
