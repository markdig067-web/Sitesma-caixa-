# Sistema de Caixa Simples

Aplicacao simples para controle de caixa com Node.js, Express e SQLite.

## Recursos

- Login
- Cadastro e edicao de produtos
- Controle de estoque
- Entrada manual de estoque
- Importacao de XML da NF-e para dar entrada no estoque
- Abertura e fechamento de caixa
- Registro de vendas
- Relatorio diario

## Como rodar

Instale o Node.js primeiro:

- Baixe em `https://nodejs.org`
- Durante a instalacao, deixe marcada a opcao para adicionar ao PATH
- Feche e abra o terminal novamente

Depois rode os comandos dentro desta pasta:

```bash
npm install
npm start
```

Acesse `http://localhost:3000`.

## Abrir como app no Windows

Para usar sem digitar comandos, abra o arquivo:

```txt
Abrir Sistema Caixa.bat
```

Ele verifica se o Node.js esta instalado, instala as dependencias na primeira vez e abre o sistema no navegador.

Para levar para outro notebook:

1. Instale o Node.js LTS em `https://nodejs.org`
2. Copie a pasta inteira `sistema-cixa` para o notebook
3. Abra `Abrir Sistema Caixa.bat` com dois cliques

Se quiser levar os dados atuais, copie tambem a pasta `data`, pois ela contem o banco `caixa.sqlite`.

Quando terminar de usar, feche a janela preta que ficou aberta para encerrar o sistema.

Para desenvolvimento, voce tambem pode usar:

```bash
npm run dev
```

Usuario inicial:

- Login: `admim`
- Senha: `123456`

O banco SQLite sera criado automaticamente em `data/caixa.sqlite`.

## Entrada por nota fiscal

Use o menu `Entrada estoque` e envie o arquivo XML da NF-e.

O sistema le os itens da nota e usa o campo `cProd` do XML como codigo do produto. Se o codigo ja existir em `Produtos`, ele soma a quantidade no estoque e atualiza o preco de venda com o valor unitario da nota. Se nao existir, cria um produto novo com o nome e preco de venda informados na nota.
