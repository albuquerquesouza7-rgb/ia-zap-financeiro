const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const { GoogleGenerativeAI } = require("@google/generative-ai");
const QuickChart = require('quickchart-js');
const { GoogleSpreadsheet } = require('google-spreadsheet');
const { JWT } = require('google-auth-library');
const fs = require('fs');
const http = require('http');

// --- 1. SERVIDOR PARA MANTER O BOT VIVO NA NUVEM ---
const server = http.createServer((req, res) => {
    res.writeHead(200);
    res.end('Bot Financeiro esta online e operante!');
});
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Servidor ouvindo na porta ${PORT}`));

// --- 2. CONFIGURAÇÕES (PREENCHA AQUI) ---
// Tenta pegar da nuvem (process.env) ou usa o texto fixo se for local
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'COLE_SUA_CHAVE_GEMINI_AQUI'; 
const ID_DA_PLANILHA = process.env.ID_DA_PLANILHA || 'COLE_O_ID_DA_PLANILHA_AQUI'; 

// Carrega credenciais (Funciona tanto no PC quanto na Nuvem se configurar a variável)
let credenciais;
if (process.env.GOOGLE_CREDENTIALS) {
    credenciais = JSON.parse(process.env.GOOGLE_CREDENTIALS);
} else {
    // Se estiver no PC, ele busca o arquivo
    try {
        credenciais = require('./google-credentials.json');
    } catch (e) {
        console.error("ERRO: Arquivo 'google-credentials.json' não encontrado!");
    }
}

// --- 3. CONEXÃO COM GOOGLE SHEETS & AI ---
const serviceAccountAuth = new JWT({
    email: credenciais.client_email,
    key: credenciais.private_key,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
});
const doc = new GoogleSpreadsheet(ID_DA_PLANILHA, serviceAccountAuth);
const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);

// Memória temporária para cadastro de novos usuários
const usuariosAguardandoNome = {};

// --- 4. FUNÇÕES DO SISTEMA ---

// Encontra a aba que tem o número no título (Ex: "João (5511...)")
async function buscarAbaPorNumero(numeroUsuario) {
    await doc.loadInfo();
    const sheet = doc.sheetsByIndex.find(sheet => sheet.title.includes(numeroUsuario));
    return sheet;
}

// Apaga a última linha da aba do usuário
async function apagarUltimaTransacao(numeroUsuario) {
    try {
        const sheet = await buscarAbaPorNumero(numeroUsuario);
        if (!sheet) return "sem_aba";

        const rows = await sheet.getRows();
        if (rows.length === 0) return "vazia";

        const ultimaLinha = rows[rows.length - 1];
        await ultimaLinha.delete();
        return "sucesso";
    } catch (erro) {
        console.error("Erro ao apagar:", erro);
        return "erro";
    }
}

// Salva uma nova linha
async function salvarNoGoogleSheets(numeroUsuario, dados) {
    try {
        const sheet = await buscarAbaPorNumero(numeroUsuario);
        if (!sheet) return false;

        const agora = new Date();
        await sheet.addRow({
            'Data': agora.toLocaleDateString('pt-BR'),
            'Hora': agora.toLocaleTimeString('pt-BR'),
            'Tipo': dados.tipo,
            'Categoria': dados.categoria,
            'Item': dados.item,
            'Método': dados.metodo,
            'Valor': dados.valor
        });
        return true;
    } catch (erro) {
        console.error("Erro ao salvar:", erro);
        return false;
    }
}

// Lê os dados para o gráfico
async function lerDadosPlanilha(numeroUsuario) {
    const sheet = await buscarAbaPorNumero(numeroUsuario);
    if (!sheet) return [];
    const rows = await sheet.getRows();
    return rows.map(row => ({
        tipo: row.get('Tipo'),
        valor: parseFloat(row.get('Valor')),
        categoria: row.get('Categoria')
    }));
}

// Gera imagem do gráfico
async function gerarImagemGraficoPizza(dadosCategoria) {
    const chart = new QuickChart();
    chart.setConfig({
        type: 'pie',
        data: {
            labels: Object.keys(dadosCategoria),
            datasets: [{ data: Object.values(dadosCategoria) }]
        },
        options: {
            title: { display: true, text: 'Resumo de Gastos' },
            plugins: {
                datalabels: { display: true, color: 'white', font: { weight: 'bold' } }
            }
        }
    });
    return await MessageMedia.fromUrl(chart.getUrl(), { unsafeMime: true });
}

// --- 5. INTELIGÊNCIA ARTIFICIAL (CÉREBRO) ---
const model = genAI.getGenerativeModel({ 
    model: "gemini-2.0-flash", 
    systemInstruction: `
    Você é um Assistente Financeiro Pessoal.
    Sua saída deve ser EXCLUSIVAMENTE um JSON válido. Sem Markdown.

    REGRAS DE INTERAÇÃO:
    1. SE O USUÁRIO QUISER DESFAZER UM ERRO:
       (Gatilhos: "errei", "apaga o ultimo", "cancela", "desfazer", "excluir")
       Responda: {"acao": "APAGAR_ULTIMO"}

    2. SE FOR UM GASTO OU GANHO:
       - Identifique se é "RECEITA" ou "DESPESA".
       - Extraia o Valor (numérico float).
       - Categoria (Alimentação, Transporte, Lazer, Casa, Saúde, Salário, Outros).
       - Item (Descrição curta).
       - Método (Pix, Crédito, Débito, Dinheiro).
       Responda: {"acao": "SALVAR", "tipo": "DESPESA", "valor": 50.00, "categoria": "Alimentação", "item": "Pizza", "metodo": "Crédito"}

    3. SE FOR PEDIDO DE RELATÓRIO:
       (Gatilhos: "gráfico", "resumo", "quanto gastei", "ver gastos")
       Responda: {"acao": "GERAR_GRAFICO", "texto": "Aqui está o gráfico dos seus gastos registrados nesta aba."}

    4. SE FOR OUTRA COISA:
       Responda apenas o texto normal, mas dentro de um JSON para manter o padrão (opcional, ou falhe o JSON para o código tratar como texto).
    `
});

// --- 6. CLIENTE WHATSAPP ---
const client = new Client({
    authStrategy: new LocalAuth(),
    puppeteer: {
        args: ['--no-sandbox', '--disable-setuid-sandbox'] // Necessário para rodar na Nuvem (Linux)
    }
});

client.on('qr', (qr) => qrcode.generate(qr, { small: true }));
client.on('ready', () => console.log('✅ Bot Financeiro Iniciado com Sucesso!'));

client.on('message', async msg => {
    const chat = await msg.getChat();
    if (chat.isGroup) return;

    const numeroUsuario = msg.from.replace('@c.us', '');
    console.log(`📩 Mensagem de ${numeroUsuario}: ${msg.body.substring(0, 50)}...`);

    try {
        // --- A. FLUXO DE CADASTRO (PRIMEIRA VEZ) ---
        let sheetUsuario = await buscarAbaPorNumero(numeroUsuario);
        
        // Se não tem aba e não está na lista de espera -> Começa cadastro
        if (!sheetUsuario && !usuariosAguardandoNome[numeroUsuario]) {
            usuariosAguardandoNome[numeroUsuario] = true;
            msg.reply("Olá! 👋 Sou sua IA Financeira.\nNão encontrei uma planilha sua. *Qual é o seu nome* para eu criar agora?");
            return;
        }

        // Se está na lista de espera -> Pega o nome e cria a aba
        if (usuariosAguardandoNome[numeroUsuario]) {
            const nome = msg.body.trim();
            if (msg.hasMedia) { msg.reply("Por favor, digite apenas seu nome em texto."); return; }
            
            msg.reply(`Prazer, ${nome}! 🤝 Criando sua aba na planilha...`);
            
            try {
                await doc.loadInfo();
                await doc.addSheet({
                    title: `${nome} (${numeroUsuario})`,
                    headerValues: ['Data', 'Hora', 'Tipo', 'Categoria', 'Item', 'Método', 'Valor']
                });
                delete usuariosAguardandoNome[numeroUsuario];
                msg.reply("✅ Tudo pronto! Pode mandar seus gastos (texto ou áudio).");
            } catch (err) {
                console.error(err);
                msg.reply("❌ Erro ao criar aba. Tente novamente mais tarde.");
            }
            return;
        }

        // --- B. FLUXO NORMAL (PROCESSAMENTO) ---
        let parts = [];
        
        // Processa Áudio
        if (msg.hasMedia) {
            const media = await msg.downloadMedia();
            if (media.mimetype.includes("audio")) {
                parts.push({ inlineData: { mimeType: media.mimetype, data: media.data } });
                parts.push({ text: "Analise este áudio financeiro." });
            }
        } else {
            parts.push({ text: msg.body });
        }

        // Dica de contexto para gráfico
        if (msg.body.toLowerCase().includes('gráfico') || msg.body.toLowerCase().includes('resumo')) {
             parts.push({ text: 'O usuário quer um gráfico. Gere o JSON correspondente.' });
        }

        // Chama o Gemini
        const result = await model.generateContent(parts);
        const responseText = result.response.text();

        // Tenta processar o JSON da IA
        try {
            const jsonLimpo = responseText.replace(/```json/g, '').replace(/```/g, '').trim();
            const comandoIA = JSON.parse(jsonLimpo);

            // 1. AÇÃO: SALVAR
            if (comandoIA.acao === 'SALVAR') {
                const salvou = await salvarNoGoogleSheets(numeroUsuario, comandoIA);
                if (salvou) {
                    msg.reply(`✅ *${comandoIA.tipo} Registrada!* \n💰 R$ ${comandoIA.valor}\n🏷️ ${comandoIA.categoria} (${comandoIA.item})`);
                } else {
                    msg.reply("❌ Erro ao salvar na planilha. Verifique permissões.");
                }
            }
            
            // 2. AÇÃO: DESFAZER (APAGAR)
            else if (comandoIA.acao === 'APAGAR_ULTIMO') {
                msg.reply("🗑️ Processando cancelamento...");
                const res = await apagarUltimaTransacao(numeroUsuario);
                if (res === "sucesso") msg.reply("✅ Último registro apagado!");
                else if (res === "vazia") msg.reply("⚠️ Nada para apagar.");
                else msg.reply("❌ Erro ao apagar.");
            }

            // 3. AÇÃO: GRÁFICO
            else if (comandoIA.acao === 'GERAR_GRAFICO') {
                msg.reply("📊 Analisando seus dados...");
                const linhas = await lerDadosPlanilha(numeroUsuario);
                
                // Filtra e soma despesas
                const gastos = {};
                linhas.forEach(row => {
                    if (row.tipo && row.tipo.toUpperCase().includes('DESPESA')) {
                        gastos[row.categoria] = (gastos[row.categoria] || 0) + row.valor;
                    }
                });

                if (Object.keys(gastos).length === 0) {
                    msg.reply("Você ainda não tem despesas registradas nesta aba.");
                } else {
                    const mediaImg = await gerarImagemGraficoPizza(gastos);
                    await client.sendMessage(msg.from, mediaImg, { caption: comandoIA.texto });
                }
            }

        } catch (e) {
            // Se não for JSON, responde como conversa normal
            msg.reply(responseText);
        }

    } catch (error) {
        console.error("Erro Geral:", error);
        // Silencioso para o usuário não receber spam de erro, apenas loga no console
    }
});

client.initialize();