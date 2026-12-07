// api/chat.js

const { createClient } = require('@supabase/supabase-js');
const { promptAnalise, promptRefinamento, promptPadrao, promptMemoria } = require('./lib/prompts');
const { verificarEDebitarCreditos, registrarUsoTokens } = require('./lib/creditos');
const { decidirModelo, chamarModeloIA, gerarImagemIA } = require('./lib/ai-engine');
const { buscarLeisRelevantes } = require('./lib/legal/mcp-client');

const requestCache = new Map();

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const supabaseUrl = process.env.URL_SUPABASE;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return res.status(500).json({ error: 'Configuração incompleta.' });

  const supabaseAdmin = createClient(supabaseUrl, supabaseKey);

  try {
    // 1. Autenticação
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'Acesso não autorizado.' });

    const token = authHeader.split(' ')[1];
    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token);
    const userId = user.id; 
    if (authError || !user) return res.status(401).json({ error: 'Sessão expirada.' });

    const { message, fileText, systemPrompt, mode, history, images, memory, developerModel } = req.body;

    // 2. Validação Antecipada
    const mensagemValida = typeof message === 'string' && message.trim().length > 0;
    const arquivoValido = typeof fileText === 'string' && fileText.trim().length > 0;
    const imagensValidas = Array.isArray(images) && images.length > 0;

    if (!mensagemValida && !arquivoValido && !imagensValidas) {
      return res.status(400).json({ error: 'Mensagem vazia' });
    }

    // 3. Rate Limiting
    const limitKey = userId;
    const now = Date.now();
    if (!requestCache.has(limitKey)) requestCache.set(limitKey, []);
    const timestamps = requestCache.get(limitKey).filter(t => now - t < 60000);
    if (timestamps.length >= 15) return res.status(429).json({ error: 'Aguarde um minuto.' });
    timestamps.push(now);
    requestCache.set(limitKey, timestamps);

    // 4. Verificação de Créditos
    const { profile, custoEstimado, error } = await verificarEDebitarCreditos(supabaseAdmin, userId, fileText, images);
    if (error) return res.status(403).json({ error });

    // 5. Seleção de Prompt
    let basePrompt = '';
    let modoParaRoteamento = mode || 'padrao';
    
    if (mode === 'memoria') basePrompt = promptMemoria;
    else if (mode === 'leitura') basePrompt = promptAnalise;
    else if (mode === 'refinamento') basePrompt = promptRefinamento;
    else if (mode === 'premium') basePrompt = promptAnalise; 
    else { basePrompt = promptPadrao; modoParaRoteamento = 'padrao'; }

    // 6. Roteamento de Modelo (Garantindo o Admin com fallback de email)
    const planoUsuario = profile?.plan || 'free';
    // 👇 Trava de segurança pro seu Dev Mode nunca quebrar
    const isAdmin = profile?.role === 'admin' || profile?.is_admin === true || user.email === 'jmf821507@gmail.com';
    
    const { modelo: modeloEscolhido, isForced } = decidirModelo(planoUsuario, modoParaRoteamento, developerModel, isAdmin);

    // ==========================================
    // 👇 7. INTEGRAÇÃO COM O SERVIDOR DE LEIS (RAG EM PARALELO) 👇
    // ==========================================
    const isAnalise = (modoParaRoteamento === 'leitura' || mode === 'premium');

    if (isAnalise && fileText && fileText.trim().length > 1000) {
        console.log("⚖️ Iniciando varredura cirúrgica no contrato...");
        
        try {
            const MAX_CHUNKS = 6; // Reduzido para 6 para ser mais rápido
            const CHUNK_SIZE = 3000; 
            let trechosParaBuscar = [];

            if (fileText.length <= CHUNK_SIZE) {
                trechosParaBuscar.push(fileText);
            } else {
                const step = Math.floor(fileText.length / MAX_CHUNKS);
                for (let i = 0; i < MAX_CHUNKS; i++) {
                    const start = i * step;
                    trechosParaBuscar.push(fileText.substring(start, start + CHUNK_SIZE));
                }
            }

            console.log(`🔍 Buscando leis em ${trechosParaBuscar.length} pontos em paralelo...`);

            // 👇 MÁGICA DA VELOCIDADE: Promise.all 👇
            const promessasLeis = trechosParaBuscar.map(trecho => buscarLeisRelevantes(trecho));
            const resultadosLeis = await Promise.all(promessasLeis);

            let todasAsLeis = [];
            resultadosLeis.forEach(leis => {
                if (leis && leis.length > 0) todasAsLeis = todasAsLeis.concat(leis);
            });

            // Remove leis duplicadas
            const leisUnicas = [];
            const leisVistas = new Set();
            
            todasAsLeis.forEach(lei => {
                const chave = lei.citacao || lei.norma;
                if (!leisVistas.has(chave)) {
                    leisVistas.add(chave);
                    leisUnicas.push(lei);
                }
            });

            if (leisUnicas.length > 0) {
                const textoLeis = leisUnicas.map(l => `${l.norma} - ${l.citacao}: "${l.texto}"`).join('\n\n');
                basePrompt += `\n\n⚖️ CONTEXTO JURÍDICO RELEVANTE (Use OBRIGATORIAMENTE essas leis para basear sua análise e cite os artigos):\n${textoLeis}`;
                console.log(`✅ ${leisUnicas.length} leis únicas encontradas e injetadas.`);
            } else {
                console.log("⚠️ Nenhuma lei específica encontrada.");
            }
            
        } catch (err) {
            console.error("❌ Falha ao buscar leis:", err);
        }
    }
    // ==========================================

    // 8. Montagem do Conteúdo Final
    let memoriaTexto = (memory && Array.isArray(memory) && memory.length > 0) ? "\n\nO que você já sabe sobre este usuário: " + memory.join(", ") + "." : "";
    let avisoPlano = (planoUsuario === 'free') ? "\n\nAVISO DO SISTEMA: O usuário está no plano gratuito. Se o documento for muito complexo, finalize a resposta com: '💡 Dica: Para análises mais profundas, faça upgrade para o Plano Pro.'" : "";
    const finalInstruction = (systemPrompt ? basePrompt + "\n\nPreferências do usuário: " + systemPrompt : basePrompt) + memoriaTexto + avisoPlano;

    let messages = [];
    let historyToUse = history || [];
    if (historyToUse.length > 0 && historyToUse[historyToUse.length - 1].role === 'user') historyToUse.pop();

    historyToUse.forEach(msg => {
      messages.push({ role: msg.role === 'ai' ? 'assistant' : 'user', content: msg.content });
    });

    let promptFinal = message || "Por favor, analise o conteúdo enviado.";
    if (fileText && fileText.trim().length > 0) {
      promptFinal = "O usuário enviou o(s) seguinte(s) documento(s):\n\n" + fileText.substring(0, 800000) + "\n\nInstrução do usuário: " + (message || "Analise e compare os documentos.");
    }

    let userContent = [{ type: 'text', text: promptFinal }];
    if (images && images.length > 0) {
      images.forEach(imgUrl => userContent.push({ type: 'image_url', image_url: { url: imgUrl } }));
    }

    messages.push({ role: 'user', content: userContent });

    // ==========================================
    // 👇 8.5 DETECÇÃO DE GERAÇÃO DE IMAGEM 👇
    // ==========================================
    const palavrasDeImagem = ['crie uma imagem', 'gere uma imagem', 'desenhe', 'faça uma arte', 'crie um logo', 'gere um logo', 'crie uma foto', 'gere uma foto'];
    const pedidoDeImagem = palavrasDeImagem.some(palavra => (message || '').toLowerCase().includes(palavra));

    if (pedidoDeImagem && !fileText) {
        try {
            // Verifica se o usuário pediu qualidade ou edição (para usar o modelo mais potente)
            const pedeQualidade = (message || '').toLowerCase().includes('qualidade') || (message || '').toLowerCase().includes('editar');
            const modoImagem = pedeQualidade ? 'qualidade' : 'rapido';
            
            console.log(`🎨 Pedido de imagem detectado. Modo: ${modoImagem}`);
            
            // Passa o texto como prompt para o Google
            await gerarImagemIA(message, res, modoImagem);
            return; // Finaliza a requisição aqui
        } catch (imgError) {
            console.error("❌ Falha ao gerar imagem:", imgError);
            res.end();
            return;
        }
    }
    // ==========================================

    // 9. Chamada da IA e Registro (COM OS PARÂMETROS CORRIGIDOS)
    try {
        const tokensInfo = await chamarModeloIA(modeloEscolhido, messages, finalInstruction, res);
        if (tokensInfo) {
          // 👇 ESSA É A CORREÇÃO MAIS IMPORTANTE DA AUDITORIA 👇
          await registrarUsoTokens(
              supabaseAdmin, 
              userId, 
              tokensInfo, 
              custoEstimado, 
              profile, 
              images ? images.length : 0, 
              modeloEscolhido 
          );
        }
    } catch (apiError) {
        if (isForced) {
            res.write(`\n\n<ERROR_DEV_MODE>Falha no modelo forçado (${modeloEscolhido}): ${apiError.message}</ERROR_DEV_MODE>`);
            res.end();
        } else {
            throw apiError;
        }
    }

  } catch (error) {
    console.error('Erro geral no handler:', error.message);
    if (!res.headersSent) res.status(500).json({ error: 'Erro no servidor', details: error.message });
    else res.end();
  }
};
