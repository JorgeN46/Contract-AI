// ==========================================
// POST /api/login — login/cadastro por e-mail e senha com contagem no servidor
//
// O navegador não fala direto com o Supabase Auth para senha: ele chama este
// endpoint, que conta as falhas na tabela login_attempts (par e-mail+IP,
// janela de 1 hora), exige Cloudflare Turnstile após a primeira falha e só então chama
// o Supabase Auth. A contagem exibida na tela vem daqui, não do navegador.
//
// Variáveis de ambiente (Vercel):
//   URL_SUPABASE, SUPABASE_SERVICE_ROLE_KEY (já usadas pelas outras APIs)
//   SUPABASE_ANON_KEY   (chave pública do projeto, para chamar o Auth)
//   TURNSTILE_SECRET     (segredo do Cloudflare Turnstile — nunca no chat/código)
//   TURNSTILE_SITEKEY    (chave pública, entregue por /api/login-config)
//
// Senha nunca é registrada em log nem armazenada. E-mail é guardado só como
// HMAC, nunca em texto puro na tabela de tentativas.
// ==========================================

const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');

// Sequência aprovada no design: após cada erro a tela mostra 5, 4, 3, 2, 1
// tentativas restantes e, na falha seguinte, o bloqueio por 1 hora.
const RESTANTES_INICIAL = 5;
const MAX_FALHAS = RESTANTES_INICIAL + 1; // 6ª falha seguida = bloqueio
const JANELA_MS = 60 * 60 * 1000;
const TETO_FALHAS_POR_IP = 30; // contra teste em massa de vários e-mails

function hashEmail(email) {
  const segredo = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  return crypto.createHmac('sha256', segredo).update(email).digest('hex');
}

function ipDaRequisicao(req) {
  const encaminhado = req.headers['x-forwarded-for'];
  if (encaminhado) return String(encaminhado).split(',')[0].trim();
  return req.headers['x-real-ip'] || 'desconhecido';
}

function senhaAtendeRequisitos(senha) {
  return typeof senha === 'string'
    && senha.length >= 8
    && /[A-Z]/.test(senha)
    && /[a-z]/.test(senha)
    && /[0-9]/.test(senha)
    && /[^A-Za-z0-9]/.test(senha);
}

function restantesAposFalhas(falhas) {
  return Math.max(0, RESTANTES_INICIAL - (falhas - 1));
}

async function verificarTurnstile(token, ip) {
  const segredo = process.env.TURNSTILE_SECRET;
  if (!segredo || !token) return false;
  try {
    const corpo = new URLSearchParams({ secret: segredo, response: token, remoteip: ip });
    const resposta = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: corpo.toString(),
    });
    const dados = await resposta.json();
    return dados.success === true;
  } catch (err) {
    console.error('Erro ao verificar Cloudflare Turnstile:', err && err.message);
    return false;
  }
}

async function chamarSupabaseAuth(modo, email, senha, captchaToken, origem) {
  const urlBase = process.env.URL_SUPABASE;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const rota = modo === 'criar'
    ? '/auth/v1/signup' + (origem ? '?redirect_to=' + encodeURIComponent(origem) : '')
    : '/auth/v1/token?grant_type=password';
  const corpo = { email, password: senha };
  // Criar conta: token nao foi verificado aqui, repassa ao Supabase conferir.
  // Entrar: token ja verificado neste servidor, nao repassar (uso unico).
  if (modo === 'criar' && captchaToken) corpo.gotrue_meta_security = { captcha_token: captchaToken };
  const resposta = await fetch(urlBase + rota, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: anonKey,
      Authorization: 'Bearer ' + anonKey,
    },
    body: JSON.stringify(corpo),
  });
  let dados = null;
  try { dados = await resposta.json(); } catch (e) { dados = null; }
  return { status: resposta.status, dados };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });

  const { modo, email: emailBruto, password: senha, captchaToken } = req.body || {};
  const email = typeof emailBruto === 'string' ? emailBruto.trim().toLowerCase() : '';

  if (modo !== 'entrar' && modo !== 'criar') return res.status(400).json({ erro: 'modo' });
  if (!/^\S+@\S+\.\S+$/.test(email) || typeof senha !== 'string' || !senha) {
    return res.status(400).json({ erro: 'dados' });
  }
  // Requisitos só na criação; login de conta antiga nunca é bloqueado por eles
  if (modo === 'criar' && !senhaAtendeRequisitos(senha)) {
    return res.status(422).json({ erro: 'senha_fraca' });
  }
  if (!process.env.URL_SUPABASE || !process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.SUPABASE_ANON_KEY) {
    console.error('Login: variáveis de ambiente do Supabase ausentes');
    return res.status(503).json({ erro: 'indisponivel' });
  }

  const ip = ipDaRequisicao(req);
  const emailHash = hashEmail(email);
  const desde = new Date(Date.now() - JANELA_MS).toISOString();
  const supabaseAdmin = createClient(process.env.URL_SUPABASE, process.env.SUPABASE_SERVICE_ROLE_KEY);

  async function contarFalhas(filtro) {
    let consulta = supabaseAdmin
      .from('login_attempts')
      .select('attempted_at', { count: 'exact' })
      .eq('success', false)
      .gte('attempted_at', desde)
      .order('attempted_at', { ascending: true });
    if (filtro.par) consulta = consulta.eq('email_hash', emailHash).eq('ip_address', ip);
    if (filtro.ip) consulta = consulta.eq('ip_address', ip);
    const { data, count, error } = await consulta;
    if (error) throw error;
    return { total: count || 0, maisAntiga: data && data[0] ? data[0].attempted_at : null };
  }

  try {
    const falhasPar = await contarFalhas({ par: true });
    const falhasIp = await contarFalhas({ ip: true });

    if (falhasPar.total >= MAX_FALHAS || falhasIp.total >= TETO_FALHAS_POR_IP) {
      const base = falhasPar.maisAntiga ? new Date(falhasPar.maisAntiga).getTime() : Date.now();
      return res.status(429).json({
        erro: 'bloqueado',
        bloqueado: true,
        tentativasRestantes: 0,
        captchaExigido: true,
        tentarNovamenteEm: new Date(base + JANELA_MS).toISOString(),
      });
    }

    // Ordem pedida por Atonio: criar conta vai direto ao Supabase; captcha so no entrar apos erro.
    const captchaExigido = modo !== 'criar' && falhasPar.total >= 1;
    if (captchaExigido) {
      const captchaOk = await verificarTurnstile(captchaToken, ip);
      if (!captchaOk) {
        return res.status(403).json({
          erro: 'captcha',
          captchaExigido: true,
          tentativasRestantes: restantesAposFalhas(Math.max(1, falhasPar.total)),
        });
      }
    }

    // Registra a tentativa antes de conferir a senha (falha provisória) e
    // reconta: chamadas paralelas não furam o limite.
    const { data: registro, error: erroRegistro } = await supabaseAdmin
      .from('login_attempts')
      .insert({ email_hash: emailHash, ip_address: ip, success: false })
      .select('id')
      .single();
    if (erroRegistro) throw erroRegistro;

    const falhasDepois = await contarFalhas({ par: true });
    if (falhasDepois.total > MAX_FALHAS) {
      await supabaseAdmin.from('login_attempts').delete().eq('id', registro.id);
      return res.status(429).json({
        erro: 'bloqueado', bloqueado: true, tentativasRestantes: 0, captchaExigido: true,
      });
    }

    const origem = req.headers.origin || 'https://macrus.app';
    const { status, dados } = await chamarSupabaseAuth(modo, email, senha, captchaToken, origem);
    const codigoErro = (dados && (dados.error_code || dados.code)) || '';
    const mensagemErro = ((dados && (dados.msg || dados.message || dados.error_description)) || '').toLowerCase();

    // Captcha exigido pelo próprio Supabase não é erro de senha: desfaz o registro
    if (codigoErro === 'captcha_failed' || mensagemErro.includes('captcha')) {
      await supabaseAdmin.from('login_attempts').delete().eq('id', registro.id);
      return res.status(403).json({
        erro: 'captcha',
        captchaExigido: true,
        detalhe: (codigoErro + ' ' + mensagemErro).trim().slice(0, 200),
        tentativasRestantes: restantesAposFalhas(Math.max(1, falhasPar.total)),
      });
    }

    const sessao = dados && dados.access_token
      ? { access_token: dados.access_token, refresh_token: dados.refresh_token }
      : null;

    if (status >= 200 && status < 300 && (sessao || modo === 'criar')) {
      // Sucesso (ou cadastro aguardando confirmação): zera o contador do par
      await supabaseAdmin.from('login_attempts').delete()
        .eq('email_hash', emailHash).eq('ip_address', ip);
      return res.status(200).json({
        ok: true,
        sessao,
        confirmarEmail: modo === 'criar' && !sessao,
        tentativasRestantes: RESTANTES_INICIAL,
        captchaExigido: false,
      });
    }

    if (codigoErro === 'email_not_confirmed' || mensagemErro.includes('email not confirmed')) {
      await supabaseAdmin.from('login_attempts').delete().eq('id', registro.id);
      return res.status(403).json({ erro: 'confirmar_email', captchaExigido });
    }
    if (status === 429 || codigoErro === 'over_request_rate_limit') {
      await supabaseAdmin.from('login_attempts').delete().eq('id', registro.id);
      return res.status(429).json({ erro: 'limite_supabase', captchaExigido: true });
    }

    // Falha de credencial/cadastro: o registro fica e a contagem cai.
    // A resposta não revela se o e-mail tem conta — só a contagem.
    const falhas = falhasDepois.total;
    if (falhas >= MAX_FALHAS) {
      return res.status(429).json({
        erro: 'bloqueado', bloqueado: true, tentativasRestantes: 0, captchaExigido: true,
      });
    }
    return res.status(401).json({
      erro: 'credencial',
      tentativasRestantes: restantesAposFalhas(falhas),
      captchaExigido: true,
    });
  } catch (err) {
    // Falha fechado: sem contagem confiável, não tenta o login
    console.error('Erro no login (servidor):', err && (err.code || err.message));
    return res.status(503).json({ erro: 'indisponivel' });
  }
};

// Exportado para testes locais
module.exports._teste = { senhaAtendeRequisitos, restantesAposFalhas, MAX_FALHAS, RESTANTES_INICIAL };
