// api/lib/ai-engine.js

// ==========================================
// 🗺️ MATRIZ DE MODELOS POR PLANO
// ==========================================
const MODEL_MATRIX = {
  free: {
    padrao: 'google/gemini-3.8-flash',
    leitura: 'meta-llama/llama-3.3-70b-instruct:free',
    refinamento: 'google/gemini-3.8-flash',
    premium: 'google/gemini-3.8-flash' 
  },
  essencial: {
    padrao: 'google/gemini-3.8-flash',
    leitura: 'deepseek/deepseek-v4.1-flash-1017',
    refinamento: 'google/gemini-3.8-flash',
    premium: 'z-ai/glm-5.3-flashx-legal' 
  },
  profissional: {
    padrao: 'google/gemini-3.8-flash',
    leitura: 'deepseek/deepseek-v4.1-flash-1017', 
    refinamento: 'google/gemini-3.8-flash',
    premium: 'anthropic/claude-opus-5.5', 
    juridico: 'z-ai/glm-5.3-flashx-legal',
    segunda_opiniao: 'moonshotai/kimi-k3.1-pro'
  }
};

const ALLOWED_DEV_MODELS = [
  'google/gemini-3.8-flash',
  'deepseek/deepseek-v4.1-flash-1017',
  'z-ai/glm-5.3-flashx-legal',
  'anthropic/claude-opus-5.5', 
  'moonshotai/kimi-k3.1-pro',
  'meta-llama/llama-3.3-70b-instruct:free',
  'openai/gpt-4o-mini' 
];

// Painel de modelos livre para todos os usuários: cada plano pode escolher
// manualmente entre os modelos da sua lista (a mesma que a tela mostra).
// Modelo fora da lista do plano é ignorado e cai no roteador automático.
const ALLOWED_MODELS_BY_PLAN = {
  free: [
    'google/gemini-3.8-flash',
    'meta-llama/llama-3.3-70b-instruct:free'
  ],
  essencial: [
    'google/gemini-3.8-flash',
    'deepseek/deepseek-v4.1-flash-1017',
    'z-ai/glm-5.3-flashx-legal'
  ],
  profissional: [
    'google/gemini-3.8-flash',
    'deepseek/deepseek-v4.1-flash-1017',
    'z-ai/glm-5.3-flashx-legal',
    'anthropic/claude-opus-5.5'
  ]
};

function decidirModelo(planoUsuario, modoSelecionado, developerModel, isAdmin) {
  const plano = planoUsuario || 'free';

  if (developerModel) {
    const permitidos = isAdmin
      ? ALLOWED_DEV_MODELS
      : (ALLOWED_MODELS_BY_PLAN[plano] || ALLOWED_MODELS_BY_PLAN.free);
    if (permitidos.includes(developerModel)) {
      return { modelo: developerModel, isForced: true };
    }
  }

  const mapaDoPlano = MODEL_MATRIX[plano] || MODEL_MATRIX.free;
  const modosValidos = ['padrao', 'leitura', 'refinamento', 'premium', 'memoria', 'juridico', 'segunda_opiniao'];
  const modo = modosValidos.includes(modoSelecionado) ? modoSelecionado : 'padrao';

  const modeloEscolhido = (modo === 'memoria') ? mapaDoPlano.padrao : (mapaDoPlano[modo] || mapaDoPlano.padrao);
  return { modelo: modeloEscolhido, isForced: false };
}

// ==========================================
// 🔌 CONEXÃO COM A OPENROUTER (TEXTO + IMAGENS)
// ==========================================
async function executarStream(modelo, messages, systemInstruction, res, fontesConsultadas) {
  const ehGoogle = modelo && modelo.startsWith('google/'); const url = ehGoogle ? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions' : 'https://openrouter.ai/api/v1/chat/completions';
  const headers = {
    'Authorization': `Bearer ${ehGoogle ? process.env.GOOGLE_API_KEY : process.env.OPENROUTER_API_KEY}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': 'https://macrus.app',
    'X-Title': 'Macrus'
  };

  // A OpenRouter aceita o formato padrão da OpenAI. 
  // Se 'messages' contiver imagens (array de objetos), ela processa nativamente.
  const body = JSON.stringify({
    model: ehGoogle ? modelo.replace('google/','') : modelo,
    messages: [{ role: 'system', content: systemInstruction }, ...messages],
    stream: true,
    max_tokens: 12000,
    temperature: 0.5,
    ...(ehGoogle ? {} : { stream_options: { include_usage: true } })
  });

  const response = await fetch(url, { method: 'POST', headers, body });
  
  if (!response.ok) {
    const errorData = await response.json();
    throw new Error(errorData.error?.message || JSON.stringify(errorData));
  }

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Transfer-Encoding', 'chunked');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let tokensInfo = null;
  let buffer = '';
  let textoAcumulado = '';
  let finishReason = null;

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
          if (text) { textoAcumulado += text; res.write(text); }
          if (data.choices?.[0]?.finish_reason) finishReason = data.choices[0].finish_reason;
          
          // Captura o uso de tokens no último chunk
          if (data.usage) {
            tokensInfo = { 
                prompt: data.usage.prompt_tokens || 0, 
                output: data.usage.completion_tokens || 0 
            };
          }
        } catch (e) {
          console.warn("Erro ao processar chunk SSE:", e);
        }
      }
    }
  }

  // Anti-truncamento: se cortou por limite, continua de onde parou (1 vez).
  if (finishReason === 'length' && textoAcumulado) {
    console.log('✂️ Resposta truncada por limite; pedindo continuação.');
    const contMessages = [...messages,
      { role: 'assistant', content: textoAcumulado },
      { role: 'user', content: 'Continue exatamente de onde parou, sem repetir nada do que já foi escrito, até concluir todas as seções e o aviso legal.' }];
    const contBody = JSON.stringify({ model: ehGoogle ? modelo.replace('google/','') : modelo, messages: [{ role: 'system', content: systemInstruction }, ...contMessages], stream: true, max_tokens: 8000, temperature: 0.5, ...(ehGoogle ? {} : { stream_options: { include_usage: true } }) });
    try {
      const contResp = await fetch(url, { method: 'POST', headers, body: contBody });
      if (contResp.ok) {
        const contReader = contResp.body.getReader();
        let contBuffer = '';
        while (true) {
          const { done, value } = await contReader.read();
          if (done) break;
          contBuffer += decoder.decode(value, { stream: true });
          const contLines = contBuffer.split('\n');
          contBuffer = contLines.pop();
          for (const line of contLines) {
            if (!line.startsWith('data: ')) continue;
            const dataStr = line.replace('data: ', '').trim();
            if (dataStr === '[DONE]') continue;
            try {
              const data = JSON.parse(dataStr);
              const text = data.choices?.[0]?.delta?.content;
              if (text) res.write(text);
              if (data.usage && tokensInfo) tokensInfo.output += data.usage.completion_tokens || 0;
            } catch (e) { /* chunk parcial */ }
          }
        }
      }
    } catch (e) { console.error('Falha na continuação:', e.message); }
  }

  if (Array.isArray(fontesConsultadas) && fontesConsultadas.length > 0) {
    res.write(`\n\n<FONTES_CONSULTADAS>${JSON.stringify(fontesConsultadas)}</FONTES_CONSULTADAS>`);
  }
  res.end();
  return tokensInfo;
}

async function chamarModeloIA(modelo, messages, systemInstruction, res, fontesConsultadas) {
  try {
    return await executarStream(modelo, messages, systemInstruction, res, fontesConsultadas);
  } catch (error) {
    console.error(`[Erro API] Falha no modelo principal (${modelo}):`, error.message);
    
    // Se a resposta já começou a ser enviada para o navegador, não podemos fazer fallback
    if (res.headersSent) throw error;

    // Fallback seguro: se o modelo principal falhar antes de enviar dados, usa o Gemini Flash
    const fallbackModel = 'google/gemini-3.8-flash';
    if (modelo !== fallbackModel) {
      console.log(`[Fallback] Tentando modelo de reserva: ${fallbackModel}`);
      try {
        return await executarStream(fallbackModel, messages, systemInstruction, res, fontesConsultadas);
      } catch (fallbackError) {
        console.error(`[Erro Fallback] O modelo reserva também falhou:`, fallbackError.message);
        throw new Error("Todos os modelos de IA estão indisponíveis no momento. Tente novamente mais tarde.");
      }
    }
    throw error;
  }
}

// ==========================================
// 🎨 GERAÇÃO DE IMAGEM VIA OPENROUTER
// ==========================================
async function gerarImagemIA(promptTexto, res, modo = 'rapido') {
    const url = 'https://openrouter.ai/api/v1/images/generations';
    const model = 'bytedance-seed/seedream-4.5'; 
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
                size: "1024x1024"
            })
        });

        if (!response.ok) {
            const errData = await response.json();
            throw new Error(errData.error?.message || "Erro na API de imagem da OpenRouter");
        }

        const data = await response.json();
        
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Transfer-Encoding', 'chunked');

        if (data.data && data.data.length > 0) {
            const imagemUrl = data.data[0].url || data.data[0].b64_json;
            const urlFinal = imagemUrl.startsWith('http') ? imagemUrl : `data:image/png;base64,${imagemUrl}`;
            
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
