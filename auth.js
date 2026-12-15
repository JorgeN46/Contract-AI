// ==========================================
// 1. FUNÇÕES AUXILIARES (Globais)
// ==========================================
async function verificarAdmin(userId) {
    try {
        const { data: profile } = await supabase.from('profiles').select('role, is_admin').eq('id', userId).single();
        const isAdmin = profile && (profile.role === 'admin' || profile.is_admin === true);

        const btnSelector = document.getElementById('btn-model-selector');
        // Painel de modelos livre para todos os usuários logados (a lista de
        // modelos de cada um segue o plano, e o servidor confere a escolha).
        if (btnSelector) btnSelector.style.display = 'grid';

        const btnAdminPanel = document.getElementById('btnAdminPanel');
        if (btnAdminPanel) btnAdminPanel.style.display = isAdmin ? 'flex' : 'none';
        if (typeof atualizarBotaoModelo === 'function') atualizarBotaoModelo();
        if (typeof carregarDadosPlano === 'function') carregarDadosPlano();

    } catch (err) {
        console.error("Erro ao verificar permissão de admin:", err);
        // Mesmo se a consulta do perfil falhar, o seletor de modelos é livre;
        // só o painel admin fica escondido.
        const btnSelector = document.getElementById('btn-model-selector');
        if (btnSelector) btnSelector.style.display = 'grid';
        const btnAdminPanel = document.getElementById('btnAdminPanel');
        if (btnAdminPanel) btnAdminPanel.style.display = 'none';
    }
}

// ==========================================
// 2. CONTROLE DE TELA INICIAL
// ==========================================
document.addEventListener('DOMContentLoaded', async () => {
    const loadingScreen = document.getElementById('screen-loading');
    if (loadingScreen) {
        document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
        loadingScreen.classList.add('active');
    }

    const { data: { session } } = await supabase.auth.getSession();

    if (loadingScreen) loadingScreen.classList.remove('active');

    if (session && session.user) {
        go('dashboard');
        atualizarDadosUsuario(session.user.email);
        renderizarHistorico();
        verificarAdmin(session.user.id); // Agora funciona, pois está no escopo global
        if (typeof carregarPersonalizacaoDoBanco === 'function') carregarPersonalizacaoDoBanco(session.user.id);
    } else {
        go('landing');
    }
});

// ==========================================
// 3. MONITOR DE LOGIN E TOKENS
// ==========================================
supabase.auth.onAuthStateChange(async (event, session) => {
  // 🔐 RECUPERAÇÃO DE SENHA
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
  // 🟢 LOGIN / TOKEN
  // ==========================================
  if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
    if (session && session.user) {
      
      localStorage.setItem('contractai_user_id', session.user.id);
      atualizarDadosUsuario(session.user.email);
      renderizarHistorico();
      
      var telaAtual = document.querySelector('.screen.active');
      if (telaAtual && (telaAtual.id === 'screen-login' || telaAtual.id === 'screen-landing')) {
          go('dashboard'); 
      }

      // 👇 Verifica Admin (chama a função global)
      await verificarAdmin(session.user.id);

      // ==========================================
      // 👇 SALVAMENTO DE TOKENS (GOOGLE E NOTION)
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
                  else console.log("✅ Tokens salvos com sucesso!");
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
