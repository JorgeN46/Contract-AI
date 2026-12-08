// api/lib/ai-engine.js

const MODEL_MATRIX = {
  free: {
    padrao: 'google/gemini-3.8-flash', // Conversa leve (via OpenRouter)
    leitura: 'meta-llama/llama-3.3-70b-instruct:free', // Leitura gratuita
    refinamento: 'google/gemini-3.8-flash',
    premium: 'google/gemini-3.8-flash' 
  },
  essencial: {
    padrao: 'google/gemini-3.8-flash',
    leitura: 'deepseek/deepseek-v4.1-flash-1017', // Leitura pesada e baratíssima [citation:13]
    refinamento: 'google/gemini-3.8-flash',
    premium: 'z-ai/glm-5.3-flashx-legal' // Análise Jurídica especializada [citation:3]
  },
  profissional: {
    padrao: 'google/gemini-3.8-flash',
    leitura: 'deepseek/deepseek-v4.1-flash-1017', 
    refinamento: 'google/gemini-3.8-flash',
    premium: 'anthropic/claude-opus-5-5', // Raciocínio complexo [citation:6]
    juridico: 'z-ai/glm-5.3-flashx-legal', // Especialista [citation:3]
    segunda_opiniao: 'moonshotai/kimi-k3.1-pro' // Verificação [citation:7]
  }
};

const ALLOWED_DEV_MODELS = [
  'google/gemini-3.8-flash',
  'deepseek/deepseek-v4.1-flash-1017',
  'z-ai/glm-5.3-flashx-legal',
  'anthropic/claude-opus-5-5',
  'moonshotai/kimi-k3.1-pro',
  'meta-llama/llama-3.3-70b-instruct:free'
];

function decidirModelo(planoUsuario, modoSelecionado, developerModel, isAdmin) {
  if (isAdmin && developerModel && ALLOWED_DEV_MODELS.includes(developerModel)) {
    return { modelo: developerModel, isForced: true };
  }

  const plano = planoUsuario || 'free';
  const mapaDoPlano = MODEL_MATRIX[plano] || MODEL_MATRIX.free;
  const modosValidos = ['padrao', 'leitura', 'refinamento', 'premium', 'memoria', 'juridico', 'segunda_opiniao'];
  const modo = modosValidos.includes(modoSelecionado) ? modoSelecionado : 'padrao';

  const modeloEscolhido = (modo === 'memoria') ? mapaDoPlano.padrao : (mapaDoPlano[modo] || mapaDoPlano.padrao);
  return { modelo: modeloEscolhido, isForced: false };
}

// A função de stream (chamarModeloIA) continua a mesma, pois a OpenRouter usa o formato OpenAI.
async function executarStream(modelo, messages, systemInstruction, res) {
  const url = 'https://openrouter.ai/api/v1/chat/completions';
  const headers = {
    'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': 'https://macrus.app',
    'X-Title': 'Macrus'
  };

  const body = JSON.stringify({
    model: modelo,
    messages: [{ role: 'system', content: systemInstruction }, ...messages],
    stream: true,
    temperature: 0.5,
    stream_options: { include_usage: true }
  });

  const response = await fetch(url, { method: 'POST', headers, body });
  if (!response.ok) throw new Error(JSON.stringify(await response.json()));

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Transfer-Encoding', 'chunked');
  res.write(`<MODEL_USED>${modelo}</MODEL_USED>`);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let tokensInfo = null;
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();

    for (const line of lines) {
      if (line.startsWith('data: ')) {
        const dataStr = line.replace('data: ', '').trim();
        if (dataStr === '[DONE]') continue;
        try {
          const data = JSON.parse(dataStr);
          const text = data.choices?.[0]?.delta?.content;
          if (text) res.write(text);
          if (data.usage) tokensInfo = { prompt: data.usage.prompt_tokens || 0, output: data.usage.completion_tokens || 0 };
        } catch (e) {}
      }
    }
  }

  if (tokensInfo) res.write(`\n\n<TOKENS_INFO>${JSON.stringify(tokensInfo)}</TOKENS_INFO>`);
  res.end();
  return tokensInfo;
}

async function chamarModeloIA(modelo, messages, systemInstruction, res) {
  try {
    return await executarStream(modelo, messages, systemInstruction, res);
  } catch (error) {
    console.error(`[Erro API] Falha no modelo principal (${modelo}):`, error.message);
    if (res.headersSent) throw error;

    // Fallback seguro: se o modelo principal falhar, usa o Gemini Flash via OpenRouter
    const fallbackModel = 'google/gemini-3.8-flash';
    if (modelo !== fallbackModel) {
      console.log(`[Fallback] Tentando modelo de reserva: ${fallbackModel}`);
      try {
        return await executarStream(fallbackModel, messages, systemInstruction, res);
      } catch (fallbackError) {
        throw new Error("Todos os modelos de IA estão indisponíveis no momento.");
      }
    }
    throw error;
  }
}

// ==========================================
// 👇 NOVA FUNÇÃO: GERAÇÃO DE IMAGEM VIA OPENROUTER 👇
// ==========================================
async function gerarImagemIA(promptTexto, res, modo = 'rapido') {
    // Usamos a API dedicada de imagens da OpenRouter
    const url = 'https://openrouter.ai/api/v1/images/generations';
    
    // Modelo Seedream 4.5: excelente qualidade e preço fixo (~$0.04/imagem) [citation:9]
    const model = 'bytedance-seed/seedream-4.5'; 
    
    // Ajusta a quantidade de imagens (1 ou 2) baseada no modo
    const numImages = modo === 'qualidade' ? 2 : 1; 

    const promptMelhorado = `Gere uma imagem de alta qualidade, estilo profissional. Descrição: ${promptTexto}`;

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
                'Content-Type': 'application/json',
                'HTTP-Referer': 'https://macrus.app',
                'X-Title': 'Macrus'
            },
            body: JSON.stringify({
                model: model,
                prompt: promptMelhorado,
                n: numImages,
                size: "1024x1024" // Tamanho padrão seguro
            })
        });

        if (!response.ok) {
            const errData = await response.json();
            throw new Error(errData.error?.message || "Erro na API de imagem da OpenRouter");
        }

        const data = await response.json();
        
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Transfer-Encoding', 'chunked');

        // A OpenRouter retorna uma URL para a imagem gerada (ou base64, dependendo do modelo)
        if (data.data && data.data.length > 0) {
            const imagemUrl = data.data[0].url || data.data[0].b64_json;
            
            // Se for b64_json, transformamos em Data URL
            const urlFinal = imagemUrl.startsWith('http') ? imagemUrl : `data:image/png;base64,${imagemUrl}`;
            
            res.write(`<MODEL_USED>${model}</MODEL_USED>`);
            res.write(`Aqui está a imagem gerada com base no seu pedido:\n\n<IMAGE_GENERATED>${urlFinal}</IMAGE_GENERATED>`);
        } else {
            res.write("Não foi possível gerar a imagem. Tente descrever melhor o que deseja.");
        }
        
        res.end();

    } catch (error) {
        console.error("Erro na geração de imagem:", error);
        res.write(`\n\n<ERROR_DEV_MODE>Falha ao gerar imagem: ${error.message}</ERROR_DEV_MODE>`);
        res.end();
    }
}

module.exports = { decidirModelo, chamarModeloIA, gerarImagemIA };
