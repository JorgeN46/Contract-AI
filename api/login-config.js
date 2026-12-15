// GET /api/login-config — configuração pública da tela de login.
// Entrega só a sitekey pública do hCaptcha (variável HCAPTCHA_SITEKEY na
// Vercel). O segredo do hCaptcha nunca sai do servidor.
module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.status(200).json({ hcaptchaSiteKey: process.env.HCAPTCHA_SITEKEY || null });
};
