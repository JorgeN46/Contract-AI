// Fontes oficiais curadas por país (só links oficiais, sem base local pesada).
// 12 países/blocos: cobre os mercados que mais usam contrato + IA jurídica
// sem encher o servidor — nada é baixado, só o link oficial entra no contexto.
const PAISES = [
  { codigo:'UE', sinais:['gdpr','european union','união europeia','unión europea','eur-lex'], fontes:[
    { norma:'GDPR — Regulation (EU) 2016/679', citacao:'Art. 5-6, 28, 33', texto:'Principles, lawfulness, processor and breach notification duties for personal data.', link:'https://eur-lex.europa.eu/eli/reg/2016/679/oj' } ] },
  { codigo:'UK', sinais:['united kingdom','england','wales','london','reino unido'], fontes:[
    { norma:'UK GDPR / Data Protection Act 2018', citacao:'Part 2', texto:'UK data protection framework supplementing UK GDPR.', link:'https://www.legislation.gov.uk/ukpga/2018/12/contents' },
    { norma:'Employment Rights Act 1996', citacao:'Part I-II', texto:'Employment particulars, wages and unfair dismissal rights.', link:'https://www.legislation.gov.uk/ukpga/1996/18/contents' } ] },
  { codigo:'US', sinais:['united states','delaware','new york','california','u.s.','estados unidos'], fontes:[
    { norma:'U.S. Code (official)', citacao:'Title 15/29', texto:'Federal commerce, consumer protection and labor statutes.', link:'https://uscode.house.gov/' },
    { norma:'FTC Act / consumer protection', citacao:'Section 5', texto:'Unfair or deceptive acts or practices are unlawful.', link:'https://www.ftc.gov/legal-library/browse/statutes/federal-trade-commission-act' } ] },
  { codigo:'ES', sinais:['españa','espanha','madrid','boe','estatuto de los trabajadores'], fontes:[
    { norma:'Estatuto de los Trabajadores (ES)', citacao:'Art. 1, 8, 49', texto:'Ámbito, forma del contrato y extinción de la relación laboral.', link:'https://www.boe.es/buscar/act.php?id=BOE-A-2015-11430' },
    { norma:'LOPDGDD 3/2018 (ES)', citacao:'Art. 5-10', texto:'Protección de datos personales en España.', link:'https://www.boe.es/buscar/act.php?id=BOE-A-2018-16673' } ] },
  { codigo:'MX', sinais:['méxico','mexico','ciudad de méxico','ley federal del trabajo'], fontes:[
    { norma:'Ley Federal del Trabajo (MX)', citacao:'Art. 20, 35, 47', texto:'Relación de trabajo, duración y rescisión.', link:'https://www.diputados.gob.mx/LeyesBiblio/pdf/125_240124.pdf' } ] },
  { codigo:'AR', sinais:['argentina','buenos aires','infoleg'], fontes:[
    { norma:'Ley de Contrato de Trabajo 20.744 (AR)', citacao:'Art. 21-23', texto:'Contrato y relación de trabajo, presunción laboral.', link:'https://www.infoleg.gob.ar/' } ] },
  { codigo:'CO', sinais:['colombia','colômbia','bogotá','bogota'], fontes:[
    { norma:'Código Sustantivo del Trabajo (CO)', citacao:'Art. 22-24', texto:'Contrato de trabajo y presunción de relación laboral.', link:'https://www.funcionpublica.gov.co/eva/gestornormativo/norma.php?i=33104' } ] },
  { codigo:'CL', sinais:['chile','santiago de chile','código del trabajo'], fontes:[
    { norma:'Código del Trabajo (CL)', citacao:'Art. 7-9', texto:'Contrato individual de trabajo y escrituración.', link:'https://www.bcn.cl/leychile/navegar?idNorma=207436' } ] },
  { codigo:'PE', sinais:['perú','peru','lima'], fontes:[
    { norma:'Normas laborales (PE)', citacao:'TUO D. Leg. 728', texto:'Ley de Productividad y Competitividad Laboral.', link:'https://www.gob.pe/mtpe' } ] },
  { codigo:'PT', sinais:['portugal','lisboa','código do trabalho'], fontes:[
    { norma:'Código do Trabalho (PT)', citacao:'Art. 11-12', texto:'Contrato de trabalho e presunção de laboralidade.', link:'https://diariodarepublica.pt/dr/legislacao-consolidada/lei/2009-34546475' } ] },
  { codigo:'CA', sinais:['canada','canadá','ontario','toronto'], fontes:[
    { norma:'Canada Labour Code', citacao:'Part II-III', texto:'Federal labour standards and occupational health and safety.', link:'https://laws-lois.justice.gc.ca/eng/acts/L-2/' } ] },
  { codigo:'AU', sinais:['australia','austrália','sydney'], fontes:[
    { norma:'Fair Work Act 2009 (AU)', citacao:'Part 2-1', texto:'National Employment Standards and modern awards.', link:'https://www.legislation.gov.au/C2009A00028/latest/text' } ] },
];
function fontesInternacionais(texto) {
  const t = String(texto || '').toLowerCase();
  const achadas = [];
  for (const pais of PAISES) {
    if (pais.sinais.some(function(s){ return t.includes(s); })) achadas.push.apply(achadas, pais.fontes);
  }
  return achadas.slice(0, 6);
}
module.exports = { fontesInternacionais, PAISES };
