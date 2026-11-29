import os
import subprocess
import time

html_content = """<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>Apresentação Comercial - Sistema Inteligente para Barbearias com IA</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@400;700&display=swap');

    @page {
      size: A4;
      margin: 0;
    }

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }

    body {
      font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
      background-color: #0b1118;
      color: #e2e8f0;
      line-height: 1.45;
      font-size: 13px;
    }

    .page {
      width: 210mm;
      height: 297mm;
      padding: 16mm 18mm 14mm 18mm;
      position: relative;
      background: #0b1118;
      page-break-after: always;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .page-footer {
      position: absolute;
      bottom: 10mm;
      left: 18mm;
      right: 18mm;
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding-top: 8px;
      border-top: 1px solid rgba(255, 255, 255, 0.08);
      font-size: 10px;
      color: #64748b;
    }

    .page-footer .brand {
      color: #f59e0b;
      font-weight: 700;
    }

    .page-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding-bottom: 12px;
      margin-bottom: 14px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }

    .page-header .tag {
      background: rgba(245, 158, 11, 0.12);
      color: #f59e0b;
      font-size: 10px;
      font-weight: 700;
      padding: 4px 10px;
      border-radius: 9999px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      border: 1px solid rgba(245, 158, 11, 0.25);
    }

    .page-header .system-title {
      font-size: 11px;
      color: #94a3b8;
      font-weight: 600;
    }

    h1, h2, h3, h4 {
      color: #f8fafc;
      font-weight: 700;
    }

    h2 {
      font-size: 21px;
      line-height: 1.25;
      margin-bottom: 6px;
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .subtitle {
      color: #94a3b8;
      font-size: 12px;
      margin-bottom: 14px;
    }

    .grid-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }

    .grid-3 {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
    }

    .grid-4 {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 10px;
    }

    .card {
      background: #121a24;
      border: 1px solid rgba(255, 255, 255, 0.07);
      border-radius: 10px;
      padding: 12px 14px;
    }

    .card-gold {
      border-color: rgba(245, 158, 11, 0.35);
      background: linear-gradient(145deg, #16202c, #111822);
    }

    .card-emerald {
      border-color: rgba(16, 185, 129, 0.35);
      background: linear-gradient(145deg, #0e221b, #0c1a16);
    }

    .card-red {
      border-color: rgba(239, 68, 68, 0.35);
      background: linear-gradient(145deg, #241316, #1a0e10);
    }

    .card-title {
      font-size: 13px;
      font-weight: 700;
      color: #f1f5f9;
      margin-bottom: 4px;
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .card-desc {
      font-size: 11px;
      color: #94a3b8;
      line-height: 1.45;
    }

    .badge {
      display: inline-block;
      padding: 3px 8px;
      border-radius: 4px;
      font-size: 10px;
      font-weight: 700;
    }

    .badge-gold { background: rgba(245, 158, 11, 0.15); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.3); }
    .badge-emerald { background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.3); }
    .badge-red { background: rgba(239, 68, 68, 0.15); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.3); }

    .stat-box {
      background: #141e2b;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 8px;
      padding: 10px 12px;
      text-align: center;
    }

    .stat-value {
      font-size: 20px;
      font-weight: 800;
      color: #f59e0b;
      font-family: 'JetBrains Mono', monospace;
    }

    .stat-label {
      font-size: 10px;
      color: #94a3b8;
      text-transform: uppercase;
      font-weight: 600;
      margin-top: 2px;
    }

    ul.check-list {
      list-style: none;
    }

    ul.check-list li {
      font-size: 11.5px;
      color: #cbd5e1;
      margin-bottom: 6px;
      display: flex;
      align-items: flex-start;
      gap: 8px;
      line-height: 1.45;
    }

    ul.check-list li span.bullet {
      color: #10b981;
      font-weight: 800;
      font-size: 13px;
      line-height: 1;
    }

    .callout {
      border-left: 3px solid #f59e0b;
      background: rgba(245, 158, 11, 0.06);
      padding: 8px 12px;
      border-radius: 0 8px 8px 0;
      font-size: 11.5px;
      color: #e2e8f0;
      margin-top: 10px;
      line-height: 1.4;
    }

    .callout-emerald {
      border-left-color: #10b981;
      background: rgba(16, 185, 129, 0.06);
    }

    /* CAPA */
    .cover-container {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      height: 100%;
      padding: 18mm 8mm;
    }

    .cover-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 14px;
      border-radius: 9999px;
      background: rgba(245, 158, 11, 0.15);
      border: 1px solid rgba(245, 158, 11, 0.3);
      color: #fbbf24;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 1px;
      width: fit-content;
    }

    .cover-title {
      font-size: 34px;
      font-weight: 800;
      line-height: 1.15;
      color: #ffffff;
      margin-top: 18px;
      letter-spacing: -0.5px;
    }

    .cover-title span.gold {
      color: #f59e0b;
      background: linear-gradient(135deg, #fbbf24, #d97706);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }

    .cover-title span.emerald {
      color: #10b981;
      background: linear-gradient(135deg, #34d399, #059669);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }

    .cover-sub {
      font-size: 14.5px;
      color: #94a3b8;
      max-width: 580px;
      line-height: 1.5;
      margin-top: 14px;
    }

    .cover-cards-row {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 12px;
      margin-top: 24px;
    }

    .cover-mini-card {
      background: #121a24;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 10px;
      padding: 14px;
      text-align: center;
    }

    .cover-mini-card .icon {
      font-size: 24px;
      margin-bottom: 6px;
    }

    .cover-mini-card .h {
      font-size: 12px;
      font-weight: 700;
      color: #f8fafc;
      margin-bottom: 3px;
    }

    .cover-mini-card .p {
      font-size: 10.5px;
      color: #94a3b8;
      line-height: 1.35;
    }
  </style>
</head>
<body>

  <!-- ========================================================================= -->
  <!-- PÁGINA 1: CAPA COMERCIAL                                                  -->
  <!-- ========================================================================= -->
  <div class="page">
    <div class="cover-container">
      <div>
        <div class="cover-badge">💈 Apresentação Comercial de Solução</div>
        <h1 class="cover-title">
          POTENCIALIZE SUA BARBEARIA COM <span class="emerald">INTELIGÊNCIA ARTIFICIAL</span> &amp; <span class="gold">RECEITA RECORRENTE</span>
        </h1>
        <p class="cover-sub">
          Acabe com a perda de clientes no WhatsApp, automatize avisos para a sua equipe e dobre o faturamento da sua barbearia com um Clube de Mensalistas VIP exclusivo.
        </p>

        <div class="cover-cards-row">
          <div class="cover-mini-card">
            <div class="icon">🤖</div>
            <div class="h">Atendente IA Humanizada</div>
            <div class="p">Sem menus chatos. Fala como uma recepcionista de verdade 24 horas por dia.</div>
          </div>
          <div class="cover-mini-card">
            <div class="icon">👥</div>
            <div class="h">Equipe Sempre Avisada</div>
            <div class="p">Comprovantes PIX, atrasos e horários apitam no grupo marcando o barbeiro.</div>
          </div>
          <div class="cover-mini-card">
            <div class="icon">💎</div>
            <div class="h">Clube de Mensalistas</div>
            <div class="p">Receita previsível garantida todo dia 1º no caixa da sua barbearia.</div>
          </div>
        </div>

        <div style="background: #121a24; border: 1px solid rgba(245, 158, 11, 0.25); border-radius: 12px; padding: 14px 18px; margin-top: 24px; display: flex; justify-content: space-between; align-items: center;">
          <div>
            <div style="font-size: 10px; color: #64748b; text-transform: uppercase; font-weight: 700;">Tecnologia &amp; Desenvolvimento</div>
            <div style="font-size: 13px; font-weight: 700; color: #fbbf24; margin-top: 2px;">Jhonata Dev • Engenharia de Software &amp; IA</div>
            <div style="font-size: 11px; color: #94a3b8;">WhatsApp Direto: (11) 97823-5873</div>
          </div>
          <div style="text-align: right;">
            <span class="badge badge-gold" style="font-size: 11px; padding: 6px 12px;">Solução Pronta para Implantação</span>
          </div>
        </div>
      </div>

      <div style="border-top: 1px solid rgba(255,255,255,0.08); padding-top: 12px; display: flex; justify-content: space-between; align-items: center;">
        <span style="font-size: 11px; color: #64748b;">Apresentação Comercial • Barbearias de Alta Performance</span>
        <span style="font-size: 11px; color: #f59e0b; font-weight: 700;">Dossiê de Demonstração</span>
      </div>
    </div>
  </div>

  <!-- ========================================================================= -->
  <!-- PÁGINA 2: O PROBLEMA DAS BARBEARIAS X A SOLUÇÃO                           -->
  <!-- ========================================================================= -->
  <div class="page">
    <div class="page-header">
      <span class="tag">Diagnóstico • O Mercado Atual</span>
      <span class="system-title">Solução Inteligente para Barbearias</span>
    </div>

    <h2>Por que barbearias perdem dinheiro todos os dias?</h2>
    <p class="subtitle">O maior gargalo das barbearias não é a técnica de corte, é o atendimento rápido e a previsibilidade financeira.</p>

    <div class="grid-2" style="margin-bottom: 12px;">
      <div class="card card-red">
        <div class="card-title">❌ O Cenário Comum nas Barbearias</div>
        <div class="card-desc">
          <ul class="check-list">
            <li><span style="color:#ef4444; font-weight:800;">✗</span> <strong>Barbeiro na cadeira não pode responder WhatsApp:</strong> O cliente manda mensagem querendo cortar hoje, demora 15 minutos para ser respondido e vai no concorrente da esquina.</li>
            <li><span style="color:#ef4444; font-weight:800;">✗</span> <strong>Robôs de menu irritantes:</strong> Aqueles bots antigos de <i>"Digite 1 para agendar, Digite 2 para preços"</i> afastam os clientes, que querem falar com uma pessoa de verdade.</li>
            <li><span style="color:#ef4444; font-weight:800;">✗</span> <strong>Áudios e comprovantes perdidos:</strong> No barulho da máquina e do secador, ninguém ouve o áudio do cliente nem sabe se o PIX caiu na conta.</li>
            <li><span style="color:#ef4444; font-weight:800;">✗</span> <strong>Faturamento montanha-russa:</strong> Semanas de chuva ou pós-feriado em que o salão fica vazio e as contas fixas continuam chegando.</li>
          </ul>
        </div>
      </div>

      <div class="card card-emerald">
        <div class="card-title">✅ Como Nossa Solução Resolve Tudo</div>
        <div class="card-desc">
          <ul class="check-list">
            <li><span class="bullet">✔</span> <strong>Atendimento Instantâneo 24/7 com IA:</strong> Responde em segundos com educação e acolhimento, convertendo o cliente imediatamente.</li>
            <li><span class="bullet">✔</span> <strong>Inteligência Conversacional Real:</strong> Conversa natural pelo Google Gemini. Compreende gírias, entende horários e não força o cliente a baixar nada.</li>
            <li><span class="bullet">✔</span> <strong>Transcrição e Comprovantes Automáticos:</strong> Ouve áudios em segundos e envia fotos de comprovantes no grupo do salão.</li>
            <li><span class="bullet">✔</span> <strong>Clube de Assinatura Recorrente:</strong> Converte clientes avulsos em mensalistas VIP com faturamento previsível todo mês.</li>
          </ul>
        </div>
      </div>
    </div>

    <h3 style="font-size: 14px; margin-bottom: 8px; color: #f1f5f9;">O Impacto Financeiro da Implantação</h3>
    <div class="grid-3">
      <div class="stat-box">
        <div class="stat-value" style="color: #10b981;">0%</div>
        <div class="stat-label">Clientes Perdidos no WhatsApp</div>
      </div>
      <div class="stat-box">
        <div class="stat-value" style="color: #fbbf24;">+35% a 50%</div>
        <div class="stat-label">Aumento Médio no Faturamento</div>
      </div>
      <div class="stat-box">
        <div class="stat-value" style="color: #60a5fa;">100%</div>
        <div class="stat-label">Barbeiro Focado no Corte</div>
      </div>
    </div>

    <div class="callout" style="margin-top: 14px;">
      <strong>O Grande Diferencial:</strong> O sistema roda no seu próprio número de WhatsApp comercial existente. Não exige migração de chip, não perde seus contatos e não exige treinamento complexo para os barbeiros.
    </div>

    <div class="page-footer">
      <span>Solução Comercial para Barbearias</span>
      <span class="brand">Jhonata Dev • Página 02</span>
    </div>
  </div>

  <!-- ========================================================================= -->
  <!-- PÁGINA 3: ATENDENTE VIRTUAL COM IA HUMANIZADA                             -->
  <!-- ========================================================================= -->
  <div class="page">
    <div class="page-header">
      <span class="tag">Tecnologia • Atendente com IA</span>
      <span class="system-title">Solução Inteligente para Barbearias</span>
    </div>

    <h2>Uma Atendente Própria com a Cara da sua Barbearia</h2>
    <p class="subtitle">Chega de respostas robóticas. Uma inteligência artificial com a persona e o tom de voz da sua marca.</p>

    <div class="grid-2" style="margin-bottom: 12px;">
      <div class="card card-gold">
        <div class="card-title">🎙️ Ouve e Transcreve Áudios Instantaneamente</div>
        <div class="card-desc">
          Mais de 60% dos clientes preferem mandar áudio no WhatsApp. O sistema transcreve o áudio em tempo real pelo Google Gemini, entende o pedido do cliente (ex: <i>"Fala mano, vou atrasar 10 minutinhos"</i>) e responde com empatia na hora!
        </div>
      </div>

      <div class="card card-emerald">
        <div class="card-title">🧾 Leitura e Repasse de Comprovantes PIX</div>
        <div class="card-desc">
          Quando o cliente manda um print de PIX, a assistente identifica a imagem, agradece o pagamento com educação e <strong>encaminha a foto imediatamente no grupo da barbearia</strong> para os barbeiros conferirem sem parar o corte.
        </div>
      </div>
    </div>

    <h3 style="font-size: 14px; margin-bottom: 8px; color: #f1f5f9;">O que a sua Atendente Virtual faz por você:</h3>
    <div class="grid-2" style="gap: 10px;">
      <div class="card">
        <div style="font-weight: 700; color: #fbbf24; margin-bottom: 2px;">• Concierge de Agendamento</div>
        <div class="card-desc">Se o cliente não quiser usar apps externos (Booksy, AppBarber, etc.), a IA pergunta o barbeiro favorito e dia/horário, e reserva pra ele!</div>
      </div>
      <div class="card">
        <div style="font-weight: 700; color: #fbbf24; margin-bottom: 2px;">• Gestão de Atrasos e Chegadas</div>
        <div class="card-desc">Cliente avisou que vai atrasar? A IA pergunta quem é o barbeiro, alerta no particular e avisa no grupo marcando o profissional.</div>
      </div>
      <div class="card">
        <div style="font-weight: 700; color: #34d399; margin-bottom: 2px;">• Endereço, Rota e Maps</div>
        <div class="card-desc">Informa localização completa com rua, número, bairro, CEP e link direto do Google Maps para o cliente abrir o GPS com 1 toque.</div>
      </div>
      <div class="card">
        <div style="font-weight: 700; color: #34d399; margin-bottom: 2px;">• Cancelamentos Sem Constrangimento</div>
        <div class="card-desc">Cliente não pode comparecer? A IA agradece pelo aviso, cancela o horário educadamente e notifica o barbeiro para liberar a cadeira.</div>
      </div>
    </div>

    <div class="card card-emerald" style="margin-top: 12px;">
      <div class="card-title">💬 Transição Invisível: Você no Controle Sempre!</div>
      <div class="card-desc">
        Se o barbeiro quiser responder pessoalmente pelo WhatsApp físico, basta digitar! O sistema detecta a mensagem humana e <strong>pausa o robô automaticamente</strong> para que ninguém seja interrompido. Quando o barbeiro termina, a IA reassume sozinha!
      </div>
    </div>

    <div class="page-footer">
      <span>Solução Comercial para Barbearias</span>
      <span class="brand">Jhonata Dev • Página 03</span>
    </div>
  </div>

  <!-- ========================================================================= -->
  <!-- PÁGINA 4: AUTOMAÇÃO DE EQUIPE NO WHATSAPP                                 -->
  <!-- ========================================================================= -->
  <div class="page">
    <div class="page-header">
      <span class="tag">Operação • Equipe Integrada</span>
      <span class="system-title">Solução Inteligente para Barbearias</span>
    </div>

    <h2>A Equipe Conectada: O Grupo do Salão que Funciona</h2>
    <p class="subtitle">Como nossa automação garante que nenhum barbeiro perca um recado, atraso ou comprovante de pagamento.</p>

    <div class="card card-gold" style="margin-bottom: 12px;">
      <div class="card-title">🔔 Grupo Oficial da Equipe com Menção Real (@Barbeiro)</div>
      <div class="card-desc">
        Criamos um grupo exclusivo no WhatsApp para a equipe da sua barbearia onde o robô é o organizador oficial:
        <ul class="check-list" style="margin-top: 6px;">
          <li><span class="bullet">✔</span> <strong>Alerta que toca no bolso:</strong> O robô manda a notificação no grupo <strong>mencionando @NomeDoBarbeiro</strong> com a marcação nativa do WhatsApp. O celular do profissional vibra e apita na hora!</li>
          <li><span class="bullet">✔</span> <strong>Apoio Mútuo no Salão:</strong> Se o barbeiro estiver ocupado fazendo a barba de navalha e não puder olhar o celular, o colega do lado vê o aviso no grupo e avisa: <i>"Mano, seu cliente avisou que chega em 10 minutos!"</i>.</li>
          <li><span class="bullet">✔</span> <strong>Canal Silencioso:</strong> O robô nunca responde conversa fiada dentro do grupo, mantendo o canal 100% limpo apenas para informativos de trabalho.</li>
        </ul>
      </div>
    </div>

    <h3 style="font-size: 14px; margin-bottom: 8px; color: #f1f5f9;">Exemplos Reais de Notificações no Grupo:</h3>
    <div class="grid-2" style="gap: 10px;">
      <div class="card">
        <div style="font-size: 11px; font-weight: 700; color: #fbbf24; margin-bottom: 4px;">Alerta de Atraso de Cliente</div>
        <div style="background: rgba(0,0,0,0.3); border-radius: 6px; padding: 8px; font-size: 10.5px; font-family: 'JetBrains Mono', monospace; color: #cbd5e1; line-height: 1.4;">
          🔔 @Gabriel - O cliente <strong>Carlos Silva</strong> te mandou mensagem sobre o horário:<br><br>
          💬 "Vou me atrasar uns 15 minutos por causa do trânsito!"<br>
          📱 WhatsApp: (11) 98888-7777<br>
          ⏰ Horário do aviso: 14:32
        </div>
      </div>

      <div class="card">
        <div style="font-size: 11px; font-weight: 700; color: #34d399; margin-bottom: 4px;">Alerta de Agendamento Direto</div>
        <div style="background: rgba(0,0,0,0.3); border-radius: 6px; padding: 8px; font-size: 10.5px; font-family: 'JetBrains Mono', monospace; color: #cbd5e1; line-height: 1.4;">
          🔔 @Erick - O cliente <strong>Lucas Mendes</strong> deseja agendar com você:<br><br>
          💬 "Quero cortar com o Erick na sexta às 17h"<br>
          📱 WhatsApp: (11) 97777-6666<br>
          ⏰ Horário do pedido: 10:15
        </div>
      </div>
    </div>

    <div class="callout callout-emerald" style="margin-top: 14px;">
      <strong>Total Sincronia:</strong> Além do grupo, o robô também envia o alerta no WhatsApp privado do barbeiro. Assim, mesmo nos dias de folga, o profissional consegue se organizar antes de ir para o salão.
    </div>

    <div class="page-footer">
      <span>Solução Comercial para Barbearias</span>
      <span class="brand">Jhonata Dev • Página 04</span>
    </div>
  </div>

  <!-- ========================================================================= -->
  <!-- PÁGINA 5: MENSALISTAS VIP E RECEITA RECORRENTE                            -->
  <!-- ========================================================================= -->
  <div class="page">
    <div class="page-header">
      <span class="tag">Financeiro • Receita Recorrente</span>
      <span class="system-title">Solução Inteligente para Barbearias</span>
    </div>

    <h2>A Máquina de Lucro: O Clube de Mensalistas VIP</h2>
    <p class="subtitle">Como transformar clientes que cortavam cabelo 1 vez por mês em clientes fiéis que pagam todo mês faça chuva ou faça sol.</p>

    <div class="grid-2" style="margin-bottom: 12px;">
      <div class="card card-gold">
        <div class="card-title">💰 O Poder da Assinatura Mensal</div>
        <div class="card-desc">
          Em vez de torcer para o cliente lembrar de cortar cabelo, você oferece planos mensais exclusivos (ex: 4 cortes no mês por R$ 130).
          <ul class="check-list" style="margin-top: 6px;">
            <li><span class="bullet">✔</span> <strong>Dinheiro Garantido no Início do Mês:</strong> Você já começa o mês com o aluguel e as contas pagas.</li>
            <li><span class="bullet">✔</span> <strong>Fidelidade Cega:</strong> O cliente assina e nunca mais pisa na barbearia concorrente.</li>
            <li><span class="bullet">✔</span> <strong>Consumo Extra:</strong> O mensalista frequenta o salão toda semana e compra pomada, cerveja e outros serviços.</li>
          </ul>
        </div>
      </div>

      <div class="card">
        <div class="card-title">📈 A Matemática da Recorrência</div>
        <div class="card-desc">
          Veja quanto sua barbearia pode faturar a mais com planos de R$ 130/mês:
          <div style="margin-top: 8px; space-y: 6px;">
            <div style="display:flex; justify-content:space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.08);">
              <span>30 Mensalistas VIP</span>
              <strong style="color: #fbbf24;">R$ 3.900,00 / mês</strong>
            </div>
            <div style="display:flex; justify-content:space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.08);">
              <span>60 Mensalistas VIP</span>
              <strong style="color: #fbbf24;">R$ 7.800,00 / mês</strong>
            </div>
            <div style="display:flex; justify-content:space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.08);">
              <span>100 Mensalistas VIP</span>
              <strong style="color: #34d399; font-size: 13px;">R$ 13.000,00 / mês</strong>
            </div>
          </div>
          <div style="font-size: 10px; color: #94a3b8; margin-top: 8px;">
            *Valores de mensalidade personalizáveis de acordo com a tabela da sua barbearia.
          </div>
        </div>
      </div>
    </div>

    <h3 style="font-size: 14px; margin-bottom: 8px; color: #f1f5f9;">O Painel Administrativo de Mensalistas Inclui:</h3>
    <div class="grid-3">
      <div class="card">
        <div style="font-weight: 700; color: #fbbf24; margin-bottom: 2px;">Baixa de Mensalidade</div>
        <div class="card-desc">Recebeu no PIX ou balcão? Dá baixa em 1 clique e o saldo de cortes é liberado instantaneamente.</div>
      </div>
      <div class="card">
        <div style="font-weight: 700; color: #34d399; margin-bottom: 2px;">Controle de Cortes</div>
        <div class="card-desc">O sistema desconta os cortes utilizados no mês e bloqueia excessos de forma automática e transparente.</div>
      </div>
      <div class="card">
        <div style="font-weight: 700; color: #60a5fa; margin-bottom: 2px;">Exportação para Excel</div>
        <div class="card-desc">Gera relatórios completos em planilhas para você analisar métricas ou repassar para sua contabilidade.</div>
      </div>
    </div>

    <div class="page-footer">
      <span>Solução Comercial para Barbearias</span>
      <span class="brand">Jhonata Dev • Página 05</span>
    </div>
  </div>

  <!-- ========================================================================= -->
  <!-- PÁGINA 6: PAINEL, IMPLANTAÇÃO E CONTATO                                   -->
  <!-- ========================================================================= -->
  <div class="page">
    <div class="page-header">
      <span class="tag">Contratação • Implantação Imediata</span>
      <span class="system-title">Solução Inteligente para Barbearias</span>
    </div>

    <h2>Painel Completo, Implantação e Próximos Passos</h2>
    <p class="subtitle">Um ecossistema moderno pronto para ser colocado no ar na sua barbearia em tempo recorde.</p>

    <div class="grid-2" style="margin-bottom: 12px;">
      <div class="card">
        <div class="card-title">💻 Painel Web &amp; PWA Mobile</div>
        <div class="card-desc">
          <ul class="check-list">
            <li><span class="bullet">✔</span> <strong>Instale no celular ou notebook:</strong> Funciona direto no navegador ou como aplicativo leve (PWA) no seu smartphone.</li>
            <li><span class="bullet">✔</span> <strong>Histórico de Conversas:</strong> Veja as mensagens trocadas com cada cliente com indicador de áudio transcrito e comprovantes.</li>
            <li><span class="bullet">✔</span> <strong>Ponto Eletrônico dos Barbeiros:</strong> Registro de jornada de trabalho e comissões da equipe.</li>
            <li><span class="bullet">✔</span> <strong>Backup Seguro em 1 Clique:</strong> Seus dados salvos localmente com você.</li>
          </ul>
        </div>
      </div>

      <div class="card card-emerald">
        <div class="card-title">🚀 Como Funciona a Implantação</div>
        <div class="card-desc">
          <div style="space-y: 6px;">
            <p><strong>1. Configuração da Marca:</strong> Cadastramos o nome da sua barbearia, serviços, valores, endereço e horários de funcionamento.</p>
            <p style="margin-top: 4px;"><strong>2. Conexão do WhatsApp:</strong> Conectamos seu WhatsApp oficial por leitura simples de QR Code (sem burocracia nem taxas).</p>
            <p style="margin-top: 4px;"><strong>3. Treinamento da IA:</strong> Personalizamos a persona e o tom de voz para falar com o estilo do seu público.</p>
            <p style="margin-top: 4px;"><strong>4. Salão Conectado:</strong> Criamos o grupo da sua equipe com as menções automáticas ativas.</p>
          </div>
        </div>
      </div>
    </div>

    <div class="card card-gold" style="margin-top: 14px; padding: 18px 20px;">
      <div style="display: flex; justify-content: space-between; align-items: center;">
        <div>
          <h3 style="font-size: 16px; color: #ffffff; margin-bottom: 4px;">Pronto para transformar o atendimento da sua barbearia?</h3>
          <p style="font-size: 12px; color: #cbd5e1; max-width: 480px; line-height: 1.45;">
            Agende uma demonstração prática no seu próprio WhatsApp e veja a inteligência artificial atendendo seus clientes em tempo real.
          </p>
          <div style="margin-top: 10px; font-size: 13px; font-weight: 700; color: #fbbf24;">
            Jhonata Dev • Engenheiro de Software &amp; Especialista em IA<br>
            <span style="color: #ffffff; font-size: 14px;">WhatsApp: (11) 97823-5873</span>
          </div>
        </div>

        <div style="text-align: center; background: rgba(0,0,0,0.3); border-radius: 10px; padding: 12px 18px; border: 1px solid rgba(245, 158, 11, 0.3);">
          <div style="font-size: 11px; text-transform: uppercase; color: #94a3b8; font-weight: 700;">Demonstração</div>
          <div style="font-size: 18px; font-weight: 800; color: #10b981; margin: 4px 0;">100% Gratuita</div>
          <div style="font-size: 10px; color: #cbd5e1;">No seu WhatsApp</div>
        </div>
      </div>
    </div>

    <div class="page-footer">
      <span>Solução Comercial para Barbearias</span>
      <span class="brand">Jhonata Dev • Página 06</span>
    </div>
  </div>

</body>
</html>
"""

html_path = os.path.abspath("documentacao/proposta_comercial_barbearias.html")
pdf_path = os.path.abspath("documentacao/Proposta_Comercial_Sistema_Barbearias_IA.pdf")

with open(html_path, "w", encoding="utf-8") as f:
    f.write(html_content)

print(f"[OK] Arquivo HTML da Proposta Comercial gerado em: {html_path}")

chrome_exe = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
if not os.path.exists(chrome_exe):
    chrome_exe = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

print(f"Utilizando navegador: {chrome_exe}")

cmd = [
    chrome_exe,
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--run-all-compositor-stages-before-draw",
    f"--print-to-pdf={pdf_path}",
    html_path
]

res = subprocess.run(cmd, capture_output=True, text=True)
print("Código de saída:", res.returncode)
if res.stdout:
    print("STDOUT:", res.stdout)
if res.stderr:
    print("STDERR:", res.stderr)

time.sleep(1)

if os.path.exists(pdf_path):
    size = os.path.getsize(pdf_path)
    print(f"[SUCESSO] PDF da Proposta Comercial gerado com sucesso!")
    print(f"Local: {pdf_path}")
    print(f"Tamanho: {size} bytes ({size / 1024:.2f} KB)")
else:
    print("[ERRO] Falha ao gerar o PDF.")
