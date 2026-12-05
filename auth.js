// auth.js

// Este arquivo assume que 'supabase' e 'go()' já foram definidos no index.html

// ==========================================
// CONTROLE DE TELA INICIAL (O ÚNICO E VERDADEIRO)
// ==========================================
document.addEventListener('DOMContentLoaded', async () => {
    // 1. Força a tela de loading
    const loadingScreen = document.getElementById('screen-loading');
    if (loadingScreen) {
        document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
        loadingScreen.classList.add('active');
    }

    // 2. Verifica a sessão no Supabase
    const { data: { session } } = await supabase.auth.getSession();

    // 3. Decide a tela com base na sessão
    if (loadingScreen) loadingScreen.classList.remove('active');

    if (session && session.user) {
        go('dashboard');
        atualizarDadosUsuario(session.user.email);
        renderizarHistorico();
        verificarAdmin(session.user.id);
        // Se você tiver a função de carregar personalização, chame aqui também:
        if (typeof carregarPersonalizacaoDoBanco === 'function') carregarPersonalizacaoDoBanco(session.user.id);
    } else {
        go('landing');
    }
});

// ==========================================
// MONITOR DE LOGIN, SEGURANÇA E SALVAMENTO DE TOKENS
// ==========================================
supabase.auth.onAuthStateChange(async (event, session) => {
  
  // 🔐 BLOCO DE RECUPERAÇÃO DE SENHA
  if (event === "PASSWORD_RECOVERY") {
    var novaSenha = prompt("Digite a sua NOVA senha (mínimo 6 caracteres):");
    if (novaSenha && novaSenha.length >= 6) {
      const { data, error } = await supabase.auth.updateUser({ password: novaSenha });
      if (error) alert("Erro ao atualizar a senha: " + error.message);
      else { alert("✅ Sua senha foi atualizada!"); go('dashboard'); }
    } else {
      alert("A senha deve ter pelo menos 6 caracteres.");
    }
  }

  if (window.location.href.includes('error=')) return;

  // ==========================================
  // 🟢 LOGIN OU ATUALIZAÇÃO DE TOKEN
  // ==========================================
  if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
    if (session && session.user) {
      
      localStorage.setItem('contractai_user_id', session.user.id);
      atualizarDadosUsuario(session.user.email);
      renderizarHistorico();
      
      // Trava de segurança para não chutar o usuário do chat
      var telaAtual = document.querySelector('.screen.active');
      if (telaAtual && (telaAtual.id === 'screen-login' || telaAtual.id === 'screen-landing')) {
          go('dashboard'); 
      }

      // ==========================================
      // 👇 VERIFICAÇÃO DE ADMIN (DEV MODE) 👇
      // ==========================================
      try {
          const { data: profile } = await supabase.from('profiles').select('*').eq('id', session.user.id).single();
          
          const isAdmin = profile && (profile.role === 'admin' || profile.is_admin === true);

          const btnSelector = document.getElementById('btn-model-selector');
          if (btnSelector) btnSelector.style.display = isAdmin ? 'grid' : 'none';

          const btnAdminPanel = document.getElementById('btnAdminPanel');
          if (btnAdminPanel) btnAdminPanel.style.display = isAdmin ? 'flex' : 'none';

      } catch (err) {
          console.error("Erro ao verificar permissão de admin:", err);
          const btnSelector = document.getElementById('btn-model-selector');
          if (btnSelector) btnSelector.style.display = 'none'; 
      }

      // ==========================================
      // 👇 SALVAMENTO DE TOKENS (GOOGLE E NOTION) 👇
      // ==========================================
      if (event === 'SIGNED_IN') {
          let updateData = {};
          const providers = session.user.app_metadata.providers || [];
          const token = session.provider_token;

          if (token) {
              const platformMap = {
                  'google': { tokenCol: 'google_token', refreshCol: 'google_refresh_token', prefix: 'ya29.' },
                  'notion': { tokenCol: 'notion_token', refreshCol: null, prefix: '' } 
              };

              for (const [providerName, config] of Object.entries(platformMap)) {
                  if (providers.includes(providerName)) {
                      let isTokenFromThisProvider = false;
                      
                      if (providerName === 'google' && token.startsWith('ya29.')) {
                          isTokenFromThisProvider = true;
                      } else if (providerName === 'notion' && !token.startsWith('ya29.')) {
                          isTokenFromThisProvider = true;
                      } else if (providerName !== 'google' && providerName !== 'notion') {
                          isTokenFromThisProvider = true; 
                      }

                      if (isTokenFromThisProvider) {
                          updateData[config.tokenCol] = token;
                          if (config.refreshCol && session.provider_refresh_token) {
                              updateData[config.refreshCol] = session.provider_refresh_token;
                          }
                      }
                  }
              }
          }

          if (Object.keys(updateData).length > 0) {
              try {
                  const { error } = await supabase.from('profiles').update(updateData).eq('id', session.user.id);
                  if (error) console.error("❌ Erro ao salvar token no banco:", error);
                  else console.log("✅ Tokens salvos com sucesso na tabela profiles!", updateData);
              } catch (err) {
                  console.error("❌ Erro de conexão ao salvar token:", err);
              }
          }
      }
    }
  } 
  
  // ==========================================
  // 🔴 LOGOUT
  // ==========================================
  else if (event === 'SIGNED_OUT') {
    localStorage.removeItem('contractai_user_id');
    atualizarDadosUsuario(null);
    go('landing'); 
  }
});
// ==========================================
// FUNÇÕES DE INTEGRAÇÃO (Notion e Drive)
// ==========================================
async function conectarNotion() {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session) {
      const { error } = await supabase.auth.linkIdentity({
        provider: 'notion',
        options: { redirectTo: window.location.origin + '/?notion=connected' }
      });
      if (error) throw error;
    } else {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'notion',
        options: { redirectTo: window.location.origin + '/?notion=connected' }
      });
      if (error) throw error;
    }
  } catch (error) {
    console.error("Erro ao conectar Notion:", error.message);
    alert("Erro ao conectar com o Notion: " + error.message);
  }
}

async function exportarParaNotion(botao) {
    const msgElement = botao.closest('.msg.ai');
    if (!msgElement) return alert("Erro interno.");

    let textoIA = msgElement.innerText.replace(/📋 Copiar/g, "").replace(/📄 Editar e Baixar PDF/g, "").replace(/📝 Editar e Baixar Word/g, "").replace(/📊 Exportar para Planilha/g, "").replace(/📓 Enviar p\/ Notion/g, "").replace(/✅ Enviado!/g, "").trim();
    const parentId = prompt("Cole o ID da página do Notion:");
    if (!parentId) return;

    botao.innerHTML = '⏳ Enviando...';
    botao.disabled = true;

    try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) throw new Error("Você precisa estar logado.");

        const res = await fetch(`https://uzmmoypdllnoawunmnxg.supabase.co/functions/v1/notion-save-page`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: "Análise Macrus", content: textoIA, parentId: parentId.trim() })
        });
        
        const data = await res.json();
        if (res.ok && data.url) {
            botao.innerHTML = '✅ Enviado!';
            window.open(data.url, '_blank');
        } else { throw new Error(data.error); }
    } catch (e) { 
        alert("❌ Erro: " + e.message);
        botao.innerHTML = '📓 Enviar p/ Notion';
        botao.disabled = false;
    }
}

async function conectarDrive() {
    try {
        const { data: { session } } = await supabase.auth.getSession();
        const options = {
            scopes: 'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/spreadsheets',
            queryParams: { access_type: 'offline', prompt: 'consent' },
            redirectTo: window.location.origin + '/#settings-plugins'
        };

        let result = session ? await supabase.auth.linkIdentity({ provider: 'google', options }) : await supabase.auth.signInWithOAuth({ provider: 'google', options });

        if (result.error) {
            if (result.error.message.includes('already linked')) {
                alert("✅ Sua conta do Google já está conectada!");
                return;
            }
            throw result.error;
        }
    } catch (error) {
        alert("Erro ao conectar Google: " + error.message);
    }
}

// ==========================================
// MONITOR DE LOGIN E SALVAMENTO DE TOKENS (Final do arquivo)
// ==========================================
supabase.auth.onAuthStateChange(async (event, session) => {
    if (window.location.href.includes('error=')) return;

    if (event === 'SIGNED_IN' && session) {
        const { user } = session;
        let updateData = {};
        const providers = session.user.app_metadata.providers || [];
        const token = session.provider_token;

        if (token) {
            const platformMap = {
                'google': { tokenCol: 'google_token', refreshCol: 'google_refresh_token', prefix: 'ya29.' },
                'notion': { tokenCol: 'notion_token', refreshCol: null, prefix: '' } 
            };

            for (const [providerName, config] of Object.entries(platformMap)) {
                if (providers.includes(providerName)) {
                    let isTokenFromThisProvider = false;
                    if (providerName === 'google' && token.startsWith('ya29.')) isTokenFromThisProvider = true;
                    else if (providerName === 'notion' && !token.startsWith('ya29.')) isTokenFromThisProvider = true;
                    else if (providerName !== 'google' && providerName !== 'notion') isTokenFromThisProvider = true; 

                    if (isTokenFromThisProvider) {
                        updateData[config.tokenCol] = token;
                        if (config.refreshCol && session.provider_refresh_token) {
                            updateData[config.refreshCol] = session.provider_refresh_token;
                        }
                    }
                }
            }
        }

        if (Object.keys(updateData).length > 0) {
            const { error } = await supabase.from('profiles').update(updateData).eq('id', user.id);
            if (error) console.error("❌ Erro ao salvar token:", error);
            else console.log("✅ Tokens salvos!");
        }
    }
});
