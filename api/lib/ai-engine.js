// api/lib/ai-engine.js

const MODEL_MATRIX = {
  free: {
    padrao: 'gemini-3.8-flash',
    leitura: 'meta-llama/llama-3.3-70b-instruct:free', 
    refinamento: 'gemini-3.8-flash', // Trocado para economizar
    premium: 'gemini-3.8-flash' 
  },
  essencial: {
    padrao: 'gemini-3.8-flash',
    leitura: 'deepseek/deepseek-chat', 
    refinamento: 'gemini-3.8-flash', // Trocado de gpt-4o-mini para economizar
    premium: 'gemini-3.8-pro' 
  },
  profissional: {
    padrao: 'gemini-3.8-flash',
    leitura: 'anthropic/claude-3.5-sonnet', 
    refinamento: 'gemini-3.8-flash', // Trocado de sonnet para economizar
    premium: 'anthropic/claude-3-opus' 
  }
};

const ALLOWED_DEV_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.8-pro',
  'deepseek/deepseek-chat',
  'openai/gpt-4o-mini',
  'anthropic/claude-3.5-sonnet',
  'anthropic/claude-3-opus',
  'meta-llama/llama-3.3-70b-instruct:free'
];

function decidirModelo(planoUsuario, modoSelecionado, developerModel, isAdmin) {
  // 1. Se for admin e enviou um modelo válido, força o modelo
  if (isAdmin && developerModel && ALLOWED_DEV_MODELS.includes(developerModel)) {
    console.log(`[DEV MODE] Admin forçou o modelo: ${developerModel}`);
    return { modelo: developerModel, isForced: true };
  }

  // 2. Roteamento automático
  const plano = planoUsuario || 'free';
  const mapaDoPlano = MODEL_MATRIX[plano] || MODEL_MATRIX.free;
  const modosValidos = ['padrao', 'leitura', 'refinamento', 'premium', 'memoria'];
  const modo = modosValidos.includes(modoSelecionado) ? modoSelecionado : 'padrao';

  const modeloEscolhido = (modo === 'memoria') ? mapaDoPlano.padrao : (mapaDoPlano[modo] || mapaDoPlano.padrao);
  console.log(`[Router] Plano: ${plano} | Modo: ${modo} | Modelo: ${modeloEscolhido}`);
  
  return { modelo: modeloEscolhido, isForced: false };
}

// ==========================================
// 🔌 CONEXÃO COM AS IAs (Com Fallback)
// ==========================================
async function executarStream(modelo, messages, systemInstruction, res) {
  const isGoogleDirect = !modelo.includes('/');
  
  const url = isGoogleDirect 
    ? `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:streamGenerateContent?alt=sse&key=${process.env.GOOGLE_API_KEY}`
    : 'https://openrouter.ai/api/v1/chat/completions';

  const headers = isGoogleDirect
    ? { 'Content-Type': 'application/json' }
    : {
        'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://macrus.app',
        'X-Title': 'Macrus'
      };

  let body;
  if (isGoogleDirect) {
    let contentsArray = [];
    messages.forEach(msg => {
      if (msg.role === 'system') return; 
      let parts = [];
      if (typeof msg.content === 'string') parts.push({ text: msg.content });
      else if (Array.isArray(msg.content)) {
        msg.content.forEach(c => {
          if (c.type === 'text') parts.push({ text: c.text });
          if (c.type === 'image_url') {
            const match = c.image_url.url.match(/^data:(image\/[a-zA-Z]*);base64,(.*)$/);
            if (match) parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
          }
        });
      }
      contentsArray.push({ role: msg.role === 'assistant' ? 'model' : 'user', parts });
    });
    body = JSON.stringify({ systemInstruction: { parts: [{ text: systemInstruction }] }, contents: contentsArray, generationConfig: { temperature: 0.5 } });
  } else {
    body = JSON.stringify({
      model: modelo,
      messages: [{ role: 'system', content: systemInstruction }, ...messages],
      stream: true,
      temperature: 0.5,
      stream_options: { include_usage: true }
    });
  }

  const response = await fetch(url, { method: 'POST', headers, body });

  if (!response.ok) {
    const errorData = await response.json();
    throw new Error(JSON.stringify(errorData));
  }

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
          if (isGoogleDirect) {
            const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
            if (text) res.write(text);
            if (data.usageMetadata) tokensInfo = { prompt: data.usageMetadata.promptTokenCount || 0, output: data.usageMetadata.candidatesTokenCount || 0 };
          } else {
            const text = data.choices?.[0]?.delta?.content;
            if (text) res.write(text);
            if (data.usage) tokensInfo = { prompt: data.usage.prompt_tokens || 0, output: data.usage.completion_tokens || 0 };
          }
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
    // Tenta o modelo principal
    return await executarStream(modelo, messages, systemInstruction, res);
  } catch (error) {
    console.error(`[Erro API] Falha no modelo principal (${modelo}):`, error.message);
    
    // Se já começou a enviar dados para o navegador, não podemos fazer fallback
    if (res.headersSent) {
      throw error;
    }

    // Se o modelo principal não for o Flash, tenta o Flash como plano B
    const fallbackModel = 'gemini-3.8-flash';
    if (modelo !== fallbackModel) {
      console.log(`[Fallback] Tentando modelo de reserva: ${fallbackModel}`);
      try {
        return await executarStream(fallbackModel, messages, systemInstruction, res);
      } catch (fallbackError) {
        console.error(`[Erro Fallback] O modelo reserva também falhou:`, fallbackError.message);
        throw new Error("Todos os modelos de IA estão indisponíveis no momento. Tente novamente mais tarde.");
      }
    }
    
    throw error;
  }
}

// ==========================================
// 🎨 GERAÇÃO DE IMAGENS (Google Imagen)
// ==========================================
async function gerarImagemIA(prompt, res, modoImagem = 'rapido') {
    // Se o modo for 'qualidade', tenta o Google Imagen (se tiver acesso)
    if (modoImagem === 'qualidade') {
        try {
            const apiKey = process.env.GOOGLE_API_KEY;
            const url = `https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-001:predict?key=${apiKey}`;
            
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    instances: [{ prompt: prompt }],
                    parameters: { sampleCount: 1 }
                })
            });

            if (!response.ok) throw new Error(await response.text());

            const data = await response.json();
            const base64Image = data.predictions[0].bytesBase64Encoded;
            const mimeType = data.predictions[0].mimeType || 'image/png';

            res.write(`<IMAGE_GENERATED>data:${mimeType};base64,${base64Image}</IMAGE_GENERATED>`);
            res.write(`\n\nAqui está a imagem em alta qualidade! 🎨`);
            res.end();
            return { prompt: prompt.length, output: 0 };
        } catch (error) {
            console.error("❌ Falha no Google Imagen, usando Pollinations como fallback:", error.message);
            // Cai para o Pollinations abaixo
        }
    }

    // Modo rápido (ou fallback) - Pollinations AI
    try {
        const promptEncoded = encodeURIComponent(prompt);
        // Força 1K para rascunho rápido
        const url = `https://image.pollinations.ai/prompt/${promptEncoded}?width=1024&height=1024&nologo=true`;
        
        res.write(`<IMAGE_GENERATED>${url}</IMAGE_GENERATED>`);
        res.write(`\n\nAqui está o rascunho rápido! 🎨 (Gerado por Pollinations AI)`);
        
        res.end();
        return { prompt: prompt.length, output: 0 };
    } catch (error) {
        console.error("Erro ao gerar imagem:", error);
        throw error;
    }
}

module.exports = { decidirModelo, chamarModeloIA, gerarImagemIA };
