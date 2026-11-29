import os
import subprocess
import time

html_content = """<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>Apresentação Executiva - Central GM Barbershop & Elaine.IA</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@400;600&display=swap');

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

    /* Rodapé Padrão */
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

    /* Header Padrão de Página */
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
      font-size: 20px;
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

    /* Grids e Cards */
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
      line-height: 1.4;
    }

    .badge {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 4px;
      font-size: 10px;
      font-weight: 700;
    }

    .badge-gold { background: rgba(245, 158, 11, 0.15); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.3); }
    .badge-emerald { background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.3); }
    .badge-blue { background: rgba(59, 130, 246, 0.15); color: #60a5fa; border: 1px solid rgba(59, 130, 246, 0.3); }

    /* Métricas */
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

    /* Listas estilizadas */
    ul.check-list {
      list-style: none;
      space-y: 6px;
    }

    ul.check-list li {
      font-size: 11.5px;
      color: #cbd5e1;
      margin-bottom: 6px;
      display: flex;
      align-items: flex-start;
      gap: 8px;
      line-height: 1.4;
    }

    ul.check-list li span.bullet {
      color: #10b981;
      font-weight: 800;
      font-size: 13px;
      line-height: 1;
    }

    /* Tabelas */
    table.data-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
      margin-top: 6px;
    }

    table.data-table th {
      background: #172230;
      color: #f59e0b;
      text-align: left;
      padding: 6px 10px;
      font-weight: 700;
      border-bottom: 1px solid rgba(255, 255, 255, 0.1);
    }

    table.data-table td {
      padding: 6px 10px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.05);
      color: #cbd5e1;
    }

    table.data-table tr:nth-child(even) td {
      background: rgba(255, 255, 255, 0.015);
    }

    /* Callouts */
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
      padding: 20mm 10mm;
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
      font-size: 36px;
      font-weight: 800;
      line-height: 1.15;
      color: #ffffff;
      margin-top: 20px;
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
      font-size: 15px;
      color: #94a3b8;
      max-width: 580px;
      line-height: 1.5;
      margin-top: 14px;
    }

    .cover-meta-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 14px;
      background: #121a24;
      border: 1px solid rgba(245, 158, 11, 0.25);
      border-radius: 12px;
      padding: 18px 20px;
      margin-top: 30px;
    }

    .cover-meta-item {
      display: flex;
      flex-direction: column;
    }

    .cover-meta-item .lbl {
      font-size: 10px;
      color: #64748b;
      text-transform: uppercase;
      font-weight: 700;
      letter-spacing: 0.5px;
    }

    .cover-meta-item .val {
      font-size: 13px;
      color: #f1f5f9;
      font-weight: 600;
      margin-top: 2px;
    }

    .cover-meta-item .val.gold {
      color: #f59e0b;
    }
  </style>
</head>
<body>

  <!-- ========================================================================= -->
  <!-- PÁGINA 1: CAPA EXECUTIVA                                                  -->
  <!-- ========================================================================= -->
  <div class="page">
    <div class="cover-container">
      <div>
        <div class="cover-badge">💈 Plataforma de Alta Gestão 2026</div>
        <h1 class="cover-title">
          CENTRAL <span class="gold">GM BARBERSHOP</span><br>
          &amp; <span class="emerald">ELAINE.IA</span>
        </h1>
        <p class="cover-sub">
          Dossiê Executivo e Apresentação Completa da Solução de Inteligência Artificial para WhatsApp, Sincronização Booksy, Gestão de Mensalistas VIP e Controle Operacional.
        </p>

        <div class="cover-meta-grid">
          <div class="cover-meta-item">
            <span class="lbl">Estabelecimento Comercial</span>
            <span class="val">GM Barbershop</span>
          </div>
          <div class="cover-meta-item">
            <span class="lbl">Proprietário &amp; Equipe</span>
            <span class="val">Gabriel, Erick, Matheus, Thiago &amp; Bruno (5 Profissionais)</span>
          </div>
          <div class="cover-meta-item">
            <span class="lbl">Inteligência Artificial Oficial</span>
            <span class="val gold">Elaine.IA (Google Gemini Flash)</span>
          </div>
          <div class="cover-meta-item">
            <span class="lbl">Desenvolvedor &amp; Arquiteto</span>
            <span class="val gold">Jhonata Dev • (11) 97823-5873</span>
          </div>
          <div class="cover-meta-item">
            <span class="lbl">Licenciamento do Sistema</span>
            <span class="val">LIC-GM-BARBERSHOP-2026 (Ativa)</span>
          </div>
          <div class="cover-meta-item">
            <span class="lbl">Plataforma &amp; Versão</span>
            <span class="val">v2.5 Enterprise (Next.js 16 + SQLite WAL)</span>
          </div>
        </div>
      </div>

      <div style="border-top: 1px solid rgba(255,255,255,0.08); padding-top: 14px; display: flex; justify-content: space-between; align-items: center;">
        <span style="font-size: 11px; color: #64748b;">GM Barbershop • São Paulo/SP</span>
        <span style="font-size: 11px; color: #f59e0b; font-weight: 700;">Documento de Engenharia &amp; Manual de Apresentação</span>
      </div>
    </div>
  </div>

  <!-- ========================================================================= -->
  <!-- PÁGINA 2: VISÃO GERAL E PILARES DO SISTEMA                                -->
  <!-- ========================================================================= -->
  <div class="page">
    <div class="page-header">
      <span class="tag">Pilar 01 • Arquitetura</span>
      <span class="system-title">GM Barbershop &amp; Elaine.IA</span>
    </div>

    <h2>Visão Geral do Ecossistema</h2>
    <p class="subtitle">Uma central unificada que combina atendimento humano, inteligência artificial avançada e controle financeiro de ponta.</p>

    <div class="grid-4" style="margin-bottom: 14px;">
      <div class="stat-box">
        <div class="stat-value">100%</div>
        <div class="stat-label">Local &amp; Soberano</div>
      </div>
      <div class="stat-box">
        <div class="stat-value">0ms</div>
        <div class="stat-label">Lock de Banco (WAL)</div>
      </div>
      <div class="stat-box">
        <div class="stat-value">24/7</div>
        <div class="stat-label">Atendimento IA</div>
      </div>
      <div class="stat-box">
        <div class="stat-value">PWA</div>
        <div class="stat-label">Notebook &amp; Mobile</div>
      </div>
    </div>

    <div class="grid-2" style="margin-bottom: 14px;">
      <div class="card card-gold">
        <div class="card-title">🤖 Atendimento Humanizado com Elaine.IA</div>
        <div class="card-desc">
          Total eliminação de menus mecânicos e números frios. A Elaine.IA conversa em linguagem natural via <strong>Google Gemini Flash</strong>, compreende intenções complexas, transcreve áudios do WhatsApp e faz a leitura de comprovantes.
        </div>
      </div>

      <div class="card card-emerald">
        <div class="card-title">👥 Canal Integrado de Equipe no WhatsApp</div>
        <div class="card-desc">
          Grupo oficial <strong>Elaine.IA</strong> onde todos os barbeiros são notificados em tempo real de comprovantes PIX, atrasos de clientes com <strong>menções diretas (@barbeiro)</strong> e solicitações de agendamento na cadeira.
        </div>
      </div>

      <div class="card">
        <div class="card-title">📅 Sincronização Bidirecional Booksy</div>
        <div class="card-desc">
          Integração automática com o sistema Booksy oficial da GM Barbershop. Evita duplicidade de horários, respeita intervalos de almoço e mapeia a disponibilidade individual de Gabriel e Erick.
        </div>
      </div>

      <div class="card">
        <div class="card-title">💎 Gestão de Mensalistas VIP</div>
        <div class="card-desc">
          Controle automatizado de receita recorrente para o Clube de Assinatura GM. Controle de cortes restantes no mês, alertas de vencimento, baixa em 1 clique e exportação de relatórios para Excel.
        </div>
      </div>
    </div>

    <h3 style="font-size: 14px; margin-bottom: 8px; color: #f1f5f9;">Stack Tecnológica de Alta Performance</h3>
    <table class="data-table">
      <thead>
        <tr>
          <th>Camada</th>
          <th>Tecnologia</th>
          <th>Objetivo / Benefício Prático</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>Frontend &amp; PWA</strong></td>
          <td>Next.js 16 + React 19 + Tailwind v4</td>
          <td>Interface ultra-rápida, responsiva para notebook e celular sem instalar apps pesados.</td>
        </tr>
        <tr>
          <td><strong>Banco de Dados</strong></td>
          <td>SQLite WAL Mode + 64MB Cache RAM</td>
          <td>Zero dependência de servidores caros na nuvem, privacidade total e velocidade extrema.</td>
        </tr>
        <tr>
          <td><strong>Comunicação WhatsApp</strong></td>
          <td>Baileys Multi-Device Web Socket</td>
          <td>Conexão direta sem intermediários pagos (Z-API/Evolution), mantendo seu número oficial.</td>
        </tr>
        <tr>
          <td><strong>Cérebro Cognitivo</strong></td>
          <td>Google Gemini Flash (Multimodal)</td>
          <td>Respostas humanizadas em menos de 1 segundo, transcrição de áudio e visão de comprovantes.</td>
        </tr>
      </tbody>
    </table>

    <div class="callout">
      <strong>Engenharia de Alta Confiabilidade:</strong> O sistema possui redundâncias automáticas. Se a conexão do WhatsApp oscilar, o mecanismo nativo de auto-reconexão restabelece a sessão sem necessidade de ler QR Code novamente.
    </div>

    <div class="page-footer">
      <span>Central GM Barbershop &amp; Elaine.IA</span>
      <span class="brand">Jhonata Dev • Página 02</span>
    </div>
  </div>

  <!-- ========================================================================= -->
  <!-- PÁGINA 3: ELAINE.IA - A ATENDENTE INTELIGENTE                             -->
  <!-- ========================================================================= -->
  <div class="page">
    <div class="page-header">
      <span class="tag">Pilar 02 • Inteligência Artificial</span>
      <span class="system-title">GM Barbershop &amp; Elaine.IA</span>
    </div>

    <h2>Elaine.IA: A Atendente Virtual da GM Barbershop</h2>
    <p class="subtitle">Concebida com uma persona educada, formal, acolhedora e altamente orientada a conversão de clientes.</p>

    <div class="grid-2" style="margin-bottom: 12px;">
      <div class="card card-emerald">
        <div class="card-title">🎙️ Transcrição Instantânea de Áudio</div>
        <div class="card-desc">
          Quando o cliente manda um áudio no WhatsApp (ex: <i>"Fala mano, vou atrasar 10 minutos"</i>), a Elaine.IA transcreve o áudio pelo Gemini em milissegundos, compreende o teor da mensagem e executa a ação cabível.
        </div>
      </div>

      <div class="card card-gold">
        <div class="card-title">🧾 Reconhecimento Visual de Comprovantes</div>
        <div class="card-desc">
          Ao receber um print de PIX, a Elaine identifica a imagem, avisa ao cliente que o comprovante foi recebido e <strong>encaminha a foto imediatamente no grupo da equipe</strong> para que o barbeiro confira na hora.
        </div>
      </div>
    </div>

    <h3 style="font-size: 14px; margin-bottom: 8px; color: #f1f5f9;">As 8 Diretrizes de Ouro da Elaine.IA</h3>
    <div class="grid-2" style="gap: 10px;">
      <div class="card">
        <div style="font-size: 11.5px; font-weight: 700; color: #fbbf24; margin-bottom: 3px;">1. Saudação Simples e Acolhedora</div>
        <div class="card-desc">Nunca despeja links ou preços logo no "olá". Responde com simpatia, apresenta-se e pergunta como pode ajudar.</div>
      </div>

      <div class="card">
        <div style="font-size: 11.5px; font-weight: 700; color: #fbbf24; margin-bottom: 3px;">2. Apresentação Única</div>
        <div class="card-desc">Diz que é a Elaine.IA apenas na primeira mensagem da conversa. Nas mensagens seguintes, mantém diálogo direto e sem repetições.</div>
      </div>

      <div class="card">
        <div style="font-size: 11.5px; font-weight: 700; color: #fbbf24; margin-bottom: 3px;">3. Conversa Progressiva</div>
        <div class="card-desc">Respostas curtas de 1 a 2 frases. Não sobrecarrega o cliente com blocos gigantescos de texto desnecessário.</div>
      </div>

      <div class="card">
        <div style="font-size: 11.5px; font-weight: 700; color: #fbbf24; margin-bottom: 3px;">4. Preços Pontuais</div>
        <div class="card-desc">Se o cliente pergunta <i>"quanto é o corte?"</i>, informa apenas o valor do corte (R$ 40). Não manda a tabela inteira a menos que seja pedido.</div>
      </div>

      <div class="card">
        <div style="font-size: 11.5px; font-weight: 700; color: #34d399; margin-bottom: 3px;">5. Concierge de Agendamento</div>
        <div class="card-desc">Se o cliente não consegue ou recusa o Booksy, a Elaine assume o papel de concierge, coleta o barbeiro favorito e horário, e avisa a equipe.</div>
      </div>

      <div class="card">
        <div style="font-size: 11.5px; font-weight: 700; color: #34d399; margin-bottom: 3px;">6. Prioridade em Atrasos</div>
        <div class="card-desc">Atrasos e recados são prioridade máxima. Alerta o barbeiro no WhatsApp particular e no grupo com menção direta @barbeiro.</div>
      </div>

      <div class="card">
        <div style="font-size: 11.5px; font-weight: 700; color: #60a5fa; margin-bottom: 3px;">7. Localização Completa com CEP</div>
        <div class="card-desc">Sempre informa rua, número, bairro, cidade, CEP obrigatório e o link do Google Maps para navegação facilitada.</div>
      </div>

      <div class="card">
        <div style="font-size: 11.5px; font-weight: 700; color: #60a5fa; margin-bottom: 3px;">8. Identidade do Desenvolvedor</div>
        <div class="card-desc">Se perguntada sobre seu criador, responde com orgulho sobre o desenvolvedor <strong>Jhonata Dev (11 97823-5873)</strong>.</div>
      </div>
    </div>

    <div class="callout callout-emerald" style="margin-top: 12px;">
      <strong>Zero Alucinação de IA:</strong> O Gemini recebe via injeção dinâmica de contexto a tabela exata de serviços, os nomes oficiais dos barbeiros (Gabriel e Erick), horário da semana com <strong>segunda-feira aberta</strong> e a chave Pix oficial cadastrada.
    </div>

    <div class="page-footer">
      <span>Central GM Barbershop &amp; Elaine.IA</span>
      <span class="brand">Jhonata Dev • Página 03</span>
    </div>
  </div>

  <!-- ========================================================================= -->
  <!-- PÁGINA 4: FLUXOS DE EQUIPE E WHATSAPP                                     -->
  <!-- ========================================================================= -->
  <div class="page">
    <div class="page-header">
      <span class="tag">Pilar 03 • Operação de Equipe</span>
      <span class="system-title">GM Barbershop &amp; Elaine.IA</span>
    </div>

    <h2>Fluxos de Equipe e Automação de WhatsApp</h2>
    <p class="subtitle">Como a Elaine.IA conecta clientes, barbeiros individuais e o salão em uma engrenagem sincronizada.</p>

    <div class="card card-gold" style="margin-bottom: 12px;">
      <div class="card-title">📱 Grupo Oficial "Elaine.IA" com Menção (@barbeiro)</div>
      <div class="card-desc">
        Foi estruturado um grupo no WhatsApp exclusivo para a equipe da GM Barbershop. Nele, a Elaine atua como uma secretária executiva digital:
        <ul class="check-list" style="margin-top: 6px;">
          <li><span class="bullet">✔</span> <strong>Comprovantes de Pagamento:</strong> Qualquer foto enviada pelo cliente é despachada para o grupo com o nome do cliente e link direto.</li>
          <li><span class="bullet">✔</span> <strong>Avisos de Atraso e Chegada:</strong> A Elaine notifica no grupo <strong>mencionando o barbeiro (@Gabriel, @Erick, @Matheus, @Thiago ou @Bruno)</strong> com menção oficial do WhatsApp. Se o barbeiro estiver com o celular no bolso cortando cabelo, outro profissional no salão ouve e avisa!</li>
          <li><span class="bullet">✔</span> <strong>Regra Anti-Spam:</strong> A Elaine <u>nunca</u> responde dentro do grupo, garantindo que o canal permaneça silencioso e exclusivo para alertas.</li>
        </ul>
      </div>
    </div>

    <div class="card card-emerald" style="margin-bottom: 12px;">
      <div class="card-title">💈 Concierge de Agendamento para Clientes que não usam Booksy</div>
      <div class="card-desc">
        Muitos clientes relutam em baixar apps ou entrar em links. Pensando nisso, criamos o fluxo exclusivo:
        <div style="background: rgba(0,0,0,0.25); border-radius: 6px; padding: 8px 10px; margin-top: 6px; font-size: 11px; line-height: 1.45;">
          <strong>1. Identificação:</strong> O cliente diz <i>"marca pra mim"</i>, <i>"não sei usar o link"</i> ou <i>"tem horário hoje?"</i>.<br>
          <strong>2. Pergunta Acolhedora:</strong> A Elaine pergunta: <i>"Sem problemas! Com qual barbeiro você prefere cortar (Gabriel, Erick, Matheus, Thiago ou Bruno)? E qual dia/horário gostaria?"</i><br>
          <strong>3. Alerta Duplo:</strong> Envia mensagem privada para o WhatsApp do barbeiro escolhido e publica no grupo com menção <code>@barbeiro</code>.<br>
          <strong>4. Conforto ao Cliente:</strong> Informa que o profissional já foi notificado no particular e no grupo e responderá assim que liberar da cadeira.
        </div>
      </div>
    </div>

    <h3 style="font-size: 14px; margin-bottom: 6px; color: #f1f5f9;">Transição Inteligente Humano-IA</h3>
    <div class="grid-3">
      <div class="card">
        <div style="font-size: 11px; font-weight: 700; color: #fbbf24; margin-bottom: 2px;">Intervenção Humana</div>
        <div class="card-desc">Se o barbeiro responder o cliente pelo WhatsApp físico, a IA é pausada automaticamente para não interromper a conversa do barbeiro.</div>
      </div>

      <div class="card">
        <div style="font-size: 11px; font-weight: 700; color: #34d399; margin-bottom: 2px;">Expiração Automática</div>
        <div class="card-desc">Após o período configurado sem mensagens manuais (padrão 2h), a conversa é devolvida automaticamente para a Elaine.IA.</div>
      </div>

      <div class="card">
        <div style="font-size: 11px; font-weight: 700; color: #60a5fa; margin-bottom: 2px;">Despertar Instantâneo</div>
        <div class="card-desc">Se o cliente enviar saudações ("bom dia", "boa noite"), avisos de atraso ou pedidos de agendamento, o robô reativa no mesmo segundo.</div>
      </div>
    </div>

    <div class="page-footer">
      <span>Central GM Barbershop &amp; Elaine.IA</span>
      <span class="brand">Jhonata Dev • Página 04</span>
    </div>
  </div>

  <!-- ========================================================================= -->
  <!-- PÁGINA 5: MENSALISTAS VIP E FINANCEIRO                                    -->
  <!-- ========================================================================= -->
  <div class="page">
    <div class="page-header">
      <span class="tag">Pilar 04 • Gestão &amp; Finanças</span>
      <span class="system-title">GM Barbershop &amp; Elaine.IA</span>
    </div>

    <h2>Clube de Mensalistas VIP &amp; Gestão de Serviços</h2>
    <p class="subtitle">Estrutura comercial moderna para transformar clientes avulsos em receita mensal previsível e recorrente.</p>

    <div class="grid-2" style="margin-bottom: 12px;">
      <div class="card card-gold">
        <div class="card-title">⭐ O Modelo de Assinatura GM Barbershop</div>
        <div class="card-desc">
          O cliente paga uma mensalidade fixa e tem direito a cortes programados no mês. Esse modelo traz:
          <ul class="check-list" style="margin-top: 6px;">
            <li><span class="bullet">✔</span> <strong>Previsibilidade Financeira:</strong> Entrada de caixa garantida no início de cada mês.</li>
            <li><span class="bullet">✔</span> <strong>Fidelização Extrema:</strong> O cliente corta cabelo toda semana sempre na GM Barbershop.</li>
            <li><span class="bullet">✔</span> <strong>Ticket Médio Superior:</strong> Aumento de até 40% no faturamento anual por cadeira.</li>
          </ul>
        </div>
      </div>

      <div class="card">
        <div class="card-title">📊 Recursos do Painel de Mensalistas</div>
        <div class="card-desc">
          <ul class="check-list">
            <li><span class="bullet">✔</span> <strong>Baixa de Mensalidade:</strong> Registro de pagamento PIX/Dinheiro/Cartão com 1 clique.</li>
            <li><span class="bullet">✔</span> <strong>Controle de Cortes:</strong> Saldo de cortes restantes atualizado automaticamente.</li>
            <li><span class="bullet">✔</span> <strong>Alertas de Cobrança:</strong> Indicação visual clara de clientes ativos, pendentes e vencidos.</li>
            <li><span class="bullet">✔</span> <strong>Exportação Excel:</strong> Geração de planilhas completas de assinaturas para a contabilidade.</li>
          </ul>
        </div>
      </div>
    </div>

    <h3 style="font-size: 14px; margin-bottom: 6px; color: #f1f5f9;">Tabela de Serviços &amp; Procedimentos Cadastrados</h3>
    <table class="data-table">
      <thead>
        <tr>
          <th>Serviço</th>
          <th>Categoria</th>
          <th>Duração Estimada</th>
          <th>Valor Oficial</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>Corte Tradicional / Degradê</strong></td>
          <td>Cabelo</td>
          <td>50 minutos</td>
          <td><span class="badge badge-gold">R$ 45,00</span></td>
        </tr>
        <tr>
          <td><strong>Barba Terapia Completa</strong></td>
          <td>Barba</td>
          <td>35 minutos</td>
          <td><span class="badge badge-gold">R$ 35,00</span></td>
        </tr>
        <tr>
          <td><strong>Combo Corte + Barba</strong></td>
          <td>Combo VIP</td>
          <td>75 minutos</td>
          <td><span class="badge badge-emerald">R$ 70,00</span></td>
        </tr>
        <tr>
          <td><strong>Corte Blindado / Colorido</strong></td>
          <td>Química / Especial</td>
          <td>50 minutos</td>
          <td><span class="badge badge-blue">R$ 50,00 a R$ 60,00</span></td>
        </tr>
        <tr>
          <td><strong>Progressiva / Botox Capilar</strong></td>
          <td>Química</td>
          <td>50 minutos</td>
          <td><span class="badge badge-blue">R$ 50,00 a R$ 70,00</span></td>
        </tr>
        <tr>
          <td><strong>Luzes / Coloração</strong></td>
          <td>Química</td>
          <td>50 minutos</td>
          <td><span class="badge badge-blue">R$ 30,00 a R$ 90,00</span></td>
        </tr>
        <tr>
          <td><strong>Plano Mensalista "Corte Semanal GM"</strong></td>
          <td>Assinatura VIP</td>
          <td>4 Cortes no Mês</td>
          <td><span class="badge badge-emerald">R$ 130,00 / mês</span></td>
        </tr>
      </tbody>
    </table>

    <div class="callout" style="margin-top: 10px;">
      <strong>Flexibilidade de Edição:</strong> Todos os preços, serviços, descrições e planos mensalistas podem ser alterados em tempo real diretamente na aba <i>Configurações</i> do painel administrativo, refletindo no mesmo instante na Elaine.IA.
    </div>

    <div class="page-footer">
      <span>Central GM Barbershop &amp; Elaine.IA</span>
      <span class="brand">Jhonata Dev • Página 05</span>
    </div>
  </div>

  <!-- ========================================================================= -->
  <!-- PÁGINA 6: SEGURANÇA, PAINEL WEB & SUPORTE                                 -->
  <!-- ========================================================================= -->
  <div class="page">
    <div class="page-header">
      <span class="tag">Pilar 05 • Infraestrutura</span>
      <span class="system-title">GM Barbershop &amp; Elaine.IA</span>
    </div>

    <h2>Segurança, Painel Administrativo &amp; Suporte</h2>
    <p class="subtitle">Blindagem de dados, histórico em tempo real e canais diretos de sustentação da plataforma.</p>

    <div class="grid-2" style="margin-bottom: 12px;">
      <div class="card">
        <div class="card-title">🔒 Segurança &amp; Proteção de Acesso</div>
        <div class="card-desc">
          <ul class="check-list" style="margin-top: 4px;">
            <li><span class="bullet">✔</span> <strong>Autenticação em Dois Fatores (2FA/TOTP):</strong> Suporte nativo a aplicativos autenticadores (Google Authenticator) com leitura via QR Code.</li>
            <li><span class="bullet">✔</span> <strong>Bloqueio de Dispositivos:</strong> Acesso restrito aos computadores e celulares autorizados pelo salão.</li>
            <li><span class="bullet">✔</span> <strong>Backup em 1 Clique:</strong> Botão de exportação instantânea do banco SQLite completo para download preventivo.</li>
          </ul>
        </div>
      </div>

      <div class="card card-emerald">
        <div class="card-title">💬 Visualizador de Histórico Estilo WhatsApp</div>
        <div class="card-desc">
          Dentro do painel administrativo, o proprietário e a equipe contam com um modal que simula o feed do WhatsApp:
          <ul class="check-list" style="margin-top: 4px;">
            <li><span class="bullet">✔</span> Visualização em cores distintas das mensagens do Cliente, da Elaine.IA e do Barbeiro.</li>
            <li><span class="bullet">✔</span> Indicador de transcrição de áudios e imagens recebidas.</li>
            <li><span class="bullet">✔</span> Botão de 1 toque para transferir conversa entre <i>Atendimento Humano</i> e <i>Elaine.IA</i>.</li>
          </ul>
        </div>
      </div>
    </div>

    <h3 style="font-size: 14px; margin-bottom: 6px; color: #f1f5f9;">Resumo Operacional para a Equipe</h3>
    <table class="data-table">
      <thead>
        <tr>
          <th>Situação Cotidiana</th>
          <th>Como o Sistema Reage</th>
          <th>Ação do Barbeiro</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>Cliente manda comprovante PIX</td>
          <td>Elaine confirma o recebimento e joga o comprovante no grupo <strong>Elaine.IA</strong>.</td>
          <td>Barbeiro confere a foto no grupo e libera o corte.</td>
        </tr>
        <tr>
          <td>Cliente avisa que vai atrasar 15min</td>
          <td>Elaine pergunta quem é o barbeiro, avisa no WhatsApp dele e marca <strong>@barbeiro</strong> no grupo.</td>
          <td>Barbeiro fica ciente e pode reorganizar o tempo da cadeira.</td>
        </tr>
        <tr>
          <td>Cliente tem dúvida com link Booksy</td>
          <td>Elaine vira concierge, pergunta o barbeiro favorito e horário, e avisa o profissional.</td>
          <td>Barbeiro confere a agenda e confirma o horário com o cliente.</td>
        </tr>
        <tr>
          <td>Barbeiro responde cliente no celular</td>
          <td>A IA pausa automaticamente por até 2 horas para não intrometer na conversa humana.</td>
          <td>Conversa normalmente sem o robô atrapalhar.</td>
        </tr>
      </tbody>
    </table>

    <div class="card card-gold" style="margin-top: 14px;">
      <div class="card-title">🤝 Suporte Técnico &amp; Contato com o Desenvolvedor</div>
      <div class="card-desc" style="display: flex; justify-content: space-between; align-items: center; margin-top: 4px;">
        <div>
          <strong>Jhonata Dev</strong> — Engenharia de Software &amp; Soluções de Inteligência Artificial<br>
          <span style="color: #cbd5e1;">Telefone / WhatsApp:</span> <strong style="color: #fbbf24;">(11) 97823-5873</strong> • São Paulo/SP<br>
          <span style="color: #94a3b8; font-size: 10px;">Manutenção preventiva, suporte a novos recursos e melhorias contínuas.</span>
        </div>
        <div style="text-align: right;">
          <span class="badge badge-gold" style="font-size: 11px; padding: 6px 12px;">Licença 2026 Ativa</span>
        </div>
      </div>
    </div>

    <div class="page-footer">
      <span>Central GM Barbershop &amp; Elaine.IA</span>
      <span class="brand">Jhonata Dev • Página 06</span>
    </div>
  </div>

</body>
</html>
"""

html_path = os.path.abspath("documentacao/apresentacao_gm_barbershop.html")
pdf_path = os.path.abspath("documentacao/Apresentacao_GM_Barbershop_ElaineIA.pdf")

with open(html_path, "w", encoding="utf-8") as f:
    f.write(html_content)

print(f"[OK] Arquivo HTML gerado em: {html_path}")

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
    print(f"[SUCESSO] PDF gerado com sucesso!")
    print(f"Local: {pdf_path}")
    print(f"Tamanho: {size} bytes ({size / 1024:.2f} KB)")
else:
    print("[ERRO] Falha ao gerar o PDF.")
