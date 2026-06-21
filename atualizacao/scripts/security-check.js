const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const rootDir = path.join(__dirname, '..');
const dataDir = path.join(rootDir, 'data');
const reportDir = path.join(dataDir, 'security-reports');
const reportPath = path.join(reportDir, `${new Date().toISOString().slice(0, 10)}.txt`);

const checks = [];

function addCheck(name, ok, details = '', critical = true) {
  checks.push({ name, ok, details, critical });
}

function readText(relativePath) {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

function commandExists(command, args = ['--version']) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    encoding: 'utf8',
    shell: true
  });
  return result.status === 0;
}

function runCommand(command, args) {
  return spawnSync(command, args, {
    cwd: rootDir,
    encoding: 'utf8',
    shell: true
  });
}

function commandOutput(result) {
  const output = `${result.stdout || ''}${result.stderr || ''}`.replace(/^undefined\s*/i, '').trim();
  return output && output !== 'undefined'
    ? output
    : 'Comando nao retornou detalhes. Verifique internet/permissoes se necessario.';
}

function checkFileContains(relativePath, patterns) {
  const text = readText(relativePath);
  return patterns.every((pattern) => text.includes(pattern));
}

fs.mkdirSync(reportDir, { recursive: true });

addCheck('Arquivo package-lock.json existe', fs.existsSync(path.join(rootDir, 'package-lock.json')));
addCheck('Banco de dados existe', fs.existsSync(path.join(dataDir, 'caixa.sqlite')));
addCheck('.gitignore protege dados locais', checkFileContains('.gitignore', ['data/', 'node_modules/']));

const serverText = readText('src/server.js');
addCheck('Cookie de sessao httpOnly', serverText.includes('httpOnly: true'));
addCheck('Cookie de sessao sameSite', serverText.includes("sameSite: 'lax'"));
addCheck('Protecao CSRF ativa', serverText.includes('csrfToken') && serverText.includes("req.method === 'POST'"));
addCheck('Limite de login ativo', serverText.includes('loginAttempts'));
addCheck('Express x-powered-by desativado', serverText.includes("app.disable('x-powered-by')"));
addCheck('Upload limitado a XML', serverText.includes('Envie apenas arquivo XML da NF-e.'));
addCheck('XML bloqueia DOCTYPE/ENTITY', serverText.includes('<!DOCTYPE|<!ENTITY'));
addCheck('Formulario limitado a 100kb', serverText.includes("limit: '100kb'"));
addCheck('Headers de seguranca configurados', ['X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy'].every((header) => serverText.includes(header)));

const databaseText = readText('src/db/database.js');
addCheck('Usuarios possuem papel/role', databaseText.includes('role TEXT NOT NULL'));
addCheck('Admin inicial usa variavel ADMIN_PASSWORD', databaseText.includes('process.env.ADMIN_PASSWORD'));

addCheck(
  'SESSION_SECRET configurado no ambiente atual',
  Boolean(process.env.SESSION_SECRET),
  'Recomendado configurar antes de usar em producao.',
  false
);
addCheck(
  'ADMIN_PASSWORD configurado no ambiente atual',
  Boolean(process.env.ADMIN_PASSWORD),
  'Recomendado configurar antes de criar uma instalacao nova.',
  false
);

const checkTargets = ['src/server.js', 'src/db/database.js', 'src/middleware/auth.js', 'public/js/sales.js'];
for (const target of checkTargets) {
  const result = runCommand('node', ['--check', target]);
  addCheck(`Sintaxe OK: ${target}`, result.status === 0, (result.stderr || result.stdout || '').trim());
}

if (commandExists('npm.cmd', ['--version'])) {
  const audit = runCommand('npm.cmd', ['audit', '--omit=dev', '--audit-level=high']);
  addCheck(
    'npm audit sem vulnerabilidade alta/critica',
    audit.status === 0,
    commandOutput(audit).slice(0, 1200),
    false
  );
} else {
  addCheck('npm.cmd disponivel para auditoria', false, 'Nao encontrei npm.cmd no ambiente.', false);
}

const failed = checks.filter((check) => !check.ok && check.critical);
const warnings = checks.filter((check) => !check.ok && !check.critical);
const lines = [
  `Relatorio de seguranca - ${new Date().toLocaleString('pt-BR')}`,
  `Projeto: ${rootDir}`,
  '',
  ...checks.map((check) => {
    const status = check.ok ? '[OK]' : check.critical ? '[AJUSTAR]' : '[AVISO]';
    return `${status} ${check.name}${check.details ? `\n  ${check.details}` : ''}`;
  }),
  '',
  `Resumo: ${checks.length - failed.length - warnings.length}/${checks.length} checks OK, ${warnings.length} aviso(s), ${failed.length} ajuste(s) critico(s)`
];

fs.writeFileSync(reportPath, `${lines.join('\n')}\n`, 'utf8');
console.log(lines.join('\n'));

process.exit(failed.length ? 1 : 0);
