const { buffer } = require('micro');
const Stripe = require('stripe');
const { createClient } = require('@supabase/supabase-js');

// Inicializa o Stripe com a chave secreta (que deve estar na Vercel)
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const supabaseAdmin = createClient(process.env.URL_SUPABASE, process.env.SUPABASE_SERVICE_ROLE_KEY);

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();

  // 1. Pega o corpo bruto para o Stripe validar a assinatura
  const rawBody = await buffer(req);
  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(rawBody, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Erro na assinatura do Webhook:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  // 2. IDEMPOTÊNCIA: Verifica se o evento já foi processado
  const { data: existingEvent } = await supabaseAdmin
    .from('stripe_events')
    .select('id')
    .eq('id', event.id)
    .single();

  if (existingEvent) {
    console.log('Evento já processado anteriormente:', event.id);
    return res.status(200).json({ received: true });
  }

  // 3. Processa o evento de pagamento concluído
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    
    // O ID do usuário do Supabase deve ser enviado pelo Frontend no momento do checkout
    const userId = session.client_reference_id; 
    
    let creditosParaAdicionar = 0;
    let planoName = '';

    // Verifica o valor pago para saber qual plano liberar (valores em centavos)
    if (session.amount_total === 5990) { 
        creditosParaAdicionar = 8000;
        planoName = 'essencial';
    } else if (session.amount_total === 11990) { 
        creditosParaAdicionar = 20000;
        planoName = 'profissional';
    }

    if (userId && creditosParaAdicionar > 0) {
      // Marca o evento como processado
      await supabaseAdmin.from('stripe_events').insert([{ id: event.id }]);
      
      // Adiciona os créditos e atualiza o plano
      const { data: profile } = await supabaseAdmin.from('profiles').select('credits').eq('id', userId).single();
      
      await supabaseAdmin.from('profiles').update({ 
          credits: (profile?.credits || 0) + creditosParaAdicionar,
          plan: planoName
      }).eq('id', userId);
      
      console.log(`✅ Usuário ${userId} virou ${planoName} com +${creditosParaAdicionar} créditos!`);
    } else {
      console.error("❌ Pagamento recebido, mas sem userId ou valor reconhecido.", session.id);
    }
  }

  res.status(200).json({ received: true });
};

// IMPORTANTE PARA A VERCEL: Desativa o parser padrão de JSON
module.exports.config = {
  api: { bodyParser: false }
};
