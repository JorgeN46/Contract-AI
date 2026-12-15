// GET /api/login-config — configuração pública da tela de login.
// Entrega só a sitekey pública do Cloudflare Turnstile (variável TURNSTILE_SITEKEY na
// Vercel). O segredo do Cloudflare Turnstile nunca sai do servidor.
module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.status(200).json({ turnstileSiteKey: process.env.TURNSTILE_SITEKEY || null });
};
