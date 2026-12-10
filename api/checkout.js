// api/checkout.js
const { createClient } = require('@supabase/supabase-js');
const Stripe = require('stripe');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const supabaseAdmin = createClient(process.env.URL_SUPABASE, process.env.SUPABASE_SERVICE_ROLE_KEY);

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();

  try {
    // 1. Autentica o usuário
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ error: 'Sem token' });

    const token = authHeader.split(' ')[1];
    const { data: { user } } = await supabaseAdmin.auth.getUser(token);
    if (!user) return res.status(401).json({ error: 'Sessão inválida' });

    // 2. Pega o Price ID enviado pelo Frontend
    const { priceId } = req.body;

    // 3. Cria a sessão de pagamento no Stripe
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [{ price: priceId, quantity: 1 }],
      mode: 'subscription', 
      success_url: `https://macrus.app/?sucesso=true`,
      cancel_url: `https://macrus.app/?cancelado=true`,
      // 👇 O SEGREDO: O ID do usuário viaja com o pagamento
      client_reference_id: user.id 
    });

    // 4. Devolve a URL de pagamento para o Frontend
    res.status(200).json({ url: session.url });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
};
