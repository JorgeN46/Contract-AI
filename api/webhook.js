const { buffer } = require('micro');
const Stripe = require('stripe');
const { createClient } = require('@supabase/supabase-js');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const supabaseAdmin = createClient(process.env.URL_SUPABASE, process.env.SUPABASE_SERVICE_ROLE_KEY);

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();

  // 1. Pega o corpo bruto (Raw Body) para o Stripe validar
  const rawBody = await buffer(req);
  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(rawBody, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook Error:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  // 2. Idempotência (Evita processar o mesmo pagamento duas vezes)
  const { data: existingEvent } = await supabaseAdmin.from('stripe_events').select('id').eq('id', event.id).single();
  if (existingEvent) return res.status(200).json({ received: true });

  // 3. Processa o evento
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const userId = session.client_reference_id; // O ID do Supabase vem aqui!
    
    let creditosParaAdicionar = 0;
    let planoName = '';

    if (session.amount_total === 5990) { // R$ 59,90
        creditosParaAdicionar = 8000;
        planoName = 'essencial';
    } else if (session.amount_total === 11990) { // R$ 119,90
        creditosParaAdicionar = 20000;
        planoName = 'profissional';
    }

    if (userId && creditosParaAdicionar > 0) {
      // Registra o evento como processado
      await supabaseAdmin.from('stripe_events').insert({ id: event.id });
      
      // Adiciona os créditos e atualiza o plano
      const { data: profile } = await supabaseAdmin.from('profiles').select('credits').eq('id', userId).single();
      await supabaseAdmin.from('profiles').update({ 
          credits: (profile.credits || 0) + creditosParaAdicionar,
          plan: planoName
      }).eq('id', userId);
      
      console.log(`✅ Usuário ${userId} agora é ${planoName} com +${creditosParaAdicionar} créditos!`);
    }
  }

  res.status(200).json({ received: true });
};

// IMPORTANTE NA VERCEL:
module.exports.config = {
  api: { bodyParser: false } // Desativa o parser padrão
};
