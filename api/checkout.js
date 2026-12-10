const { createClient } = require('@supabase/supabase-js');
const Stripe = require('stripe');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const supabaseAdmin = createClient(process.env.URL_SUPABASE, process.env.SUPABASE_SERVICE_ROLE_KEY);

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();

  try {
    // 1. Pega o usuário logado
    const authHeader = req.headers.authorization;
    const token = authHeader.split(' ')[1];
    const { data: { user } } = await supabaseAdmin.auth.getUser(token);
    if (!user) return res.status(401).json({ error: 'Não autorizado' });

    const { priceId } = req.body; // O Frontend vai enviar qual plano (Essencial ou Pro)

    // 2. Cria a Sessão de Checkout no Stripe
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [{ price: priceId, quantity: 1 }],
      mode: 'subscription', // ou 'payment' se for crédito único
      success_url: `https://macrus.app/?sucesso=true`,
      cancel_url: `https://macrus.app/?cancelado=true`,
      // 👇 O SEGREDO: O ID do usuário vai "viajar" com o pagamento
      client_reference_id: user.id 
    });

    // 3. Devolve a URL do Stripe para o Frontend redirecionar
    res.status(200).json({ url: session.url });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
};
