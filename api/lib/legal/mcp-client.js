// api/lib/legal/mcp-client.js
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");


// O leis-mcp: buscar_texto SEM norma busca só nas normas em cache local do
// servidor (vazio no Railway). Com norma, baixa sob demanda. Por isso
// detectamos os temas do contrato e buscamos termo curto dentro da norma certa.
const TEMAS_LEGAIS = [
    { norma: 'Lei 8.906/1994', consultas: ['honorários advocatícios', 'incompatibilidade'], sinais: ['oab', 'advogado', 'honorários', 'advocacia'] },
    { norma: 'CLT', consultas: ['relação de emprego', 'nulos de pleno direito', 'empregador'], sinais: ['pejotiza', 'pessoa jurídica', 'prestador de serviço', 'subordina', 'jornada', 'horas extras', 'férias', 'fgts', 'employment', 'employee', 'non-compete', 'empleo', 'trabajador', 'no competencia'] },
    { norma: 'CDC', consultas: ['cláusulas abusivas', 'práticas abusivas'], sinais: ['consumidor', 'fornecedor', 'consumer', 'consumidor final'] },
    { norma: 'LGPD', consultas: ['dados pessoais sensíveis', 'transferência internacional de dados', 'segurança e sigilo'], sinais: ['dados pessoais', 'lgpd', 'controlador', 'data protection', 'personal data', 'gdpr', 'protección de datos', 'datos personales'] },
    { norma: 'Lei 13.786/2018', consultas: ['distrato', 'resolução do contrato'], sinais: ['distrato', 'incorporação imobiliária', 'unidade autônoma', 'compra e venda de imóvel'] },
    { norma: 'Lei 8.245/91', consultas: ['locação de imóvel urbano', 'despejo'], sinais: ['locação', 'locador', 'locatário', 'aluguel'], excluir: ['compra e venda'] },
    { norma: 'Lei 14.133/2021', consultas: ['licitação', 'contratação direta'], sinais: ['licitação', 'pregão', 'administração pública', 'edital'] },
    { norma: 'código civil', consultas: ['cláusula penal', 'resolução por inadimplemento'], sinais: ['multa', 'rescisão', 'cláusula penal', 'inadimplemento', 'vigência', 'renovação automática', 'termination', 'penalty', 'rescisión', 'cláusula penal'] },
];
function temasDoContrato(texto) {
    const t = String(texto || '').toLowerCase();
    const achados = TEMAS_LEGAIS.filter(function(tema){
        if (tema.excluir && tema.excluir.some(function(s){ return t.includes(s); })) return false;
        return tema.sinais.some(function(s){ return t.includes(s); });
    });
    return (achados.length ? achados : [TEMAS_LEGAIS[TEMAS_LEGAIS.length - 1]]).slice(0, 4);
}
// Idioma/jurisdição: fontes do Railway são só BR; contrato EN/ES sem lei
// brasileira aplicável não deve receber fonte BR como se fosse do país dele.
function detectarIdioma(texto) {
    const t = ' ' + String(texto || '').toLowerCase() + ' ';
    const en = [' the ', ' and ', ' agreement ', ' party ', ' shall ', ' termination '].filter(function(w){ return t.includes(w); }).length;
    const es = [' el ', ' la ', ' contrato ', ' parte ', ' rescisión ', ' cláusula '].filter(function(w){ return t.includes(w); }).length;
    const pt = [' o ', ' a ', ' contrato ', ' parte ', ' rescisão ', ' cláusula '].filter(function(w){ return t.includes(w); }).length;
    if (en >= 3 && en > pt) return 'en';
    if (es >= 3 && es > pt && t.includes('rescisión')) return 'es';
    return 'pt';
}
async function buscarLeisRelevantes(textoContrato) {
    const MCP_URL = process.env.LEIS_MCP_URL;
    const MCP_API_KEY = process.env.LEIS_API_KEY;

    if (!MCP_URL || !MCP_API_KEY) {
        console.warn("⚠️ Chaves do MCP de Leis não configuradas.");
        return [];
    }

    // Cria o transporte HTTP com a URL e a chave de segurança (Bearer Token)
    const transport = new StreamableHTTPClientTransport(
        new URL(MCP_URL),
        {
            requestInit: {
                headers: {
                    'Authorization': `Bearer ${MCP_API_KEY}`
                }
            }
        }
    );

    // Cria o cliente MCP
    const client = new Client(
        { name: "macrus-backend", version: "1.0.0" },
        { capabilities: {} }
    );

    try {
        // Conecta (faz o handshake initialize)
        await client.connect(transport);
        
        const idioma = detectarIdioma(textoContrato);
        const temas = temasDoContrato(textoContrato);
        console.log('⚖️ MCP leis: idioma=' + idioma + ' temas=' + temas.map(function(t){ return t.norma; }).join(','));
        const todas = [];
        // Consultas em paralelo com teto de tempo: RAG lento não pode
        // segurar a resposta nem estourar o tempo da função.
        const chamadas = [];
        for (const tema of temas) {
            for (const consulta of (tema.consultas || [tema.consulta])) {
                chamadas.push(
                    Promise.race([
                        client.callTool({ name: "buscar_texto", arguments: { consulta: consulta, norma: tema.norma, limite: 2 } }),
                        new Promise(function(_, reject){ setTimeout(function(){ reject(new Error('timeout MCP')); }, 8000); })
                    ]).then(function(result){ return normalizarResultado(result); })
                      .catch(function(e){ console.error('❌ MCP leis ' + tema.norma + ':', e.message); return []; })
                );
            }
        }
        const resultados = await Promise.all(chamadas);
        resultados.forEach(function(r){ todas.push.apply(todas, r); });
        console.log('⚖️ MCP leis total normalizados=' + todas.length);
        await client.close();
        return todas;
    } catch (error) {
        console.error("❌ Erro ao buscar leis no MCP via SDK:", error.message);
        return [];
    }
}

// O SDK MCP devolve result.content como [{type:'text', text:'...'}] (e às
// vezes structuredContent). O chat espera objetos {norma, citacao, texto, link}.
// Sem esta normalização, tudo virava "undefined" no prompt da IA.
function linkOficial(url) {
    return (typeof url === 'string' && /^https:\/\/([a-z0-9-]+\.)*(planalto\.gov\.br|normas\.leg\.br|senado\.leg\.br|camara\.leg\.br)\//i.test(url)) ? url : null;
}
function normalizarItem(item) {
    if (!item) return null;
    if (typeof item === 'string') {
        const texto = item.trim();
        return texto ? { texto } : null;
    }
    if (typeof item === 'object') {
        const texto = item.texto || item.text || item.trecho || item.conteudo || item.content || '';
        if (typeof texto === 'string' && texto.trim().startsWith('{') || typeof texto === 'string' && texto.trim().startsWith('[')) {
            try { return normalizarResultado(JSON.parse(texto)); } catch (e) { /* texto puro */ }
        }
        if (item.type === 'text' && typeof item.text === 'string') {
            return normalizarItem(item.text);
        }
        if (item.norma && typeof item.norma === 'object' && Array.isArray(item.ocorrencias)) {
            const titulo = item.norma.titulo || item.norma.nome || null;
            const fonte = item.norma.fonte || item.norma.link || null;
            return item.ocorrencias.map(function(oc){
                return {
                    norma: titulo,
                    citacao: oc.artigo ? ('Art. ' + oc.artigo) : null,
                    texto: String(oc.trecho || '').trim(),
                    link: linkOficial(fonte)
                };
            }).filter(function(x){ return x.texto || x.norma; });
        }
        const norma = (typeof item.norma === 'string' ? item.norma : null) || item.lei || item.titulo || item.title || null;
        const citacao = item.citacao || item.artigo || item.article || null;
        const linkBruto = item.link || item.url || item.fonte || null;
        const link = (typeof linkBruto === 'string' && /^https:\/\/([a-z0-9-]+\.)*(planalto\.gov\.br|normas\.leg\.br|senado\.leg\.br|camara\.leg\.br)\//i.test(linkBruto)) ? linkBruto : null;
        const textoFinal = typeof texto === 'string' ? texto.trim() : '';
        if (!textoFinal && !norma) {
            // Objeto embrulho (ex.: {resultados:[...]}): procura listas dentro dele.
            for (const chave of Object.keys(item)) {
                if (Array.isArray(item[chave]) && item[chave].length > 0) {
                    const dentro = normalizarResultado(item[chave]);
                    if (dentro.length > 0) return dentro;
                }
            }
            return null;
        }
        return { norma, citacao, texto: textoFinal, link };
    }
    return null;
}

function normalizarResultado(result) {
    if (!result) return [];
    let itens = [];
    if (Array.isArray(result)) itens = result;
    else if (Array.isArray(result.content)) itens = result.content;
    else if (result.structuredContent) itens = Array.isArray(result.structuredContent) ? result.structuredContent : [result.structuredContent];
    else itens = [result];

    const saida = [];
    itens.forEach(function(item){
        const normalizado = normalizarItem(item);
        if (Array.isArray(normalizado)) saida.push.apply(saida, normalizado);
        else if (normalizado) saida.push(normalizado);
    });
    return saida;
}

module.exports = { buscarLeisRelevantes, normalizarResultado };
