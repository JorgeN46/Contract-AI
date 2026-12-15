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
// 4. LOGIN / CRIAR CONTA COM E-MAIL E SENHA
// Abas Entrar | Criar conta, olho mostrar/ocultar, checklist de requisitos
// (só em Criar conta) e contagem de tentativas vinda do servidor
// (POST /api/login), com Cloudflare Turnstile após o primeiro erro.
// ==========================================
window.modoLoginAtual = 'entrar';
var macrusLoginEmAndamento = false;
var macrusCaptchaExigido = false;
var macrusCaptchaToken = null;
var macrusCaptchaWidgetId = null;
var macrusTurnstileSiteKey = null;
var macrusTurnstileScriptPromise = null;
var macrusCaptchaMontagemPromise = null;

function requisitosSenha(senha) {
    return {
        tamanho: senha.length >= 8,
        maiuscula: /[A-Z]/.test(senha),
        minuscula: /[a-z]/.test(senha),
        numero: /[0-9]/.test(senha),
        especial: /[^A-Za-z0-9]/.test(senha)
    };
}

function senhaCumpreRequisitos(senha) {
    var r = requisitosSenha(senha);
    return r.tamanho && r.maiuscula && r.minuscula && r.numero && r.especial;
}

function atualizarChecklistSenha() {
    var campoSenha = document.getElementById('loginSenha');
    var senha = campoSenha ? campoSenha.value : '';
    var r = requisitosSenha(senha);
    document.querySelectorAll('#senhaRequisitos [data-req]').forEach(function (el) {
        el.classList.toggle('cumprido', !!r[el.getAttribute('data-req')]);
    });
    atualizarBotaoLogin();
}

function atualizarBotaoLogin() {
    var btnLogin = document.getElementById('btnLogin');
    if (!btnLogin || macrusLoginEmAndamento) return;
    btnLogin.textContent = window.modoLoginAtual === 'criar' ? 'Criar conta' : 'Entrar';
    if (window.modoLoginAtual === 'criar') {
        var campoSenha = document.getElementById('loginSenha');
        btnLogin.disabled = !senhaCumpreRequisitos(campoSenha ? campoSenha.value : '');
    } else {
        btnLogin.disabled = false;
    }
}

function trocarAbaLogin(modo) {
    window.modoLoginAtual = modo === 'criar' ? 'criar' : 'entrar';
    var criando = window.modoLoginAtual === 'criar';
    var abaEntrar = document.getElementById('abaEntrar');
    var abaCriar = document.getElementById('abaCriar');
    if (abaEntrar) { abaEntrar.classList.toggle('ativa', !criando); abaEntrar.setAttribute('aria-selected', String(!criando)); }
    if (abaCriar) { abaCriar.classList.toggle('ativa', criando); abaCriar.setAttribute('aria-selected', String(criando)); }
    var requisitos = document.getElementById('senhaRequisitos');
    if (requisitos) requisitos.hidden = !criando;
    var esqueci = document.getElementById('linhaEsqueciSenha');
    if (esqueci) esqueci.style.display = criando ? 'none' : 'flex';
    var campoSenha = document.getElementById('loginSenha');
    if (campoSenha) {
        campoSenha.placeholder = criando ? 'Crie sua senha' : 'Sua senha';
        campoSenha.setAttribute('autocomplete', criando ? 'new-password' : 'current-password');
    }
    mostrarFeedbackLogin('', 'info');
    atualizarChecklistSenha();
}

function alternarMostrarSenha() {
    var campoSenha = document.getElementById('loginSenha');
    var btnOlho = document.getElementById('btnOlhoSenha');
    if (!campoSenha) return;
    var mostrar = campoSenha.type === 'password';
    campoSenha.type = mostrar ? 'text' : 'password';
    var aberto = document.getElementById('iconeOlhoAberto');
    var fechado = document.getElementById('iconeOlhoFechado');
    if (aberto) aberto.style.display = mostrar ? 'none' : '';
    if (fechado) fechado.style.display = mostrar ? '' : 'none';
    if (btnOlho) {
        btnOlho.setAttribute('aria-label', mostrar ? 'Ocultar senha' : 'Mostrar senha');
        btnOlho.setAttribute('aria-pressed', String(mostrar));
    }
}

function ocultarSenha() {
    var campoSenha = document.getElementById('loginSenha');
    if (campoSenha && campoSenha.type === 'text') alternarMostrarSenha();
}

function mostrarFeedbackLogin(mensagem, tipo) {
    var feedback = document.getElementById('loginFeedback');
    if (feedback) {
        feedback.textContent = mensagem;
        feedback.style.color = tipo === 'erro' ? '#fca5a5' : (tipo === 'sucesso' ? '#86efac' : 'rgba(255,255,255,.7)');
    }
}

async function carregarSiteKeyTurnstile() {
    if (macrusTurnstileSiteKey) return macrusTurnstileSiteKey;
    try {
        var resposta = await fetch('/api/login-config');
        var dados = await resposta.json();
        macrusTurnstileSiteKey = dados.turnstileSiteKey || null;
    } catch (e) {
        macrusTurnstileSiteKey = null;
    }
    return macrusTurnstileSiteKey;
}

function carregarScriptTurnstile() {
    if (window.turnstile && typeof window.turnstile.render === 'function') {
        return Promise.resolve();
    }
    if (macrusTurnstileScriptPromise) return macrusTurnstileScriptPromise;
    macrusTurnstileScriptPromise = new Promise(function (resolve, reject) {
        var script = document.createElement('script');
        var concluido = false;
        var temporizador = setTimeout(function () {
            if (concluido) return;
            concluido = true;
            macrusTurnstileScriptPromise = null;
            if (script.parentNode) script.parentNode.removeChild(script);
            reject(new Error('turnstile'));
        }, 10000);
        // O Turnstile só está pronto quando chama este callback; o onload
        // do script sozinho não garante que window.turnstile.render exista.
        window.macrusTurnstilePronto = function () {
            if (concluido) return;
            concluido = true;
            clearTimeout(temporizador);
            resolve();
        };
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=macrusTurnstilePronto&render=explicit';
        script.async = true;
        script.onerror = function () {
            if (concluido) return;
            concluido = true;
            clearTimeout(temporizador);
            macrusTurnstileScriptPromise = null;
            if (script.parentNode) script.parentNode.removeChild(script);
            reject(new Error('turnstile'));
        };
        document.head.appendChild(script);
    });
    return macrusTurnstileScriptPromise;
}

async function mostrarCaptcha() {
    macrusCaptchaExigido = true;
    var area = document.getElementById('loginCaptcha');
    if (area) area.hidden = false;
    if (macrusCaptchaMontagemPromise) return macrusCaptchaMontagemPromise;
    var montagem = (async function () {
        var siteKey = await carregarSiteKeyTurnstile();
        if (!siteKey) {
            mostrarFeedbackLogin('Verificação de segurança indisponível no momento. Tente novamente em instantes.', 'erro');
            return false;
        }
        try {
            await carregarScriptTurnstile();
            if (!window.turnstile || typeof window.turnstile.render !== 'function') {
                throw new Error('turnstile');
            }
            if (macrusCaptchaWidgetId === null) {
                var falhouNaMontagem = false;
                var widgetId = window.turnstile.render('turnstileWidget', {
                    sitekey: siteKey,
                    theme: 'dark',
                    callback: function (token) { macrusCaptchaToken = token; },
                    'expired-callback': function () { macrusCaptchaToken = null; },
                    'error-callback': function () {
                        falhouNaMontagem = true;
                        macrusCaptchaToken = null;
                        var idComErro = macrusCaptchaWidgetId;
                        macrusCaptchaWidgetId = null;
                        try {
                            if (idComErro !== null && typeof window.turnstile.remove === 'function') {
                                window.turnstile.remove(idComErro);
                            }
                        } catch (e) { /* widget já removido */ }
                        mostrarFeedbackLogin('Verificação de segurança indisponível no momento. Tente novamente em instantes.', 'erro');
                    }
                });
                if (widgetId === undefined || widgetId === null) throw new Error('turnstile');
                if (falhouNaMontagem) {
                    try {
                        if (typeof window.turnstile.remove === 'function') window.turnstile.remove(widgetId);
                    } catch (e) { /* widget já removido */ }
                    macrusCaptchaWidgetId = null;
                    macrusCaptchaToken = null;
                    return false;
                }
                macrusCaptchaWidgetId = widgetId;
            } else {
                window.turnstile.reset(macrusCaptchaWidgetId);
                macrusCaptchaToken = null;
            }
            return true;
        } catch (e) {
            macrusCaptchaWidgetId = null;
            macrusCaptchaToken = null;
            mostrarFeedbackLogin('Verificação de segurança indisponível no momento. Tente novamente em instantes.', 'erro');
            return false;
        }
    })();
    macrusCaptchaMontagemPromise = montagem;
    try {
        return await montagem;
    } finally {
        if (macrusCaptchaMontagemPromise === montagem) macrusCaptchaMontagemPromise = null;
    }
}

async function submitLogin(event) {
    if (event) event.preventDefault();
    if (macrusLoginEmAndamento) return;

    var modo = window.modoLoginAtual === 'criar' ? 'criar' : 'entrar';
    var campoEmail = document.getElementById('loginEmail');
    var campoSenha = document.getElementById('loginSenha');
    var btnLogin = document.getElementById('btnLogin');
    var email = campoEmail ? campoEmail.value.trim() : '';
    var senha = campoSenha ? campoSenha.value : '';

    if (!/^\S+@\S+\.\S+$/.test(email)) {
        mostrarFeedbackLogin('Digite um e-mail válido para continuar.', 'erro');
        if (campoEmail) campoEmail.focus();
        return;
    }
    if (!senha) {
        mostrarFeedbackLogin('Digite sua senha para continuar.', 'erro');
        if (campoSenha) campoSenha.focus();
        return;
    }
    // Só em Criar conta: a senha só vai ao servidor com os 5 requisitos
    if (modo === 'criar' && !senhaCumpreRequisitos(senha)) {
        atualizarChecklistSenha();
        return;
    }
    if (macrusCaptchaExigido && !macrusCaptchaToken) {
        if (macrusCaptchaWidgetId === null) {
            // Widget não montou (ou falhou): tentar montar de novo neste
            // clique, em vez de deixar a caixa vazia sem saída.
            var captchaMontouAgora = await mostrarCaptcha();
            if (captchaMontouAgora) {
                mostrarFeedbackLogin('Complete a verificação de segurança para continuar.', 'erro');
            }
            return;
        }
        mostrarFeedbackLogin('Complete a verificação de segurança para continuar.', 'erro');
        return;
    }

    ocultarSenha();
    macrusLoginEmAndamento = true;
    if (btnLogin) { btnLogin.disabled = true; btnLogin.textContent = 'Aguarde...'; }
    mostrarFeedbackLogin('', 'info');

    try {
        var resposta = await fetch('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ modo: modo, email: email, password: senha, captchaToken: macrusCaptchaToken })
        });
        var dados = {};
        try { dados = await resposta.json(); } catch (e) { dados = {}; }
        macrusCaptchaToken = null;

        if (resposta.ok && dados.ok) {
            if (campoSenha) campoSenha.value = '';
            if (dados.sessao) {
                await supabase.auth.setSession({
                    access_token: dados.sessao.access_token,
                    refresh_token: dados.sessao.refresh_token
                });
                mostrarFeedbackLogin(modo === 'criar' ? 'Conta criada. Bem-vindo ao Macrus!' : 'Login realizado. Bem-vindo ao Macrus!', 'sucesso');
                go('dashboard');
            } else {
                mostrarFeedbackLogin('Verifique seu e-mail para confirmar a conta e depois tente entrar. Confira também a pasta de spam.', 'info');
                trocarAbaLogin('entrar');
            }
            return;
        }

        var captchaMontou = true;
        if (dados.captchaExigido) captchaMontou = await mostrarCaptcha();

        if (dados.bloqueado) {
            mostrarFeedbackLogin('Você excedeu o limite de tentativas. Volte em 1 hora.', 'erro');
            if (btnLogin) btnLogin.disabled = true;
            return;
        }
        if (dados.erro === 'credencial' && typeof dados.tentativasRestantes === 'number') {
            // Só a contagem vinda do servidor, sem mensagem genérica de erro
            mostrarFeedbackLogin(
                dados.tentativasRestantes === 1
                    ? 'Você tem 1 tentativa restante.'
                    : 'Você tem ' + dados.tentativasRestantes + ' tentativas restantes.',
                'erro'
            );
            return;
        }
        if (dados.erro === 'confirmar_email') {
            mostrarFeedbackLogin('Confirme seu e-mail pelo link que enviamos e depois tente entrar.', 'info');
            return;
        }
        if (dados.erro === 'senha_fraca') {
            mostrarFeedbackLogin('Sua senha ainda não cumpre todos os requisitos.', 'erro');
            atualizarChecklistSenha();
            return;
        }
        if (dados.erro === 'captcha') {
            // Se a montagem falhou, manter o aviso de indisponibilidade.
            if (captchaMontou) {
                mostrarFeedbackLogin('Complete a verificação de segurança para continuar.', 'erro');
            }
            return;
        }
        mostrarFeedbackLogin('Não foi possível continuar agora. Verifique sua conexão e tente novamente.', 'erro');
    } catch (err) {
        console.error('Erro de conexão no login:', err && err.message ? err.message : err);
        mostrarFeedbackLogin('Não foi possível continuar agora. Verifique sua conexão e tente novamente.', 'erro');
    } finally {
        macrusLoginEmAndamento = false;
        var bloqueado = btnLogin && btnLogin.disabled && document.getElementById('loginFeedback')
            && document.getElementById('loginFeedback').textContent.indexOf('excedeu o limite') !== -1;
        if (!bloqueado) atualizarBotaoLogin();
        else if (btnLogin) btnLogin.textContent = modo === 'criar' ? 'Criar conta' : 'Entrar';
    }
}

// Checklist ao digitar e Enter para enviar (não há <form> na tela)
document.addEventListener('input', function (event) {
    if (event.target && event.target.id === 'loginSenha') atualizarChecklistSenha();
});
document.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter') return;
    var id = event.target && event.target.id;
    if (id === 'loginEmail' || id === 'loginSenha') submitLogin(event);
});
document.addEventListener('DOMContentLoaded', function () {
    trocarAbaLogin('entrar');
});
