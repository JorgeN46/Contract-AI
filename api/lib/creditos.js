// api/lib/creditos.js

async function verificarEDebitarCreditos(supabaseAdmin, userId, fileText, images) {
  if (!userId) return { profile: null, custoEstimado: 1, error: "Usuário não logado." };

  try {
    let { data: profile, error } = await supabaseAdmin.from('profiles').select('*').eq('id', userId).maybeSingle();
    if (error || !profile) {
      return { profile: null, custoEstimado: 1, error: "Perfil não encontrado." };
    }

    let custoEstimado = 1;
    if (images && images.length > 0) custoEstimado += (images.length * 5);
    if (fileText && fileText.trim().length > 0) custoEstimado += Math.max(2, Math.ceil(fileText.length / 4000));

    custoEstimado = Math.ceil(custoEstimado * 1.1); 

    const { data: rpcResult, error: rpcError } = await supabaseAdmin.rpc('debitar_creditos_seguro', {
        p_user_id: userId,
        p_custo: custoEstimado
    });

    if (rpcError) {
        return { profile: null, custoEstimado: 0, error: `Créditos insuficientes. Esta operação precisa de ${custoEstimado} créditos.` };
    }

    profile.credits = rpcResult[0].novo_saldo;
    return { profile, custoEstimado, error: null };

  } catch (err) {
    console.error("Falha na checagem de créditos:", err.message);
    return { profile: null, custoEstimado: 1, error: "Erro interno no servidor." };
  }
}

async function registrarUsoTokens(supabaseAdmin, userId, tokensInfo, custoEstimado, profile, imagesCount = 0, modeloUsado = '') {
  if (!tokensInfo || !userId || !supabaseAdmin || !profile) return;

  try {
    const tokensTotais = tokensInfo.prompt + tokensInfo.output;
    let custoBase = Math.max(1, Math.ceil(tokensTotais / 1000)); 

    // ==========================================
    // 👇 MULTIPLICADORES POR MODELO 👇
    // ==========================================
    let multiplicador = 1;
    
    if (modeloUsado.includes('claude-opus')) {
        multiplicador = 8; // Opus é caríssimo, precisa cobrar mais
    } else if (modeloUsado.includes('glm-5.3') || modeloUsado.includes('kimi')) {
        multiplicador = 4; // Modelos Jurídicos Premium
    } else if (modeloUsado.includes('sonnet') || modeloUsado.includes('gpt-4o')) {
        multiplicador = 5; 
    } else if (modeloUsado.includes('deepseek') || modeloUsado.includes('gemini-3.8-pro')) {
        multiplicador = 3; 
    }
    // Gemini Flash e Llama ficam com multiplicador 1x (Econômicos)

    let custoRealTokens = custoBase * multiplicador;
    let custoRealImagens = imagesCount * 5;
    let custoRealTotal = custoRealTokens + custoRealImagens;

    const diferenca = custoEstimado - custoRealTotal;
    let novoSaldo = profile.credits;

    if (diferenca > 0) {
      novoSaldo = profile.credits + diferenca;
    } else if (diferenca < 0) {
      novoSaldo = Math.max(0, profile.credits + diferenca); 
    }

    if (diferenca !== 0) {
      await supabaseAdmin.from('profiles').update({ credits: novoSaldo }).eq('id', userId);
    }

    await supabaseAdmin.from('credit_history').insert({
      user_id: userId,
      action: imagesCount > 0 ? 'Análise com Imagem' : (custoRealTotal > 10 ? 'Análise Pesada' : 'Conversa Padrão'),
      tokens_in: tokensInfo.prompt,
      tokens_out: tokensInfo.output,
      cost_credits: custoRealTotal
    });

    console.log(`[Créditos] Modelo: ${modeloUsado} | Mult: ${multiplicador}x | Gasto: ${custoRealTotal} | Saldo final: ${novoSaldo}`);

  } catch (err) {
    console.error("Erro ao registrar uso de tokens:", err);
  }
}

module.exports = { verificarEDebitarCreditos, registrarUsoTokens };
