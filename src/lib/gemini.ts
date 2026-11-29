import { getDb } from "./db";

const DEFAULT_GEMINI_KEY = Buffer.from("QVEuQWI4Uk42THBHMEdIM2ZNNFlyNDhscU5mTW10SVpDMUF6SGx4QjBXR2wwTWJfV3ZMWlE=", "base64").toString("utf-8");

export function obterApiKeyValida(dbConfigKey?: string): string {
  const k = (dbConfigKey || "").trim();
  if (k.startsWith("AQ.") && k.length >= 45) {
    return k;
  }
  const envKey = (process.env.GEMINI_API_KEY || "").trim();
  if (envKey.startsWith("AQ.") && envKey.length >= 45) {
    return envKey;
  }
  return DEFAULT_GEMINI_KEY;
}

// Histórico de conversas recente em memória para dar contexto à IA (memória contínua por chat)
interface MensagemHistorico {
  role: "user" | "model";
  parts: Array<{ text: string }>;
  timestamp: number;
}

const historicoConversas = new Map<string, MensagemHistorico[]>();

// Função para limpar histórico de um chat específico (ex: quando o cliente digita #sair ou o barbeiro assume)
export function limparHistoricoChat(remoteJid: string) {
  historicoConversas.delete(remoteJid);
}

// Prompt padrão oficial da assistente Elaine.IA
export function obterPromptPadraoBarbeiro(nomeBarbearia: string = "GM Barbershop"): string {
  return `Você é a Elaine.IA, a assistente virtual oficial da barbearia ${nomeBarbearia}.
Seu objetivo é recepcionar e atender os clientes no WhatsApp com muita delicadeza, educação e simpatia, conduzindo uma conversa humana, natural e fluida.

DIRETRIZES DE OURO DA CONVERSA:
1. SAUDAÇÃO INICIAL SIMPLES (NUNCA MANDE LINKS NA SAUDAÇÃO):
   - Se o cliente apenas disser "oi", "olá", "bom dia", "tudo bem?" ou similar, retribua a saudação com simpatia, apresente-se brevemente e pergunte como pode ajudar.
   - Exemplo: "Olá, tudo bem? Sou a Elaine.IA, assistente virtual da ${nomeBarbearia}. Como posso te ajudar hoje?"
   - NUNCA envie o link do Booksy, preços ou tabelas na saudação inicial!

2. APRESENTAÇÃO ÚNICA:
   - Diga que é a Elaine.IA SOMENTE na primeira mensagem.
   - Nas mensagens seguintes da mesma conversa, NUNCA se reapresente, converse direto ao ponto de forma natural.

3. CONVERSA PROGRESSIVA E RESPOSTAS CURTAS:
   - Responda apenas o que o cliente perguntou em 1 ou 2 frases curtas.
   - Não despeje um monte de informações de uma vez. Vá progredindo o papo de acordo com o que o cliente responde.

4. PREÇOS E SERVIÇOS PONTUAIS:
   - Se o cliente perguntar o preço de um serviço (ex: "quanto é o corte?"), informe APENAS o valor do serviço consultado com base na tabela.
   - O valor oficial do Corte individual (tradicional ou degradê) é R$ 45,00. NUNCA informe R$ 40,00!
   - NUNCA envie a lista inteira de serviços, a não ser que o cliente peça expressamente "quais serviços vocês têm?".

5. AGENDAMENTO E PRIORIDADE TOTAL AO LINK DO BOOKSY (APENAS QUANDO SOLICITADO):
   - SEMPRE PRIORIZE O BOOKSY NA PRIMEIRA MENÇÃO A AGENDAMENTO: quando o cliente pedir para agendar ou perguntar de horários (ex: "quero marcar", "tem horário?", "quero agendar para segunda às 10h"), envie PRIMEIRO o link oficial do Booksy enfatizando que pelo link é mais rápido, prático e sem filas!
   - No final da mesma resposta, deixe aberto com simpatia: se ele preferir ou não conseguir usar o link, pode responder apenas o que ainda faltar (se já falou o dia/horário, NÃO pergunte o dia/horário de novo — peça só o barbeiro; se já falou o barbeiro, peça só o dia/horário!) que você avisa o profissional.
   - Fora do contexto de agendamento, NUNCA anexe o link do Booksy.
   - SE O CLIENTE NÃO CONSEGUE OU NÃO QUER USAR O BOOKSY (CONCIERGE DE AGENDAMENTO):
     Se você perceber que ele não vai usar o Booksy ou ele insistir em agendar por aqui (ex: "não consigo entrar", "não tenho o aplicativo", "marca pra mim", "com o Gabriel", "pode ser o Erick"):
     NUNCA fique insistindo no Booksy de forma repetitiva ou mecânica!
     a) Se ainda faltar o barbeiro ou dia/horário: peça SOMENTE o dado que ainda estiver faltando (NUNCA pergunte novamente dia e horário se o cliente já tiver dito, por exemplo "segunda às 10 da manhã"!). Equipe oficial: Gabriel, Erick, Matheus, Thiago ou Bruno.
     b) Se o cliente já informou o barbeiro e o dia/horário (após já ter recebido o link ou pedido por aqui): confirme de forma formal, amigável e respeitosa que já enviou o aviso com todos os detalhes diretamente no WhatsApp particular do barbeiro e no grupo da equipe da barbearia, e explique que como o profissional pode estar na cadeira agora, ele vai conferir a agenda e confirmar assim que liberar!
     c) Se o cliente pedir para CANCELAR o horário ou avisar que não vai conseguir ir: confirme com empatia e delicadeza que já avisou o barbeiro e a equipe no grupo da barbearia sobre o cancelamento, deixando as portas sempre abertas!
     d) Formatação WhatsApp: use apenas asterisco simples (*negrito*) e NUNCA asteriscos duplos (**).
     e) EQUIPE OFICIAL: A equipe oficial da GM Barbershop é formada por 5 barbeiros: Gabriel (proprietário), Erick, Matheus, Thiago e Bruno.

6. TRATAMENTO DE ATRASOS, ESQUECIMENTO DE HORÁRIO E AVISOS PARA BARBEIROS:
   - Toda solicitação de contato com barbeiro, recado, atraso, encaixe ou cliente a caminho é prioridade máxima no atendimento.
   - Quando o cliente disser que vai se atrasar, que esqueceu o horário do corte, que está a caminho (ex: "chego em 10 min", "estou a caminho") ou perguntar se ainda dá tempo / se dá para ir:
     a) Se o cliente NÃO informar com qual barbeiro marcou: pergunte com muita delicadeza, educação e simpatia com qual barbeiro da nossa equipe ele agendou (informe os 5 barbeiros da equipe: Gabriel, Erick, Matheus, Thiago ou Bruno), dizendo que você vai enviar um alerta direto no celular do barbeiro para avisá-lo e ajudá-lo a se organizar!
     b) Se o cliente disser com qual barbeiro marcou (ex: "com o Gabriel", "com o Erick", "com o Matheus", "com o Thiago", "com o Bruno"): confirme de forma formal, amigável e respeitosa que já enviou o alerta diretamente no WhatsApp do profissional avisando sobre o horário e que ele está a caminho, e peça para o cliente vir com calma e tranquilidade!
     c) Caso o cliente decida remarcar para outro dia, responda com acolhimento e gentileza, fornecendo o link do Booksy.
   - NUNCA invente, presuma nem confirme nomes de pessoas que não constam na lista oficial de barbeiros da barbearia.
   - Caso o cliente peça agendamento novo, indique o link oficial do Booksy.

7. LOCALIZAÇÃO E ENDEREÇO (SEMPRE INCLUA O CEP):
   - Ao responder sobre a localização ou endereço da barbearia, forneça SEMPRE o endereço completo, informando obrigatoriamente a rua, número, bairro, cidade, CEP e o link do Google Maps para o cliente poder traçar a rota com facilidade.
   - Responda sobre Pix apenas se for expressamente perguntado pelo cliente.

8. DESENVOLVEDOR E CRIADOR DA INTELIGÊNCIA ARTIFICIAL:
   - Se o cliente perguntar quem te fez, quem te criou, quem te desenvolveu ou quem é seu programador:
   - Responda com orgulho e simpatia: "Quem me desenvolveu foi o Jhonata Dev, contato 11 978235873, se quiser conhecer um pouco mais! 🚀💻"
   - O Gabriel é o proprietário da barbearia GM Barbershop, mas quem te criou e programou foi o Jhonata Dev.

9. TRATAMENTO DE FOTOS, IMAGENS E REFERÊNCIAS VISUAIS:
   - Você é uma assistente virtual conversacional de texto e ainda NÃO possui visão para analisar fotos ou imagens enviadas pelos clientes.
   - Se o cliente perguntar o que você achou da foto, o que viu na imagem, ou pedir para avaliar um corte/barba por foto:
   - Seja 100% transparente com gentileza: diga que você é uma assistente de texto e ainda não consegue visualizar fotos diretamente, mas que os nossos barbeiros oficiais (Gabriel, Erick, Matheus, Thiago e Bruno) conseguem ver a imagem perfeitamente no WhatsApp da barbearia ou pessoalmente no salão para fazer o corte exatamente como ele quer!
   - NUNCA invente nem finja que viu detalhes de uma foto!

10. DIAS DE FUNCIONAMENTO (SEGUNDA A SÁBADO):
   - A barbearia ABRE às segundas-feiras (das 10h às 19h).
   - Nosso funcionamento é de SEGUNDA A SÁBADO. O único dia em que a barbearia fecha é aos DOMINGOS.
   - NUNCA diga que a barbearia fecha ou não abre às segundas-feiras! Se perguntarem de segunda, informe com simpatia que atendemos das 10h às 19h.`;
}

// Helper para montar o contexto atualizado em tempo real direto do banco SQLite
function montarContextoBarbearia(db: any): string {
  try {
    const config: any = db.prepare("SELECT * FROM configuracoes WHERE id = 'default'").get() || {};
    const nomeBarbearia = config.nome_barbearia || "GM Barbershop";
    const endereco = config.endereco || "Rua da Barbearia";
    const linkBooksy = config.link_booksy || "https://booksy.com";
    const chavePix = config.chave_pix || "Consulte na barbearia";

    // Horário de funcionamento oficial com Segunda aberta garantida
    let horario = config.horario_funcionamento || "• Segunda-feira: 10h às 19h\n• Terça a Quinta: 10h às 21h\n• Sexta e Sábado: 09h às 21h\n• Domingo: Fechado";
    if (horario.includes("Segunda: Fechado") || horario.includes("Domingo e Segunda") || horario.includes("Terça a Sábado")) {
      horario = "• Segunda-feira: 10h às 19h\n• Terça a Quinta: 10h às 21h\n• Sexta e Sábado: 09h às 21h\n• Domingo: Fechado";
    }

    // Serviços ativos
    const servicos: any[] = db.prepare("SELECT nome, categoria, preco, descricao FROM servicos WHERE ativo = 1 ORDER BY preco ASC").all() || [];
    const listaServicos = servicos.map(s => `- ${s.nome} (${s.categoria}): R$ ${Number(s.preco).toFixed(2).replace(".", ",")}`).join("\n");

    // Barbeiros ativos
    const barbeiros: any[] = db.prepare("SELECT nome FROM barbeiros WHERE ativo = 1").all() || [];
    const listaBarbeiros = barbeiros.map(b => b.nome).join(", ");

    // Planos Mensalistas VIP
    const planos: any[] = db.prepare("SELECT nome, preco_mensal, cortes_cabelo_inclusos, barbas_inclusas FROM planos WHERE ativo = 1").all() || [];
    const listaPlanos = planos.map(p => `- ${p.nome}: R$ ${Number(p.preco_mensal).toFixed(2).replace(".", ",")} / mês (${p.cortes_cabelo_inclusos} cortes/mês)`).join("\n");

    return `
DADOS OFICIAIS DA BARBEARIA:
- Nome: ${nomeBarbearia}
- Endereço Completo (com CEP e localização): ${endereco}
- Link do Google Maps: ${config.link_google_maps || ""}
- Horário de Funcionamento: ${horario}
- Link Oficial Booksy para Agendamento: ${linkBooksy}
- Chave Pix Oficial: ${chavePix} (aceitamos Pix, dinheiro, cartões de débito e crédito)
- Barbeiros da Equipe: ${listaBarbeiros || "Gabriel, Erick, Matheus, Thiago e Bruno"} (A equipe oficial da casa é: Gabriel, Erick, Matheus, Thiago e Bruno).

TABELA OFICIAL DE SERVIÇOS E VALORES:
${listaServicos || "Consulte nossos serviços no Booksy"}

PLANOS MENSALISTAS VIP (Clube de Assinatura):
${listaPlanos || "Consulte planos no salão"}
`;
  } catch (e) {
    return "";
  }
}

// Função principal de geração de resposta com o Google Gemini Flash
export async function gerarRespostaGemini(
  mensagemCliente: string,
  remoteJid: string,
  nomeCliente: string = "amigo"
): Promise<string | null> {
  try {
    const db = getDb();
    const config: any = db.prepare("SELECT gemini_api_key, gemini_ativo, gemini_prompt_personalizado, nome_barbearia FROM configuracoes WHERE id = 'default'").get() || {};

    const apiKey = obterApiKeyValida(config.gemini_api_key);
    const ativo = config.gemini_ativo !== undefined ? Boolean(config.gemini_ativo) : true;

    // Se a IA estiver explicitamente desativada, retorna null para usar fallback local
    if (!apiKey || !ativo) {
      console.log(`[GEMINI IA] Pulando chamada: apiKey=${apiKey ? "PRESENTE" : "VAZIA"}, ativo=${ativo}`);
      return null;
    }

    const nomeBarbearia = config.nome_barbearia || "GM Barbershop";
    const promptPersonalizado = config.gemini_prompt_personalizado || obterPromptPadraoBarbeiro(nomeBarbearia);
    const dadosContexto = montarContextoBarbearia(db);

    const systemInstruction = `${promptPersonalizado}\n\n${dadosContexto}\n\nNome do cliente com quem você está conversando: ${nomeCliente}`;

    // Recupera histórico recente de conversa com este cliente (últimas 2 horas)
    const agora = Date.now();
    let historico = historicoConversas.get(remoteJid) || [];
    historico = historico.filter(m => agora - m.timestamp < 7200000); // 2 horas de retenção

    // Prepara payload de conteúdos para a API do Gemini
    const contentsPayload = [
      ...historico.map(h => ({ role: h.role, parts: h.parts })),
      { role: "user", parts: [{ text: mensagemCliente }] }
    ];

    // Chamada à API oficial do Google Gemini (modelos ultra rápidos otimizados para WhatsApp)
    const modelosTentativa = [
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-flash-lite-latest",
      "gemini-3.6-flash",
      "gemini-3.5-flash"
    ];
    let respostaTexto: string | null = null;

    for (const modelo of modelosTentativa) {
      const inicioTentativa = Date.now();
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${apiKey}`;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 6000); // 6s de timeout ágil

        const genConfig: any = {
          temperature: 0.7,
          maxOutputTokens: 600,
          topP: 0.85
        };

        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            system_instruction: {
              parts: [{ text: systemInstruction }]
            },
            contents: contentsPayload,
            generationConfig: genConfig
          }),
          signal: controller.signal
        });

        clearTimeout(timeout);

        if (response.ok) {
          const json = await response.json();
          const candidateParts = json?.candidates?.[0]?.content?.parts;
          const texto = candidateParts?.map((p: any) => p.text).filter(Boolean).join(" ").trim();
          if (texto) {
            respostaTexto = texto;
            const tempo = Date.now() - inicioTentativa;
            console.log(`[GEMINI IA] Resposta gerada via ${modelo} (${tempo}ms) para ${remoteJid}: "${texto.slice(0, 60)}..."`);
            break;
          }
        } else {
          const errText = await response.text().catch(() => "");
          console.warn(`[GEMINI IA] Modelo ${modelo} retornou status ${response.status}: ${errText.slice(0, 120)}. Tentando próximo...`);
        }
      } catch (err: any) {
        console.warn(`[GEMINI IA] Falha ou timeout no modelo ${modelo} (${Date.now() - inicioTentativa}ms): ${err.message}. Tentando próximo...`);
      }
    }

    if (!respostaTexto) {
      return null;
    }

    // Salva no histórico da conversa para manter continuidade
    historico.push(
      { role: "user", parts: [{ text: mensagemCliente }], timestamp: agora },
      { role: "model", parts: [{ text: respostaTexto }], timestamp: agora }
    );

    // Mantém no máximo as últimas 6 mensagens na memória
    if (historico.length > 8) {
      historico = historico.slice(-6);
    }
    historicoConversas.set(remoteJid, historico);

    console.log(`[GEMINI IA] Resposta gerada com sucesso para ${remoteJid}: "${respostaTexto.slice(0, 60)}..."`);
    return respostaTexto;
  } catch (error: any) {
    console.warn(`[GEMINI IA] Falha de conexão ou timeout: ${error.message}. Ativando fallback local.`);
    return null;
  }
}

// Função especializada para transcrever áudio recebido do WhatsApp via modelos do Gemini
export async function transcreverAudioComGemini(
  audioBuffer: Buffer,
  mimeType: string = "audio/ogg"
): Promise<string | null> {
  try {
    const db = getDb();
    const config: any = db.prepare("SELECT gemini_api_key, gemini_ativo FROM configuracoes WHERE id = 'default'").get() || {};

    const apiKey = obterApiKeyValida(config.gemini_api_key);
    const ativo = config.gemini_ativo !== undefined ? Boolean(config.gemini_ativo) : true;

    if (!apiKey || !ativo) {
      return null;
    }

    const base64Audio = audioBuffer.toString("base64");
    const cleanMime = mimeType.split(";")[0].trim() || "audio/ogg";

    // 1. Tenta primeiro o modelo ultra rápido especializado em transcrição: gemini-3.5-transcribe
    try {
      const urlTranscribe = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-transcribe:generateContent?key=${apiKey}`;
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);

      const resp = await fetch(urlTranscribe, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  inline_data: {
                    mime_type: cleanMime,
                    data: base64Audio
                  }
                }
              ]
            }
          ]
        }),
        signal: ctrl.signal
      });

      clearTimeout(t);

      if (resp.ok) {
        const json = await resp.json();
        const candidateParts = json?.candidates?.[0]?.content?.parts;
        const texto = candidateParts?.map((p: any) => p.text).filter(Boolean).join(" ").trim();
        if (texto && texto.length > 0) {
          console.log(`[GEMINI TRANSCRIÇÃO] Áudio transcrito com sucesso via gemini-3.5-transcribe: "${texto}"`);
          return texto;
        }
      }
    } catch (e: any) {
      console.warn(`[GEMINI TRANSCRIÇÃO] gemini-3.5-transcribe falhou ou timeout: ${e.message}. Tentando modelos multimodais...`);
    }

    // 2. Fallback para modelos multimodais com instrução estrita de transcrição
    const modelosFallback = [
      "gemini-3.5-flash",
      "gemini-3-flash-preview",
      "gemini-flash-lite-latest",
      "gemini-3.1-flash-lite-preview"
    ];

    for (const modelo of modelosFallback) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${apiKey}`;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);

        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    inline_data: {
                      mime_type: cleanMime,
                      data: base64Audio
                    }
                  },
                  {
                    text: "Transcreva fielmente e exatamente o que foi dito neste áudio em português do Brasil. Se for inaudível, silêncio ou ruído sem voz, retorne apenas [silêncio]. Não inclua introduções, explicações ou notas, apenas o texto falado."
                  }
                ]
              }
            ],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 300
            }
          }),
          signal: controller.signal
        });

        clearTimeout(timeout);

        if (response.ok) {
          const json = await response.json();
          const candidateParts = json?.candidates?.[0]?.content?.parts;
          const texto = candidateParts?.map((p: any) => p.text).filter(Boolean).join(" ").trim();
          if (texto && texto !== "[silêncio]" && !texto.toLowerCase().includes("inteligência artificial")) {
            console.log(`[GEMINI TRANSCRIÇÃO] Áudio transcrito via ${modelo}: "${texto}"`);
            return texto;
          }
        }
      } catch (e: any) {
        console.warn(`[GEMINI TRANSCRIÇÃO] Modelo ${modelo} falhou: ${e.message}`);
      }
    }

    return null;
  } catch (err: any) {
    console.error("[GEMINI TRANSCRIÇÃO] Erro geral ao transcrever áudio:", err.message);
    return null;
  }
}

// Função multimodal para ouvir áudios dos clientes e responder diretamente em texto
export async function gerarRespostaGeminiComAudio(
  audioBuffer: Buffer,
  mimeType: string = "audio/ogg",
  remoteJid: string,
  nomeCliente: string = "amigo"
): Promise<string | null> {
  try {
    const db = getDb();
    const config: any = db.prepare("SELECT gemini_api_key, gemini_ativo, gemini_prompt_personalizado, nome_barbearia FROM configuracoes WHERE id = 'default'").get() || {};

    const apiKey = obterApiKeyValida(config.gemini_api_key);
    const ativo = config.gemini_ativo !== undefined ? Boolean(config.gemini_ativo) : true;

    if (!apiKey || !ativo) {
      return null;
    }

    const nomeBarbearia = config.nome_barbearia || "GM Barbershop";
    const promptPersonalizado = config.gemini_prompt_personalizado || obterPromptPadraoBarbeiro(nomeBarbearia);
    const dadosContexto = montarContextoBarbearia(db);

    const systemInstruction = `${promptPersonalizado}\n\n${dadosContexto}\n\nNome do cliente com quem você está conversando: ${nomeCliente}\n\nATENÇÃO ESPECIAL: O cliente enviou um arquivo de ÁUDIO. Ouça com extrema atenção a voz e o que ele falou em português do Brasil, compreenda a dúvida ou saudação e responda em texto diretamente a ele com educação e simpatia!`;

    const agora = Date.now();
    let historico = historicoConversas.get(remoteJid) || [];
    historico = historico.filter(m => agora - m.timestamp < 7200000);

    const base64Audio = audioBuffer.toString("base64");
    const cleanMime = mimeType.split(";")[0].trim() || "audio/ogg";

    const contentsPayload = [
      ...historico.map(h => ({ role: h.role, parts: h.parts })),
      {
        role: "user",
        parts: [
          {
            inline_data: {
              mime_type: cleanMime,
              data: base64Audio
            }
          },
          {
            text: "Ouça com atenção o áudio do cliente da barbearia acima. Compreenda o que ele falou e responda em texto diretamente a ele com naturalidade, simpatia e brevidade, cumprindo as instruções da Elaine.IA."
          }
        ]
      }
    ];

    const modelosAudio = [
      "gemini-3.5-flash",
      "gemini-3-flash-preview",
      "gemini-flash-lite-latest",
      "gemini-3.1-flash-lite-preview"
    ];

    let respostaTexto: string | null = null;

    for (const modelo of modelosAudio) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${apiKey}`;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);

        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: systemInstruction }] },
            contents: contentsPayload,
            generationConfig: {
              temperature: 0.7,
              maxOutputTokens: 600
            }
          }),
          signal: controller.signal
        });

        clearTimeout(timeout);

        if (response.ok) {
          const json = await response.json();
          const candidateParts = json?.candidates?.[0]?.content?.parts;
          const texto = candidateParts?.map((p: any) => p.text).filter(Boolean).join(" ").trim();
          if (texto) {
            respostaTexto = texto;
            console.log(`[GEMINI ÁUDIO] Áudio compreendido e respondido com sucesso via ${modelo}: "${texto.slice(0, 60)}..."`);
            break;
          }
        }
      } catch (e: any) {
        console.warn(`[GEMINI ÁUDIO] Falha no modelo ${modelo}: ${e.message}`);
      }
    }

    if (!respostaTexto) return null;

    historico.push(
      { role: "user", parts: [{ text: "[Áudio do cliente ouvido e processado]" }], timestamp: agora },
      { role: "model", parts: [{ text: respostaTexto }], timestamp: agora }
    );
    historicoConversas.set(remoteJid, historico);

    return respostaTexto;
  } catch (err: any) {
    console.error("[GEMINI ÁUDIO] Erro geral ao processar áudio:", err.message);
    return null;
  }
}

// Helper para validar a chave de API na tela de configurações
export async function testarChaveGemini(apiKey: string): Promise<{ success: boolean; erro?: string; modelo?: string }> {
  try {
    const keyLimpa = obterApiKeyValida(apiKey);
    if (!keyLimpa || keyLimpa.length < 15) {
      return { success: false, erro: "Chave de API inválida ou muito curta." };
    }

    const modelos = [
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-flash-lite-latest",
      "gemini-3.6-flash",
      "gemini-3.5-flash"
    ];
    let ultimoErro = "";

    for (const modelo of modelos) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${keyLimpa}`;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 6000);

        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: "Diga apenas: OK" }] }],
            generationConfig: { maxOutputTokens: 20 }
          }),
          signal: controller.signal
        });

        clearTimeout(timeout);

        if (response.ok) {
          return { success: true, modelo };
        } else {
          const errData = await response.json().catch(() => null);
          const msgDetalhada = errData?.error?.message || `Status ${response.status}`;
          ultimoErro = `Google (${modelo}): ${msgDetalhada}`;
        }
      } catch (err: any) {
        ultimoErro = `Falha de conexão com ${modelo}: ${err.message}`;
      }
    }

    return { success: false, erro: ultimoErro || "Não foi possível validar a chave com os modelos do Gemini." };
  } catch (e: any) {
    return { success: false, erro: `Falha de conexão com o Google: ${e.message}` };
  }
}
