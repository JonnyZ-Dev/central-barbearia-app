import path from "path";
import fs from "fs";
import QRCode from "qrcode";
import pino from "pino";
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  downloadMediaMessage
} from "@whiskeysockets/baileys";
import { NodeCache } from "@cacheable/node-cache";
import { getDb } from "./db";
import {
  gerarRespostaGemini,
  transcreverAudioComGemini,
  gerarRespostaGeminiComAudio,
  limparHistoricoChat
} from "./gemini";
import { iniciarAgendadorSincronizacaoBooksy } from "./booksy-sync";
import { formatarTelefoneBR } from "./formatters";

const AUTH_DIR = path.join(process.cwd(), "database", "auth_info_baileys");

let sock: any = null;
let currentQr: string | null = null;
let connectionStatus: "DESCONECTADO" | "AGUARDANDO_QR" | "CONECTADO" = "DESCONECTADO";
let connectedNumber: string | null = null;
let isConnecting = false;

// Controle de concorrência e deduplicação absoluta de mensagens (anti-spam / anti-loop)
const mensagensProcessadas = new Set<string>();

interface MensagemBufferizada {
  texto: string;
  ehAudio: boolean;
  ehImagem: boolean;
  pushName?: string;
  senderPn?: string;
  participantPn?: string;
  rawMsg?: any;
}

interface ChatBufferState {
  mensagens: MensagemBufferizada[];
  timer: NodeJS.Timeout | null;
  processando: boolean;
}

// Fila e buffer inteligente com debounce por chat (agrupa mensagens consecutivas e nunca descarta)
const chatBuffers = new Map<string, ChatBufferState>();

// Cache em memória para resolução instantânea entre LID e Telefone real (bidirecional para TODOS os clientes)
const lidToPhoneMap = new Map<string, string>();
const phoneToLidMap = new Map<string, string>();

// Timestamp da última intervenção humana ativa por chat/telefone (impede race condition durante resposta da IA)
const ultimaIntervencaoHumanaEm = new Map<string, number>();

// Controle de mensagens enviadas pelo próprio robô (para diferenciar de mensagens enviadas por humanos no celular)
const mensagensEnviadasPeloRobo = new Set<string>();

// Sistema Anti-Spam de Duas Pontas para Alertas de Barbeiros:
// 1. Por cliente/intenção: evita disparo duplicado da mesma mensagem em até 45 segundos (sem bloquear troca de horário ou cancelamento)
// 2. Por barbeiro: controle horário de carga por profissional
const ultimosAlertasPorCliente = new Map<string, { timestamp: number; texto: string }>();
const ultimosAlertasPorBarbeiro = new Map<string, number[]>();
const INTERVALO_COOLDOWN_CLIENTE_MS = 45 * 1000; // 45 segundos para mesma intenção/texto
const MAX_ALERTAS_HORA_BARBEIRO = 10; // Máximo 10 alertas por hora por barbeiro
const JANELA_HORA_BARBEIRO_MS = 60 * 60 * 1000; // 1 hora

// Cache de JID oficial do WhatsApp por telefone do barbeiro (trata 8 vs 9 dígitos no Brasil)
const barbeiroJidCache = new Map<string, string>();

// Memória do último barbeiro escolhido ou atendido por cliente (para cancelamentos e follow-ups sem repetir o nome)
const ultimoBarbeiroPorCliente = new Map<string, { barbeiroId: string; timestamp: number }>();

// Rastreamento recente do envio do link do Booksy por cliente (evita insistência mecânica e orienta a transição para o barbeiro)
const ultimosEnviosBooksyPorCliente = new Map<string, number>();
const JANELA_BOOKSY_RECENTE_MS = 30 * 60 * 1000; // 30 minutos

// Rastreamento inteligente de clientes que comunicaram atraso/imprevisto e a IA perguntou o nome do barbeiro
const clientesAguardandoBarbeiroAtraso = new Map<string, {
  timestamp: number;
  textoOriginal: string;
}>();

// Rastreamento inteligente de clientes que solicitaram agendamento pelo WhatsApp (armazena dados já informados para não repetir perguntas)
const clientesAguardandoBarbeiroAgendamento = new Map<string, {
  timestamp: number;
  textoOriginal: string;
  barbeiroId?: string;
  temDiaHorario?: boolean;
  aguardandoConfirmacaoDireta?: boolean;
}>();

// =========================================================================
// CANAL OFICIAL DA EQUIPE (GRUPO ELAINE.IA NO WHATSAPP)
// Canal exclusivo para envio de notificações, alertas de atraso, avisos e comprovantes.
// A IA NUNCA responde a nenhuma mensagem enviada dentro de grupos.
// =========================================================================
let jidGrupoNotificacoesCache: string | null = null;
let nomeGrupoNotificacoesCache: string | null = null;

export async function obterGrupoNotificacoesJid(): Promise<string | null> {
  // 1. Checa cache na memória
  if (jidGrupoNotificacoesCache) return jidGrupoNotificacoesCache;

  // 2. Checa configuração persistida no SQLite
  try {
    const db = getDb();
    const cfg: any = db.prepare("SELECT id_grupo_notificacoes, nome_grupo_notificacoes FROM configuracoes WHERE id = 'default'").get();
    if (cfg?.id_grupo_notificacoes) {
      jidGrupoNotificacoesCache = cfg.id_grupo_notificacoes;
      nomeGrupoNotificacoesCache = cfg.nome_grupo_notificacoes || "Elaine.IA";
      return jidGrupoNotificacoesCache;
    }
  } catch (e) {}

  // 3. Se ainda não encontrado, busca ativamente nos grupos do WhatsApp via Baileys
  if (!sock) return null;
  try {
    const grupos = await (sock as any).groupFetchAllParticipating();
    if (grupos) {
      for (const [jid, meta] of Object.entries(grupos as Record<string, any>)) {
        const nome = (meta?.subject || "").trim();
        const nomeNorm = nome.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        if (nomeNorm.includes("elaine") || nomeNorm.includes("equipe") || nomeNorm.includes("barbearia") || nomeNorm.includes("barbeiro")) {
          jidGrupoNotificacoesCache = jid;
          nomeGrupoNotificacoesCache = nome;
          console.log(`[GRUPO ELAINE.IA] Grupo oficial identificado automaticamente: "${nome}" (${jid})`);
          try {
            const db = getDb();
            db.prepare("UPDATE configuracoes SET id_grupo_notificacoes = ?, nome_grupo_notificacoes = ? WHERE id = 'default'").run(jid, nome);
          } catch (e) {}
          return jid;
        }
      }
    }
  } catch (err: any) {
    console.warn("[GRUPO ELAINE.IA] Erro ao buscar grupos no WhatsApp:", err.message);
  }
  return null;
}

export function definirGrupoNotificacoesManual(jid: string, nome: string = "Elaine.IA") {
  jidGrupoNotificacoesCache = jid;
  nomeGrupoNotificacoesCache = nome;
  try {
    const db = getDb();
    db.prepare("UPDATE configuracoes SET id_grupo_notificacoes = ?, nome_grupo_notificacoes = ? WHERE id = 'default'").run(jid, nome);
    console.log(`[GRUPO ELAINE.IA] Grupo de notificações definido manualmente: "${nome}" (${jid})`);
  } catch (e) {}
}

export async function listarGruposWhatsApp(): Promise<any[]> {
  if (!sock) return [];
  try {
    const grupos = await (sock as any).groupFetchAllParticipating();
    if (!grupos) return [];
    return Object.entries(grupos).map(([jid, meta]: [string, any]) => ({
      jid,
      nome: meta?.subject || "Grupo sem nome",
      participantes: meta?.participants?.length || 0,
      criacao: meta?.creation ? meta.creation * 1000 : null
    }));
  } catch (err: any) {
    console.warn("[WHATSAPP GRUPOS] Erro ao listar grupos:", err.message);
    return [];
  }
}

export async function sincronizarGrupoElaine(forcar: boolean = false): Promise<{ jid: string; nome: string } | null> {
  if (forcar) {
    jidGrupoNotificacoesCache = null;
  }
  const jid = await obterGrupoNotificacoesJid();
  if (jid) {
    return {
      jid,
      nome: nomeGrupoNotificacoesCache || "Elaine.IA"
    };
  }
  return null;
}

export function ehMensagemDePagamentoPix(texto: string): boolean {
  if (!texto) return false;
  const t = texto.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
  return (
    t.includes("fiz o pix") ||
    t.includes("mandei o pix") ||
    t.includes("enviei o pix") ||
    t.includes("mandei o comprovante") ||
    t.includes("enviei o comprovante") ||
    t.includes("segue o comprovante") ||
    t.includes("comprovante em anexo") ||
    t.includes("comprovante do pix") ||
    t.includes("comprovante") ||
    t.includes("ja paguei") ||
    t.includes("ja fiz o pix") ||
    t.includes("pago no pix") ||
    t.includes("ta pago") ||
    t.includes("ta transferido") ||
    t.includes("transferi") ||
    t.includes("pix enviado") ||
    t.includes("pix feito") ||
    t.includes("transferencia feita") ||
    t.includes("valor enviado") ||
    t.includes("mandei ai")
  );
}

// =========================================================================
// ENCAMINHAMENTO OFICIAL DE COMPROVANTES AO GRUPO ELAINE.IA
// =========================================================================
export async function encaminharComprovanteAoGrupoElaine({
  rawMsg,
  remoteJid,
  nomeCliente,
  telefoneCliente,
  legendaTexto,
  tipoMidia
}: {
  rawMsg?: any;
  remoteJid: string;
  nomeCliente: string;
  telefoneCliente: string;
  legendaTexto?: string;
  tipoMidia?: "imagem" | "documento" | "video" | "texto";
}): Promise<boolean> {
  try {
    let grupoJid = await obterGrupoNotificacoesJid();
    if (!grupoJid && sock) {
      const sync = await sincronizarGrupoElaine(true);
      if (sync?.jid) grupoJid = sync.jid;
    }
    if (!grupoJid || !sock) {
      console.warn("[GRUPO ELAINE] Grupo de notificações não configurado ou WhatsApp desconectado.");
      return false;
    }

    const horaAviso = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    const numLimpo = String(telefoneCliente || remoteJid).replace(/\D/g, "");
    const telLink = numLimpo.length <= 11 && !numLimpo.startsWith("55") ? `55${numLimpo}` : numLimpo;
    const telFormatado = formatarTelefoneBR(telLink);

    const titulo = (tipoMidia === "texto")
      ? "💳 *AVISO DE PIX / PAGAMENTO INFORMADO PELO CLIENTE!* 💈"
      : "📸 *NOVO COMPROVANTE RECEBIDO DO CLIENTE!* 💈";

    const detalheMensagem = legendaTexto && !legendaTexto.startsWith("📷 [") && !legendaTexto.startsWith("🎙️ [")
      ? `\n💬 *Mensagem/Legenda do Cliente:* "${legendaTexto}"`
      : "";

    const legendaAlerta = `${titulo}\n\n👤 *Cliente:* ${nomeCliente}\n📱 *WhatsApp:* ${telFormatado}\n🔗 *Conversa Direta:* https://wa.me/${telLink}\n⏰ *Horário:* ${horaAviso}${detalheMensagem}\n\n_Comprovante recebido no WhatsApp da barbearia. Barbeiros, favor conferir o recebimento no banco!_`;

    let bufferMidia: Buffer | null = null;
    if (rawMsg) {
      try {
        bufferMidia = await downloadMediaMessage(
          rawMsg,
          "buffer",
          {},
          {
            logger: pino({ level: "silent" }),
            reuploadRequest: sock?.updateMediaMessage
          }
        );
      } catch (errDownload) {
        console.warn("[GRUPO ELAINE] Não foi possível fazer o download do buffer da mídia:", errDownload);
      }
    }

    if (bufferMidia && bufferMidia.length > 0) {
      let m = rawMsg?.message || rawMsg;
      while (m?.ephemeralMessage?.message || m?.viewOnceMessage?.message || m?.viewOnceMessageV2?.message || m?.documentWithCaptionMessage?.message) {
        m = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m.documentWithCaptionMessage?.message;
      }

      if (m?.documentMessage || tipoMidia === "documento") {
        const doc = m?.documentMessage;
        await sock.sendMessage(grupoJid, {
          document: bufferMidia,
          mimetype: doc?.mimetype || "application/pdf",
          fileName: doc?.fileName || `comprovante_${nomeCliente.toLowerCase().replace(/\s+/g, "_")}.pdf`,
          caption: legendaAlerta
        });
      } else if (m?.videoMessage || tipoMidia === "video") {
        await sock.sendMessage(grupoJid, {
          video: bufferMidia,
          caption: legendaAlerta
        });
      } else {
        await sock.sendMessage(grupoJid, {
          image: bufferMidia,
          caption: legendaAlerta
        });
      }
    } else {
      // Se não há buffer (ou aviso em texto), envia como mensagem de texto
      await sock.sendMessage(grupoJid, { text: legendaAlerta });
    }

    console.log(`[GRUPO ELAINE] Comprovante de ${nomeCliente} (${telLink}) encaminhado com sucesso ao grupo ${grupoJid}`);
    return true;
  } catch (err) {
    console.error("[GRUPO ELAINE] Erro ao encaminhar comprovante ao grupo:", err);
    return false;
  }
}

// Cache oficial para retries do Baileys persistente na RAM (sobrevive a reconexões do socket)
const msgRetryCounterCache = new NodeCache({ stdTTL: 3600, useClones: false }) as any;
const placeholderResendCache = new NodeCache({ stdTTL: 3600, useClones: false }) as any;

// Cache em memória e SQLite de mensagens para responder instantaneamente a retries de criptografia do WhatsApp
const mensagensCacheStore = new Map<string, any>();

function salvarMensagemNoCache(id: string, remoteJid: string | undefined, message: any) {
  if (!id || !message) return;
  try {
    const rawMsg = message?.message || message;
    mensagensCacheStore.set(id, rawMsg);
    if (remoteJid) {
      mensagensCacheStore.set(`${remoteJid}:${id}`, rawMsg);
    }
    if (mensagensCacheStore.size > 2000) {
      const firstKey = mensagensCacheStore.keys().next().value;
      if (firstKey) mensagensCacheStore.delete(firstKey);
    }

    try {
      const db = getDb();
      const tsReal = Number(rawMsg?.messageTimestamp) ? Number(rawMsg.messageTimestamp) * 1000 : Date.now();
      db.prepare(`
        INSERT OR REPLACE INTO bot_mensagens_cache (id, remote_jid, message_json, criado_em)
        VALUES (?, ?, ?, ?)
      `).run(id, remoteJid || "", JSON.stringify(rawMsg), tsReal);

      if (Math.random() < 0.02) {
        db.prepare(`
          DELETE FROM bot_mensagens_cache 
          WHERE id NOT IN (
            SELECT id FROM bot_mensagens_cache ORDER BY criado_em DESC LIMIT 1000
          )
        `).run();
      }
    } catch (e) {}
  } catch (err) {}
}

async function recuperarMensagemDoCache(key: any): Promise<any> {
  if (!key?.id) return undefined;
  const id = key.id;
  const remoteJid = key.remoteJid;

  // 1. Tenta recuperar da RAM pela chave composta
  if (remoteJid && mensagensCacheStore.has(`${remoteJid}:${id}`)) {
    const raw = mensagensCacheStore.get(`${remoteJid}:${id}`);
    return raw?.message || raw;
  }

  // 2. Tenta recuperar da RAM pelo ID simples
  if (mensagensCacheStore.has(id)) {
    const raw = mensagensCacheStore.get(id);
    return raw?.message || raw;
  }

  // 3. Se não achou na RAM, busca no SQLite persistente
  try {
    const db = getDb();
    const row: any = db.prepare("SELECT message_json FROM bot_mensagens_cache WHERE id = ?").get(id);
    if (row?.message_json) {
      const parsed = JSON.parse(row.message_json);
      mensagensCacheStore.set(id, parsed);
      return parsed?.message || parsed;
    }
  } catch (e) {}

  return undefined;
}

// Cache em memória de conversas em atendimento humano (robô em pausa)
const atendimentosHumanosCache = new Map<string, {
  numero: string;
  nome: string;
  motivo: string;
  iniciadoEm: string;
  expiraEm: number;
}>();

// Helper estrito para comandos explícitos de retorno da IA durante pausa humana
// IMPORTANTE: Saudações comuns ("oi", "opa", "boa tarde") e palavras de barbearia ("corte", "barba", "horário")
// NÃO podem furar o bloqueio humano enquanto o barbeiro está conversando!
export function ehComandoReativarBot(texto: string): boolean {
  const t = (texto || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (!t) return false;

  const comandosExplicitos = new Set([
    "/ia",
    "/retomar",
    "/liberar",
    "#ativar",
    "#reativar",
    "#sair",
    "#voltar",
    "#elaine",
    "#robo",
    "cancelar espera"
  ]);

  return comandosExplicitos.has(t);
}

// Identifica se a pausa foi criada automaticamente pelo bot (handoff aguardando barbeiro)
// ou por intervenção humana real (barbeiro conversando no celular/Web/painel)
function ehMotivoAutomaticoRobo(motivo?: string | null): boolean {
  const m = (motivo || "").trim().toLowerCase();
  return (
    m.startsWith("agendamento direto solicitado") ||
    m.startsWith("agendamento solicitado") ||
    m.startsWith("atraso comunicado") ||
    m.startsWith("solicitação direcionada") ||
    m.startsWith("solicitacao direcionada")
  );
}

// Vincula bidirecionalmente @lid <-> telefone real para qualquer cliente ou mensagem fromMe
function vincularLidEPhoneDeMensagem(remoteJid: string, msgKey?: any): string {
  const extraPn = String(msgKey?.senderPn || msgKey?.participantPn || msgKey?.remoteJidAlt || "").replace(/\D/g, "");
  const extraLid = String(msgKey?.participantLid || msgKey?.senderLid || "").trim();
  const numJid = remoteJid.replace(/\D/g, "");
  const isLid = remoteJid.endsWith("@lid") || numJid.length >= 14;

  let telefoneConhecido = extraPn;

  if (isLid && extraPn.length >= 8) {
    lidToPhoneMap.set(remoteJid, extraPn);
    lidToPhoneMap.set(numJid, extraPn);
    phoneToLidMap.set(extraPn, remoteJid);
    phoneToLidMap.set(`${extraPn}@s.whatsapp.net`, remoteJid);
    phoneToLidMap.set(extraPn.slice(-8), remoteJid);
  } else if (!isLid && numJid.length >= 8) {
    telefoneConhecido = telefoneConhecido || numJid;
    if (extraLid) {
      const lidNorm = extraLid.includes("@") ? extraLid : `${extraLid}@lid`;
      const lidDigits = lidNorm.replace(/\D/g, "");
      lidToPhoneMap.set(lidNorm, numJid);
      if (lidDigits) lidToPhoneMap.set(lidDigits, numJid);
      phoneToLidMap.set(numJid, lidNorm);
      phoneToLidMap.set(`${numJid}@s.whatsapp.net`, lidNorm);
      phoneToLidMap.set(numJid.slice(-8), lidNorm);
    }
  }

  return telefoneConhecido;
}

function registrarIntervencaoHumanaTimestamp(remoteJid: string, numero?: string) {
  const agora = Date.now();
  const jidNorm = normalizarRemoteJid(remoteJid);
  const num = (numero || jidNorm).replace(/\D/g, "");
  ultimaIntervencaoHumanaEm.set(remoteJid, agora);
  ultimaIntervencaoHumanaEm.set(jidNorm, agora);
  if (num) {
    ultimaIntervencaoHumanaEm.set(num, agora);
    if (num.length >= 8) ultimaIntervencaoHumanaEm.set(num.slice(-8), agora);
  }
  if (lidToPhoneMap.has(remoteJid)) {
    const tel = lidToPhoneMap.get(remoteJid)!;
    ultimaIntervencaoHumanaEm.set(tel, agora);
    if (tel.length >= 8) ultimaIntervencaoHumanaEm.set(tel.slice(-8), agora);
  }
}

function humanoAssumiuApos(remoteJid: string, timestampInicio: number, numeroExtra?: string): boolean {
  if (!timestampInicio) return false;
  const jidNorm = normalizarRemoteJid(remoteJid);
  const num = (numeroExtra || jidNorm).replace(/\D/g, "");
  const chaves = [
    remoteJid,
    jidNorm,
    num,
    num.length >= 8 ? num.slice(-8) : "",
    lidToPhoneMap.get(remoteJid) || "",
    lidToPhoneMap.get(remoteJid)?.slice(-8) || ""
  ].filter(Boolean);

  for (const ch of chaves) {
    const ts = ultimaIntervencaoHumanaEm.get(ch);
    if (ts && ts > timestampInicio) return true;
  }
  return false;
}

// Normaliza o remoteJid do WhatsApp/Baileys removendo sufixos de dispositivo (:1, :2) e padronizando @s.whatsapp.net
export function normalizarRemoteJid(jid: string): string {
  if (!jid) return "";
  let j = jid.trim();
  if (j.endsWith("@g.us") || j.endsWith("@broadcast")) return j;

  // Se for apenas dígitos numéricos, adiciona o sufixo padrão
  if (/^\d+$/.test(j)) {
    j = `${j}@s.whatsapp.net`;
  }

  // Remove sufixo de multi-device (:1, :2, etc)
  j = j.replace(/:[0-9]+@/, "@");

  // Padroniza @c.us para @s.whatsapp.net
  j = j.replace("@c.us", "@s.whatsapp.net");

  return j;
}

// Detecta se a mensagem do cliente se refere a atraso, esquecimento de horário, perda de hora ou dúvida se dá pra ir
export function ehMensagemSobreAtraso(texto: string): boolean {
  if (!texto) return false;
  const t = texto.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return (
    t.includes("atraso") ||
    t.includes("atrasad") ||
    t.includes("vou atrasar") ||
    t.includes("vou me atrasar") ||
    t.includes("me atrasei") ||
    t.includes("atrasei") ||
    t.includes("esqueci q tinha corte") ||
    t.includes("esqueci que tinha corte") ||
    t.includes("esqueci do corte") ||
    t.includes("esqueci o horario") ||
    t.includes("esqueci meu horario") ||
    t.includes("perdi a hora") ||
    t.includes("perdi o horario") ||
    t.includes("perdi meu horario") ||
    t.includes("da pra ir ainda") ||
    t.includes("sera que da pra ir") ||
    t.includes("sera q da pra ir") ||
    t.includes("consigo ir ainda") ||
    t.includes("posso ir ainda") ||
    t.includes("da tempo ainda") ||
    t.includes("sera que da tempo") ||
    t.includes("pra eu chegar") ||
    t.includes("pra chegar") ||
    t.includes("to a caminho") ||
    t.includes("estou a caminho") ||
    t.includes("sobrar algum tempinho") ||
    t.includes("sobrar um tempinho") ||
    t.includes("sobrar um tempo") ||
    t.includes("sobrar vaga") ||
    t.includes("sobrar alguma vaga") ||
    t.includes("fico esperando") ||
    t.includes("esperando ai") ||
    t.includes("esperando la")
  );
}

// Detecta se a mensagem do cliente expressa vontade de agendar diretamente com a atendente virtual / WhatsApp ou dificuldade com Booksy
export function ehPedidoAgendamentoDireto(texto: string): boolean {
  if (!texto) return false;
  // Cancelamento nunca deve ser interpretado como um novo agendamento
  if (ehPedidoCancelamento(texto)) return false;

  const t = texto.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  // 1. Termos de agendamento combinados com dias, horários ou intenção
  const temVerboAgendamento = (
    t.includes("marca") ||
    t.includes("marcar") ||
    t.includes("agenda") ||
    t.includes("agendar") ||
    t.includes("cortar")
  );

  const temIntencaoOuData = (
    t.includes("quero") ||
    t.includes("consegue") ||
    t.includes("tem como") ||
    t.includes("da pra") ||
    t.includes("pra mim") ||
    t.includes("para mim") ||
    /\bai\b/.test(t) ||
    t.includes("por aqui") ||
    t.includes("direto") ||
    t.includes("segunda") ||
    t.includes("terca") ||
    t.includes("quarta") ||
    t.includes("quinta") ||
    t.includes("sexta") ||
    t.includes("sabado") ||
    t.includes("hoje") ||
    t.includes("amanha") ||
    t.includes("horario") ||
    t.includes("vaga") ||
    /\bas\s+\d{1,2}\b/.test(t) ||
    /\b\d{1,2}(?:h|:\d{2})\b/.test(t)
  );

  if (temVerboAgendamento && temIntencaoOuData) {
    return true;
  }

  // 2. Dificuldade ou recusa do Booksy / Link
  if (
    t.includes("booksy") ||
    t.includes("link") ||
    t.includes("app") ||
    t.includes("aplicativo")
  ) {
    if (
      t.includes("nao consigo") ||
      t.includes("nao sei") ||
      t.includes("nao abre") ||
      t.includes("nao tenho") ||
      t.includes("nao vou") ||
      t.includes("prefiro")
    ) {
      return true;
    }
  }

  // 3. Perguntas diretas sobre horário/vaga para determinado dia
  if (
    (t.includes("tem horario") || t.includes("tem vaga")) &&
    (t.includes("hoje") || t.includes("amanha") || t.includes("segunda") || t.includes("terca") || t.includes("quarta") || t.includes("quinta") || t.includes("sexta") || t.includes("sabado"))
  ) {
    return true;
  }

  return false;
}

// Verifica se o cliente já informou dia, turno ou horário na mensagem
export function temDiaOuHorarioInformado(texto: string): boolean {
  if (!texto) return false;
  const t = texto.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return Boolean(
    /\b(segunda|terca|quarta|quinta|sexta|sabado|domingo|hoje|amanha|depois de amanha|fim de semana|semana que vem)\b/.test(t) ||
    /\b\d{1,2}\s*(h|horas?|hs)\b/.test(t) ||
    /\b\d{1,2}:\d{2}\b/.test(t) ||
    /\bas\s+\d{1,2}\b/.test(t) ||
    /\b\d{1,2}\s+da\s+(manha|tarde|noite)\b/.test(t) ||
    /\b(de manha|pela manha|a tarde|de tarde|a noite|de noite|meio dia|meio-dia)\b/.test(t) ||
    /\bdia\s+\d{1,2}\b/.test(t)
  );
}

// Verifica se o cliente recusou expressamente usar o link/app Booksy ou pediu para agendar diretamente por aqui
export function ehRecusaExplicitaBooksy(texto: string): boolean {
  if (!texto) return false;
  const t = texto.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  if (
    t.includes("por aqui mesmo") ||
    t.includes("marca por aqui") ||
    t.includes("marcar por aqui") ||
    t.includes("agenda por aqui") ||
    t.includes("agendar por aqui") ||
    t.includes("faz por aqui") ||
    t.includes("prefiro por aqui") ||
    t.includes("prefiro aqui") ||
    t.includes("marca pra mim mesmo") ||
    t.includes("nao deu pelo link") ||
    t.includes("nao consegui pelo link") ||
    t.includes("nao consegui no link") ||
    t.includes("nao quero baixar") ||
    t.includes("nao quero usar o link")
  ) {
    return true;
  }

  if (t.includes("booksy") || t.includes("link") || t.includes("app") || t.includes("aplicativo")) {
    return (
      t.includes("nao consigo") ||
      t.includes("nao sei") ||
      t.includes("nao abre") ||
      t.includes("nao tenho") ||
      t.includes("nao vou") ||
      t.includes("nao quero") ||
      t.includes("nao da") ||
      t.includes("dificil") ||
      t.includes("travando") ||
      t.includes("prefiro")
    );
  }

  return false;
}

function clienteJaRecebeuBooksyRecentemente(remoteJid: string, db: any): boolean {
  const tsMem = ultimosEnviosBooksyPorCliente.get(remoteJid);
  if (tsMem && (Date.now() - tsMem) < JANELA_BOOKSY_RECENTE_MS) {
    return true;
  }

  try {
    const numLimpo = remoteJid.replace(/\D/g, "");
    const ultimos8 = numLimpo.length >= 8 ? numLimpo.slice(-8) : numLimpo;
    const limite = Date.now() - JANELA_BOOKSY_RECENTE_MS;
    const rows: any[] = db.prepare(
      `SELECT texto FROM historico_mensagens 
       WHERE (remote_jid = ? OR (? != '' AND numero LIKE '%' || ? || '%'))
         AND remetente = 'IA'
         AND criado_em >= ?
       ORDER BY criado_em DESC LIMIT 5`
    ).all(remoteJid, ultimos8, ultimos8, limite) || [];

    return rows.some(r => String(r.texto || "").toLowerCase().includes("booksy"));
  } catch (e) {
    return false;
  }
}

// Detecta se a mensagem do cliente é uma desistência ou cancelamento de horário agendado
export function ehPedidoCancelamento(texto: string): boolean {
  if (!texto) return false;
  const t = texto.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  // Evita confundir "não vou pelo link/booksy" com cancelamento de corte
  if ((t.includes("link") || t.includes("booksy") || t.includes("app")) && !t.includes("cancela") && !t.includes("cancelo") && !t.includes("desmarc") && !t.includes("desist")) {
    return false;
  }

  return (
    t.includes("cancela") ||
    t.includes("cancelo") ||
    t.includes("cancelar") ||
    t.includes("cancelamento") ||
    t.includes("desmarc") ||
    t.includes("nao quero mais") ||
    t.includes("nao vou conseguir") ||
    t.includes("nao vou poder") ||
    t.includes("nao vai dar") ||
    t.includes("nao da mais") ||
    t.includes("nao vai rolar") ||
    t.includes("desisto") ||
    t.includes("desistir") ||
    t.includes("tira meu nome") ||
    t.includes("libera o horario") ||
    t.includes("libera meu horario") ||
    t.includes("nao vou ir") ||
    t.includes("nao consigo ir") ||
    t.includes("nao posso ir")
  );
}

// Localiza se o texto menciona algum barbeiro da barbearia
export function encontrarBarbeiroPorTexto(texto: string, barbeirosAtivos: any[]): any | null {
  if (!texto || !Array.isArray(barbeirosAtivos) || barbeirosAtivos.length === 0) return null;
  const t = texto.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  for (const b of barbeirosAtivos) {
    const nomeLimpo = (b.nome || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const partes = nomeLimpo.split(/\s+/).filter((p: string) => p.length >= 3 && !["proprietario", "proprietaria", "barbeiro", "admin"].includes(p));
    for (const p of partes) {
      const pEsc = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (
        new RegExp(`\\b${pEsc}\\b`).test(t) ||
        (p === "erick" && /\beric[k]?\b|\berik\b/.test(t)) ||
        (p === "matheus" && /\bmat[h]?eus\b/.test(t)) ||
        (p === "thiago" && /\bt[h]?iago\b/.test(t))
      ) {
        return b;
      }
    }
  }
  return null;
}

function formatarListaBarbeiros(barbeirosAtivos: any[], conjuncao: "ou" | "e" = "ou", comNegrito: boolean = true): string {
  const nomes = barbeirosAtivos.map(b => {
    const primeiro = b.nome.split(" ")[0];
    return comNegrito ? `*${primeiro}*` : primeiro;
  });
  if (nomes.length === 0) return "nossa equipe";
  if (nomes.length === 1) return nomes[0];
  return `${nomes.slice(0, -1).join(", ")} ${conjuncao} ${nomes[nomes.length - 1]}`;
}

function registrarBarbeiroEscolhidoCliente(remoteJid: string, barbeiro: any) {
  if (!remoteJid || !barbeiro?.id) return;
  ultimoBarbeiroPorCliente.set(remoteJid, { barbeiroId: barbeiro.id, timestamp: Date.now() });
}

function resolverBarbeiroDoCliente(remoteJid: string, textoAtual: string, barbeirosAtivos: any[], db: any): any | null {
  if (!Array.isArray(barbeirosAtivos) || barbeirosAtivos.length === 0) return null;

  const noTexto = encontrarBarbeiroPorTexto(textoAtual, barbeirosAtivos);
  if (noTexto) return noTexto;

  const mem = ultimoBarbeiroPorCliente.get(remoteJid);
  if (mem && (Date.now() - mem.timestamp) < 12 * 60 * 60 * 1000) {
    const encontrado = barbeirosAtivos.find(b => b.id === mem.barbeiroId);
    if (encontrado) return encontrado;
  }

  try {
    const numLimpo = remoteJid.replace(/\D/g, "");
    const ultimos8 = numLimpo.length >= 8 ? numLimpo.slice(-8) : numLimpo;
    const atend: any = db.prepare(
      `SELECT motivo FROM atendimentos_humanos WHERE remote_jid = ? OR (? != '' AND numero LIKE '%' || ? || '%') LIMIT 1`
    ).get(remoteJid, ultimos8, ultimos8);
    if (atend?.motivo) {
      const noMotivo = encontrarBarbeiroPorTexto(atend.motivo, barbeirosAtivos);
      if (noMotivo) return noMotivo;
    }

    const msgsRecentes: any[] = db.prepare(
      `SELECT texto FROM historico_mensagens WHERE (remote_jid = ? OR (? != '' AND numero LIKE '%' || ? || '%')) ORDER BY criado_em DESC LIMIT 8`
    ).all(remoteJid, ultimos8, ultimos8) || [];
    for (const m of msgsRecentes) {
      const noHist = encontrarBarbeiroPorTexto(m.texto || "", barbeirosAtivos);
      if (noHist) return noHist;
    }
  } catch (e) {}

  return null;
}

function buscarContextoPedidoCliente(remoteJid: string, textoAtual: string, db: any): string {
  try {
    const numLimpo = remoteJid.replace(/\D/g, "");
    const ultimos8 = numLimpo.length >= 8 ? numLimpo.slice(-8) : numLimpo;
    const limiteTempo = Date.now() - 20 * 60 * 1000;
    const rows: any[] = db.prepare(
      `SELECT texto FROM historico_mensagens 
       WHERE (remote_jid = ? OR (? != '' AND numero LIKE '%' || ? || '%'))
         AND remetente = 'CLIENTE'
         AND criado_em >= ?
       ORDER BY criado_em DESC LIMIT 4`
    ).all(remoteJid, ultimos8, ultimos8, limiteTempo) || [];

    const partes = rows
      .map(r => String(r.texto || "").trim())
      .filter(Boolean)
      .reverse();

    if (!partes.some(p => p.toLowerCase() === textoAtual.trim().toLowerCase())) {
      partes.push(textoAtual.trim());
    }

    // Evita repetição e mantém contexto objetivo
    const unicos = Array.from(new Set(partes));
    return unicos.slice(-3).join(" | ") || textoAtual;
  } catch (e) {
    return textoAtual;
  }
}

// Resolve o JID oficial do WhatsApp do barbeiro (tratando números brasileiros com ou sem o dígito 9)
async function resolverJidBarbeiro(telefoneWhatsapp: string): Promise<{ jid: string | null; numeroMencao: string; digitos: string }> {
  let digitos = String(telefoneWhatsapp || "").replace(/\D/g, "");
  if (!digitos) return { jid: null, numeroMencao: "", digitos: "" };
  if (digitos.length <= 11 && !digitos.startsWith("55")) {
    digitos = "55" + digitos;
  }

  if (barbeiroJidCache.has(digitos)) {
    const cached = barbeiroJidCache.get(digitos)!;
    return { jid: cached, numeroMencao: cached.split("@")[0], digitos };
  }

  let jidResolvido = `${digitos}@s.whatsapp.net`;

  if (sock && connectionStatus === "CONECTADO") {
    try {
      const semDDI = digitos.startsWith("55") ? digitos.slice(2) : digitos;
      const candidatos: string[] = [];
      if (semDDI.length === 11) {
        const ddd = semDDI.slice(0, 2);
        const sem9 = semDDI.slice(3);
        candidatos.push(`+55${semDDI}`, `+55${ddd}${sem9}`);
      } else if (semDDI.length === 10) {
        const ddd = semDDI.slice(0, 2);
        const resto = semDDI.slice(2);
        candidatos.push(`+55${ddd}9${resto}`, `+55${semDDI}`);
      } else {
        candidatos.push(`+${digitos}`);
      }

      const res = await sock.onWhatsApp(...candidatos);
      if (Array.isArray(res)) {
        const encontrado = res.find((r: any) => r?.exists && r?.jid);
        if (encontrado?.jid) {
          jidResolvido = normalizarRemoteJid(encontrado.jid);
          barbeiroJidCache.set(digitos, jidResolvido);
          console.log(`[JID BARBEIRO] Resolvido no WhatsApp: ${digitos} -> ${jidResolvido}`);
        }
      }
    } catch (errResolve: any) {
      console.warn(`[JID BARBEIRO] Erro ao consultar onWhatsApp para ${digitos}:`, errResolve?.message);
    }
  }

  return { jid: jidResolvido, numeroMencao: jidResolvido.split("@")[0], digitos };
}

// Envia informativo oficial no grupo da equipe Elaine.IA com @menção e retry automático se cache estiver desatualizado
async function enviarAlertaNoGrupoElaine(textoInformativo: string, mentions: string[], tagLog: string): Promise<boolean> {
  if (!sock) {
    console.warn(`[${tagLog}] Socket WhatsApp desconectado ao enviar para o grupo.`);
    return false;
  }

  let grupoJid = await obterGrupoNotificacoesJid();
  if (!grupoJid) {
    const sync = await sincronizarGrupoElaine(true);
    if (sync?.jid) grupoJid = sync.jid;
  }

  if (!grupoJid) {
    console.warn(`[${tagLog}] Grupo Elaine.IA não encontrado no WhatsApp!`);
    return false;
  }

  try {
    await sock.sendMessage(grupoJid, { text: textoInformativo, mentions, linkPreview: null });
    console.log(`[${tagLog}] Mensagem enviada com sucesso ao grupo ${grupoJid} (menções: ${mentions.join(", ")})`);
    return true;
  } catch (errEnvio: any) {
    console.warn(`[${tagLog}] Erro ao enviar no grupo ${grupoJid} (${errEnvio?.message}). Tentando re-sincronizar grupo...`);
    try {
      jidGrupoNotificacoesCache = null;
      const syncNovo = await sincronizarGrupoElaine(true);
      if (syncNovo?.jid) {
        await sock.sendMessage(syncNovo.jid, { text: textoInformativo, mentions, linkPreview: null });
        console.log(`[${tagLog}] Reenvio com sucesso ao grupo ${syncNovo.jid}!`);
        return true;
      }
    } catch (errRetry: any) {
      console.error(`[${tagLog}] Falha definitiva ao enviar para o grupo:`, errRetry?.message);
    }
    return false;
  }
}

// Extrai texto limpo e tipo de qualquer formato de mensagem do Baileys (inclusive efêmeras, viewOnce, mídias)
export function extrairTextoEInfoMensagem(msg: any): { texto: string; tipo: "texto" | "audio" | "imagem" | "video" | "documento" } {
  if (!msg) return { texto: "", tipo: "texto" };

  let m = msg.message || msg;
  // Desembrulha mensagens aninhadas (efêmeras, viewOnce, documento com legenda)
  while (m?.ephemeralMessage?.message || m?.viewOnceMessage?.message || m?.viewOnceMessageV2?.message || m?.documentWithCaptionMessage?.message) {
    m = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m.documentWithCaptionMessage?.message;
  }

  let tipo: "texto" | "audio" | "imagem" | "video" | "documento" = "texto";
  if (m?.audioMessage) tipo = "audio";
  else if (m?.imageMessage) tipo = "imagem";
  else if (m?.videoMessage) tipo = "video";
  else if (m?.documentMessage) tipo = "documento";

  const texto = (
    m?.conversation ||
    m?.extendedTextMessage?.text ||
    m?.imageMessage?.caption ||
    m?.videoMessage?.caption ||
    m?.documentMessage?.caption ||
    (m?.audioMessage ? "🎙️ [Áudio do WhatsApp]" : "") ||
    (m?.imageMessage ? "📷 [Imagem / Foto]" : "") ||
    (m?.videoMessage ? "🎥 [Vídeo]" : "") ||
    ""
  ).trim();

  return { texto, tipo };
}

// Registra cada mensagem individual (do cliente, da IA ou do barbeiro) na tabela historico_mensagens
export function registrarMensagemNoHistorico(
  remoteJid: string,
  numero: string,
  remetente: "CLIENTE" | "IA" | "HUMANO",
  nome: string,
  texto: string,
  tipo: "texto" | "audio" | "imagem" | "video" | "documento" = "texto",
  timestamp?: number,
  msgId?: string
) {
  try {
    if (!remoteJid || !texto) return;
    const db = getDb();
    const agora = timestamp || Date.now();
    const textoLimpo = texto.trim();
    if (!textoLimpo) return;

    const numLimpo = (numero || remoteJid).replace(/\D/g, "");
    const ultimos8 = numLimpo.length >= 8 ? numLimpo.slice(-8) : numLimpo;
    const id = msgId || `msg_${agora}_${Math.random().toString(36).slice(2, 8)}`;

    // Prevenção de duplicatas: não insere se já existir mensagem com mesmo remetente e mesmo texto em até 3 horas
    const existente: any = db.prepare(`
      SELECT id FROM historico_mensagens 
      WHERE (remote_jid = ? OR numero = ? OR (? != '' AND numero LIKE '%' || ? || '%'))
        AND remetente = ? 
        AND TRIM(texto) = ?
        AND (id = ? OR ABS(criado_em - ?) < 10800000)
      LIMIT 1
    `).get(remoteJid, numLimpo, ultimos8, ultimos8, remetente, textoLimpo, id, agora);

    if (existente) {
      return; // Já cadastrada no histórico
    }

    const dataHora = new Date(agora).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

    db.prepare(`
      INSERT OR IGNORE INTO historico_mensagens (id, remote_jid, numero, remetente, nome, texto, tipo, criado_em, data_hora)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, remoteJid, numLimpo, remetente, nome || "", textoLimpo, tipo, agora, dataHora);
  } catch (err: any) {
    console.warn("[HISTORICO MSG] Erro ao registrar mensagem:", err.message);
  }
}

// Busca histórico completo de mensagens de um chat para visualização estilo WhatsApp no Dashboard
export function buscarHistoricoMensagens(remoteJid: string, numero?: string) {
  try {
    const db = getDb();
    const numLimpo = (numero || remoteJid).replace(/\D/g, "");
    const ultimos8 = numLimpo.length >= 8 ? numLimpo.slice(-8) : numLimpo;

    // 0. Limpeza preventiva de duplicatas históricas na tabela (mesmo remetente e mesmo texto no mesmo dia)
    try {
      db.prepare(`
        DELETE FROM historico_mensagens 
        WHERE rowid NOT IN (
          SELECT MIN(rowid) 
          FROM historico_mensagens 
          GROUP BY remote_jid, remetente, TRIM(texto), (criado_em / 86400000)
        )
      `).run();
    } catch (e) {}

    const mapaMsgs = new Map<string, any>();

    // 1. Consulta mensagens gravadas na tabela historico_mensagens
    const msgs: any[] = db.prepare(`
      SELECT * FROM historico_mensagens 
      WHERE remote_jid = ? 
         OR numero = ? 
         OR (? != '' AND numero LIKE '%' || ? || '%')
         OR (? != '' AND remote_jid LIKE '%' || ? || '%')
      ORDER BY criado_em ASC
      LIMIT 200
    `).all(remoteJid, numLimpo, ultimos8, ultimos8, ultimos8, ultimos8) || [];

    for (const m of msgs) {
      mapaMsgs.set(m.id, m);
    }

    // 2. Mescla com mensagens salvas em bot_mensagens_cache que ainda não estejam no histórico
    try {
      const cacheRows: any[] = db.prepare(`
        SELECT * FROM bot_mensagens_cache 
        WHERE remote_jid = ? OR remote_jid LIKE ?
        ORDER BY criado_em ASC
        LIMIT 100
      `).all(remoteJid, `%${ultimos8}%`) || [];

      for (const row of cacheRows) {
        try {
          const parsed = JSON.parse(row.message_json);
          const { texto, tipo } = extrairTextoEInfoMensagem(parsed);
          if (texto) {
            const remetente = (parsed?.key?.fromMe || parsed?.fromMe) ? "HUMANO" : "CLIENTE";
            const tsMsg = Number(parsed?.messageTimestamp) ? Number(parsed.messageTimestamp) * 1000 : Number(row.criado_em);
            const textoLimpo = texto.trim();

            let jaExiste = mapaMsgs.has(row.id) || (parsed?.key?.id && mapaMsgs.has(parsed.key.id));
            if (!jaExiste) {
              for (const existente of mapaMsgs.values()) {
                if (existente.remetente === remetente && (existente.texto || "").trim() === textoLimpo && Math.abs(Number(existente.criado_em) - tsMsg) < 10800000) {
                  jaExiste = true;
                  break;
                }
              }
            }

            if (!jaExiste) {
              const dataHora = new Date(tsMsg).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
              const item = {
                id: parsed?.key?.id || `cache_${row.id}`,
                remote_jid: remoteJid,
                numero: numLimpo,
                remetente,
                nome: remetente === "HUMANO" ? "Barbeiro" : (parsed?.pushName || "Cliente"),
                texto: textoLimpo,
                tipo,
                criado_em: tsMsg,
                data_hora: dataHora
              };
              mapaMsgs.set(item.id, item);

              try {
                db.prepare(`
                  INSERT OR IGNORE INTO historico_mensagens (id, remote_jid, numero, remetente, nome, texto, tipo, criado_em, data_hora)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                `).run(item.id, remoteJid, numLimpo, remetente, item.nome, textoLimpo, tipo, tsMsg, dataHora);
              } catch (e) {}
            }
          }
        } catch (e) {}
      }
    } catch (e) {}

    // 3. Fallback complementar de conversas_whatsapp
    try {
      const conv: any = db.prepare("SELECT * FROM conversas_whatsapp WHERE remote_jid = ? OR numero = ?").get(remoteJid, numLimpo);
      if (conv && conv.ultima_mensagem) {
        const textoConv = conv.ultima_mensagem.trim();
        let jaExiste = false;
        for (const existente of mapaMsgs.values()) {
          if ((existente.texto || "").trim() === textoConv) {
            jaExiste = true;
            break;
          }
        }
        if (!jaExiste) {
          const dataHora = new Date(conv.atualizado_em || Date.now()).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
          mapaMsgs.set(`conv_${conv.atualizado_em}`, {
            id: `conv_${conv.atualizado_em}`,
            remote_jid: remoteJid,
            numero: numLimpo,
            remetente: conv.ultimo_remetente || "CLIENTE",
            nome: conv.nome || "Cliente",
            texto: textoConv,
            tipo: textoConv.includes("🎙️") ? "audio" : (textoConv.includes("📷") ? "imagem" : "texto"),
            criado_em: conv.atualizado_em || Date.now(),
            data_hora: dataHora
          });
        }
      }
    } catch (e) {}

    // 4. Ordena em ordem cronológica (criado_em ASC) e remove qualquer duplicata residual
    const todas = Array.from(mapaMsgs.values());
    todas.sort((a, b) => (Number(a.criado_em) || 0) - (Number(b.criado_em) || 0));

    const listaFinal: any[] = [];
    for (const m of todas) {
      const txt = (m.texto || "").trim().toLowerCase();
      const anterior = listaFinal[listaFinal.length - 1];
      if (anterior && anterior.remetente === m.remetente && (anterior.texto || "").trim().toLowerCase() === txt) {
        continue;
      }
      const ehDuplicata = listaFinal.some(ant => 
        ant.remetente === m.remetente && 
        (ant.texto || "").trim().toLowerCase() === txt && 
        (m.id === ant.id || Math.abs(Number(m.criado_em) - Number(ant.criado_em)) < 10800000)
      );
      if (!ehDuplicata) {
        listaFinal.push(m);
      }
    }

    return listaFinal;
  } catch (err: any) {
    console.error("[HISTORICO MSG] Erro ao buscar histórico:", err.message);
    return [];
  }
}

// Helper oficial de envio do robô que cataloga o ID da mensagem para evitar auto-interferência e retries
async function enviarMensagemDoBot(jid: string, content: any) {
  if (!sock) return null;
  const sent = await sock.sendMessage(jid, content);
  if (sent?.key?.id) {
    mensagensEnviadasPeloRobo.add(sent.key.id);
    if (mensagensEnviadasPeloRobo.size > 2000) {
      const first = mensagensEnviadasPeloRobo.values().next().value;
      if (first) mensagensEnviadasPeloRobo.delete(first);
    }

    // Salva a mensagem enviada no cache para resposta imediata ao retry de criptografia do WhatsApp
    const msgParaSalvar = sent.message || (content?.text ? { conversation: content.text } : content);
    salvarMensagemNoCache(sent.key.id, sent.key.remoteJid || jid, msgParaSalvar);

    // Grava no histórico permanente de mensagens
    const textoMsg = content?.text || (typeof content === "string" ? content : "");
    if (textoMsg) {
      const jidDestino = sent.key.remoteJid || jid;
      registrarMensagemNoHistorico(
        jidDestino,
        jidDestino.replace(/\D/g, ""),
        "IA",
        "Elaine.IA",
        textoMsg,
        "texto",
        Date.now(),
        sent.key.id
      );
    }
  }
  return sent;
}

export function carregarAtendimentosDoBanco() {
  try {
    const db = getDb();
    const agora = Date.now();
    try {
      db.prepare("DELETE FROM atendimentos_humanos WHERE expira_em < ?").run(agora);
    } catch (e) {}
    const rows: any[] = db.prepare("SELECT * FROM atendimentos_humanos WHERE expira_em >= ?").all(agora) || [];
    atendimentosHumanosCache.clear();
    for (const r of rows) {
      const item = {
        numero: r.numero || "",
        nome: r.nome || "",
        motivo: r.motivo || "",
        iniciadoEm: r.iniciado_em || "",
        expiraEm: Number(r.expira_em)
      };
      atendimentosHumanosCache.set(r.remote_jid, item);
      const jidNorm = normalizarRemoteJid(r.remote_jid);
      if (jidNorm) atendimentosHumanosCache.set(jidNorm, item);
      const numLimpo = String(r.numero || "").replace(/\D/g, "");
      if (numLimpo) {
        atendimentosHumanosCache.set(numLimpo, item);
        atendimentosHumanosCache.set(`${numLimpo}@s.whatsapp.net`, item);
        if (numLimpo.length >= 8) atendimentosHumanosCache.set(numLimpo.slice(-8), item);
      }
    }
    console.log(`[ATENDIMENTO HUMANO] ${rows.length} atendimentos humanos carregados.`);
  } catch (e) {
    console.error("Erro ao carregar atendimentos do banco:", e);
  }
}

export function registrarAtividadeConversa(
  remoteJid: string,
  dados: {
    numero?: string;
    nome?: string;
    ultimaMensagem?: string;
    ultimoRemetente?: "CLIENTE" | "HUMANO" | "IA";
    status?: "IA" | "HUMANO";
    motivoPausa?: string;
  }
) {
  try {
    const db = getDb();
    const agora = Date.now();
    const jidNormalizado = normalizarRemoteJid(remoteJid);
    const numeroLimpo = dados.numero || jidNormalizado.replace(/[^0-9]/g, "");
    const ultimos8 = numeroLimpo.length >= 8 ? numeroLimpo.slice(-8) : numeroLimpo;
    const nome = dados.nome || null;
    const msg = dados.ultimaMensagem || null;
    const remetente = dados.ultimoRemetente || "CLIENTE";
    const status = dados.status || "IA";
    const motivo = dados.motivoPausa || null;

    // Localiza se já existe uma linha desta mesma conversa (por JID ou pelos últimos 8 dígitos)
    const convExistente: any = db.prepare(`
      SELECT remote_jid, ultima_mensagem FROM conversas_whatsapp 
      WHERE remote_jid = ? 
         OR numero = ? 
         OR (? != '' AND (numero LIKE '%' || ? || '%' OR remote_jid LIKE '%' || ? || '%'))
      LIMIT 1
    `).get(jidNormalizado, numeroLimpo, ultimos8, ultimos8, ultimos8);

    const jidAlvo = convExistente?.remote_jid || jidNormalizado;

    // Se a mensagem enviada for um placeholder genérico e já tínhamos uma mensagem real anterior, preserva a mensagem real
    let msgFinal = msg;
    if (msg?.startsWith("(Atendimento") && convExistente?.ultima_mensagem && !convExistente.ultima_mensagem.startsWith("(Atendimento")) {
      msgFinal = convExistente.ultima_mensagem;
    }

    db.prepare(`
      INSERT INTO conversas_whatsapp (remote_jid, numero, nome, ultima_mensagem, ultimo_remetente, status, motivo_pausa, atualizado_em, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(remote_jid) DO UPDATE SET
        numero = excluded.numero,
        nome = CASE WHEN excluded.nome IS NOT NULL AND excluded.nome != '' THEN excluded.nome ELSE conversas_whatsapp.nome END,
        ultima_mensagem = CASE WHEN excluded.ultima_mensagem IS NOT NULL AND excluded.ultima_mensagem != '' THEN excluded.ultima_mensagem ELSE conversas_whatsapp.ultima_mensagem END,
        ultimo_remetente = excluded.ultimo_remetente,
        status = excluded.status,
        motivo_pausa = excluded.motivo_pausa,
        atualizado_em = excluded.atualizado_em
    `).run(jidAlvo, numeroLimpo, nome, msgFinal, remetente, status, motivo, agora, agora);
  } catch (err: any) {
    console.error("[CONVERSAS] Erro ao registrar atividade:", err.message);
  }
}

export function listarConversasCompletas() {
  try {
    const db = getDb();
    const agora = Date.now();

    // 0. Limpeza preventiva de atendimentos humanos expirados no SQLite e no cache em memória
    try {
      db.prepare("DELETE FROM atendimentos_humanos WHERE expira_em <= ?").run(agora);
      db.prepare(`
        UPDATE conversas_whatsapp 
        SET status = 'IA', motivo_pausa = NULL 
        WHERE status = 'HUMANO' 
          AND remote_jid NOT IN (SELECT remote_jid FROM atendimentos_humanos WHERE expira_em > ?)
      `).run(agora);
    } catch (e) {}

    for (const [k, v] of atendimentosHumanosCache.entries()) {
      if (v.expiraEm <= agora) {
        atendimentosHumanosCache.delete(k);
      }
    }

    // 1. Limpeza preventiva de duplicatas históricas no banco SQLite:
    // Mantém apenas 1 registro por cliente (últimos 8 dígitos), priorizando mensagem real e data mais recente
    try {
      db.prepare(`
        DELETE FROM conversas_whatsapp 
        WHERE remote_jid NOT IN (
          SELECT remote_jid FROM (
            SELECT remote_jid, ROW_NUMBER() OVER (
              PARTITION BY CASE 
                WHEN LENGTH(REPLACE(REPLACE(numero, '-', ''), ' ', '')) >= 8 
                THEN SUBSTR(REPLACE(REPLACE(numero, '-', ''), ' ', ''), -8)
                ELSE remote_jid 
              END 
              ORDER BY 
                CASE WHEN ultima_mensagem LIKE '(Atendimento%' THEN 1 ELSE 0 END ASC,
                atualizado_em DESC
            ) as rn
            FROM conversas_whatsapp
          ) WHERE rn = 1
        )
      `).run();
    } catch (e) {}

    const rows: any[] = db.prepare("SELECT * FROM conversas_whatsapp ORDER BY atualizado_em DESC LIMIT 150").all() || [];

    // 2. Mapa deduplicado em memória indexado pelos últimos 8 dígitos do telefone
    const mapaConversas = new Map<string, any>();

    for (const r of rows) {
      const numLimpo = (r.numero || r.remote_jid || "").replace(/\D/g, "");
      const chaveCliente = numLimpo.length >= 8 ? numLimpo.slice(-8) : (r.remote_jid || r.numero);
      if (!chaveCliente) continue;

      if (!mapaConversas.has(chaveCliente)) {
        mapaConversas.set(chaveCliente, { ...r });
      } else {
        const existente = mapaConversas.get(chaveCliente);
        // Prefere mensagem de texto real a placeholders de atendimento
        const prefereTextoAtual = (!r.ultima_mensagem?.startsWith("(Atend") && existente.ultima_mensagem?.startsWith("(Atend"));
        if (prefereTextoAtual || Number(r.atualizado_em) > Number(existente.atualizado_em)) {
          mapaConversas.set(chaveCliente, {
            ...existente,
            ...r,
            ultima_mensagem: prefereTextoAtual ? r.ultima_mensagem : (existente.ultima_mensagem || r.ultima_mensagem)
          });
        }
      }
    }

    // 3. Atualiza estado de atendimento humano do cache SEM duplicar cartões
    for (const [jid, cacheItem] of atendimentosHumanosCache.entries()) {
      if (cacheItem.expiraEm <= agora) continue;

      const numLimpo = (cacheItem.numero || jid).replace(/\D/g, "");
      const chaveCliente = numLimpo.length >= 8 ? numLimpo.slice(-8) : jid;
      if (!chaveCliente) continue;

      if (mapaConversas.has(chaveCliente)) {
        // Já existe a conversa deste cliente: apenas atualiza o status para HUMANO
        const existente = mapaConversas.get(chaveCliente);
        existente.status = "HUMANO";
        existente.motivo_pausa = cacheItem.motivo || existente.motivo_pausa || "Atendimento assumido";
      } else {
        // Cliente em atendimento humano que ainda não estava na tabela conversas_whatsapp
        const jidValido = jid.includes("@") ? normalizarRemoteJid(jid) : `${numLimpo}@s.whatsapp.net`;
        mapaConversas.set(chaveCliente, {
          remote_jid: jidValido,
          numero: cacheItem.numero || numLimpo,
          nome: cacheItem.nome || "Cliente em Atendimento",
          ultima_mensagem: "(Atendimento humano em andamento)",
          ultimo_remetente: "HUMANO",
          status: "HUMANO",
          motivo_pausa: cacheItem.motivo || "Atendimento assumido",
          atualizado_em: agora,
          criado_em: agora
        });
      }
    }

    // 4. Formata a lista final com cálculo exato de tempo restante da Elaine.IA
    const listaFinal = Array.from(mapaConversas.values()).map(r => {
      const jidNorm = normalizarRemoteJid(r.remote_jid);
      const numLimpo = (r.numero || jidNorm || "").replace(/\D/g, "");
      const itemAtivo = obterAtendimentoHumanoAtivo(jidNorm, numLimpo);

      const minutosRestantes = itemAtivo && itemAtivo.expiraEm > agora ? Math.ceil((itemAtivo.expiraEm - agora) / 60000) : 0;
      const statusFinal = (itemAtivo && minutosRestantes > 0) ? "HUMANO" : "IA";
      const motivoFinal = statusFinal === "HUMANO" ? (itemAtivo?.motivo || r.motivo_pausa || "Atendimento assumido") : null;

      // Se a conversa estava registrada como HUMANO no banco mas expirou, sincroniza de volta para IA
      if (statusFinal === "IA" && r.status === "HUMANO") {
        try {
          db.prepare("UPDATE conversas_whatsapp SET status = 'IA', motivo_pausa = NULL WHERE remote_jid = ?").run(r.remote_jid);
        } catch (e) {}
      }

      return {
        remote_jid: r.remote_jid,
        numero: r.numero || numLimpo,
        nome: r.nome || "Cliente",
        ultima_mensagem: r.ultima_mensagem || "",
        ultimo_remetente: r.ultimo_remetente || "CLIENTE",
        status: statusFinal,
        motivo_pausa: motivoFinal,
        minutos_restantes: minutosRestantes,
        atualizado_em: r.atualizado_em,
        criado_em: r.criado_em
      };
    });

    listaFinal.sort((a, b) => (Number(b.atualizado_em) || 0) - (Number(a.atualizado_em) || 0));
    return listaFinal;
  } catch (err: any) {
    console.error("[CONVERSAS] Erro ao listar conversas:", err.message);
    return [];
  }
}

function indexarCacheAtendimentoHumano(remoteJid: string, numFormatado: string, itemCache: { numero: string; nome: string; motivo: string; iniciadoEm: string; expiraEm: number }) {
  const jidNormalizado = normalizarRemoteJid(remoteJid);
  atendimentosHumanosCache.set(jidNormalizado, itemCache);
  if (remoteJid && remoteJid !== jidNormalizado) {
    atendimentosHumanosCache.set(remoteJid, itemCache);
  }
  const digitos = (numFormatado || "").replace(/\D/g, "");
  if (digitos) {
    atendimentosHumanosCache.set(digitos, itemCache);
    atendimentosHumanosCache.set(`${digitos}@s.whatsapp.net`, itemCache);
    if (digitos.length >= 8) {
      atendimentosHumanosCache.set(digitos.slice(-8), itemCache);
    }
  }
  if (lidToPhoneMap.has(remoteJid)) {
    const tel = lidToPhoneMap.get(remoteJid)!;
    atendimentosHumanosCache.set(tel, itemCache);
    atendimentosHumanosCache.set(`${tel}@s.whatsapp.net`, itemCache);
    if (tel.length >= 8) atendimentosHumanosCache.set(tel.slice(-8), itemCache);
  }
  const lidVinculado = phoneToLidMap.get(remoteJid) || phoneToLidMap.get(digitos) || (digitos.length >= 8 ? phoneToLidMap.get(digitos.slice(-8)) : undefined);
  if (lidVinculado) {
    atendimentosHumanosCache.set(lidVinculado, itemCache);
  }
}

export function ativarPausaAtendimentoHumano(
  remoteJid: string,
  motivo: string,
  nome?: string,
  numero?: string,
  preservarMotivoExistente: boolean = false
) {
  try {
    const db = getDb();
    const config: any = db.prepare("SELECT tempo_pausa_humano_minutos FROM configuracoes WHERE id = 'default'").get() || {};
    const minutosPausa = Math.max(5, Number(config.tempo_pausa_humano_minutos || 30)); // Respeita integralmente o tempo configurado no painel
    const agora = Date.now();
    const expiraEm = agora + (minutosPausa * 60 * 1000);
    const iniciadoEm = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

    const jidNormalizado = normalizarRemoteJid(remoteJid);
    const telMapeado = lidToPhoneMap.get(remoteJid) || "";
    const numBruto = (numero || telMapeado || jidNormalizado).replace(/[^0-9]/g, "");
    const numFormatado = (jidNormalizado.endsWith("@lid") && telMapeado) ? telMapeado : numBruto;
    const nomeFormatado = nome || "";

    const existenteAtivo = preservarMotivoExistente ? obterAtendimentoHumanoAtivo(remoteJid, numFormatado) : null;
    const motivoFinal = (preservarMotivoExistente && existenteAtivo?.motivo) ? existenteAtivo.motivo : motivo;

    const itemCache = {
      numero: numFormatado,
      nome: nomeFormatado || existenteAtivo?.nome || "",
      motivo: motivoFinal,
      iniciadoEm: existenteAtivo?.iniciadoEm || iniciadoEm,
      expiraEm
    };

    indexarCacheAtendimentoHumano(remoteJid, numFormatado, itemCache);

    if (!ehMotivoAutomaticoRobo(motivoFinal) && !preservarMotivoExistente) {
      registrarIntervencaoHumanaTimestamp(remoteJid, numFormatado);
    }

    const ultimos8 = numFormatado.length >= 8 ? numFormatado.slice(-8) : "";
    const existenteBanco: any = db.prepare(`
      SELECT remote_jid FROM atendimentos_humanos 
      WHERE remote_jid = ? OR (? != '' AND numero = ?) OR (? != '' AND numero LIKE '%' || ? || '%')
      LIMIT 1
    `).get(jidNormalizado, numFormatado, numFormatado, ultimos8, ultimos8);

    const jidBanco = existenteBanco?.remote_jid || jidNormalizado;

    db.prepare(`
      INSERT INTO atendimentos_humanos (remote_jid, numero, nome, motivo, iniciado_em, expira_em)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(remote_jid) DO UPDATE SET
        numero = CASE WHEN excluded.numero != '' THEN excluded.numero ELSE atendimentos_humanos.numero END,
        nome = CASE WHEN excluded.nome != '' THEN excluded.nome ELSE atendimentos_humanos.nome END,
        motivo = excluded.motivo,
        expira_em = excluded.expira_em
    `).run(jidBanco, numFormatado, itemCache.nome, motivoFinal, itemCache.iniciadoEm, expiraEm);

    registrarAtividadeConversa(jidBanco, {
      numero: numFormatado,
      nome: itemCache.nome,
      status: "HUMANO",
      motivoPausa: motivoFinal,
      ultimoRemetente: preservarMotivoExistente ? "CLIENTE" : "HUMANO"
    });

    console.log(`[PAUSA ROBÔ] Bloqueio humano ativo/renovado para ${remoteJid} por ${minutosPausa} min. Motivo: ${motivoFinal}`);
  } catch (e: any) {
    console.error("Erro ao ativar pausa de atendimento humano:", e.message);
  }
}

function obterAtendimentoHumanoAtivo(remoteJid: string, telefoneExtra?: string): {
  numero: string;
  nome: string;
  motivo: string;
  iniciadoEm: string;
  expiraEm: number;
} | null {
  const agora = Date.now();
  const jidNorm = normalizarRemoteJid(remoteJid);
  const numLimpo = remoteJid.replace(/[^0-9]/g, "");
  const telExtraLimpo = (telefoneExtra || "").replace(/\D/g, "");
  const telLidMapeado = lidToPhoneMap.get(remoteJid) || lidToPhoneMap.get(numLimpo) || "";
  const telFinal = telExtraLimpo || telLidMapeado || numLimpo;
  const ultimos8 = telFinal.length >= 8 ? telFinal.slice(-8) : "";

  const candidatosChave = [
    remoteJid,
    jidNorm,
    numLimpo,
    numLimpo ? `${numLimpo}@s.whatsapp.net` : "",
    telFinal,
    telFinal ? `${telFinal}@s.whatsapp.net` : "",
    ultimos8,
    phoneToLidMap.get(telFinal) || "",
    ultimos8 ? (phoneToLidMap.get(ultimos8) || "") : ""
  ].filter(Boolean);

  let item: any = null;
  for (const ch of candidatosChave) {
    const found = atendimentosHumanosCache.get(ch);
    if (found) {
      item = found;
      break;
    }
  }

  // Se não estiver no cache em memória, consulta o banco SQLite
  if (!item) {
    try {
      const db = getDb();
      const row: any = db.prepare(`
        SELECT * FROM atendimentos_humanos 
        WHERE (
          remote_jid = ? OR remote_jid = ? OR
          (? != '' AND numero = ?) OR
          (? != '' AND (numero LIKE '%' || ? || '%' OR remote_jid LIKE '%' || ? || '%'))
        )
          AND expira_em > ?
        LIMIT 1
      `).get(remoteJid, jidNorm, telFinal, telFinal, ultimos8, ultimos8, ultimos8, agora);

      if (row) {
        item = {
          numero: row.numero || telFinal,
          nome: row.nome || "",
          motivo: row.motivo || "Atendimento humano ativo",
          iniciadoEm: row.iniciado_em || "",
          expiraEm: Number(row.expira_em)
        };
        indexarCacheAtendimentoHumano(remoteJid, item.numero, item);
      }
    } catch (e: any) {
      console.warn("Erro ao consultar atendimentos_humanos no banco:", e.message);
    }
  }

  if (!item) return null;

  // Se expirou (tempo configurado sem interação de ambas as partes)
  if (agora > item.expiraEm) {
    removerPausaAtendimentoHumano(remoteJid, telFinal);
    console.log(`[ATENDIMENTO HUMANO EXPIRADO] Tempo de silêncio encerrado para ${remoteJid}. Elaine.IA reassumindo o atendimento!`);
    return null;
  }

  return item;
}

export function verificarAtendimentoHumanoAtivo(remoteJid: string, telefoneExtra?: string): boolean {
  return Boolean(obterAtendimentoHumanoAtivo(remoteJid, telefoneExtra));
}

function deveReativarBotDurantePausa(remoteJid: string, textos: string[], telefoneExtra?: string): boolean {
  if (!textos || textos.length === 0) return false;
  // 1. Comando explícito (/ia, #ativar, #sair, etc.) sempre reativa
  if (textos.some(t => ehComandoReativarBot(t))) {
    return true;
  }
  // 2. Se foi o próprio bot quem criou uma pausa automática (handoff antes de humano falar),
  //    permite cancelamento rápido caso o cliente desista logo em seguida.
  //    Se um HUMANO real está atendendo, NADA além de comando explícito ou expiração do tempo quebra o bloqueio!
  const item = obterAtendimentoHumanoAtivo(remoteJid, telefoneExtra);
  if (item && ehMotivoAutomaticoRobo(item.motivo)) {
    if (textos.some(t => ehPedidoCancelamento(t))) {
      return true;
    }
  }
  return false;
}

export function removerPausaAtendimentoHumano(remoteJid: string, telefoneExtra?: string) {
  const jidNorm = normalizarRemoteJid(remoteJid);
  const numLimpo = remoteJid.replace(/[^0-9]/g, "");
  const telExtra = (telefoneExtra || lidToPhoneMap.get(remoteJid) || "").replace(/\D/g, "");
  const telBusca = telExtra || numLimpo;
  const ultimos8 = telBusca.length >= 8 ? telBusca.slice(-8) : "";

  const chavesRemover = [
    remoteJid,
    jidNorm,
    numLimpo,
    numLimpo ? `${numLimpo}@s.whatsapp.net` : "",
    telExtra,
    telExtra ? `${telExtra}@s.whatsapp.net` : "",
    ultimos8,
    phoneToLidMap.get(telBusca) || "",
    ultimos8 ? (phoneToLidMap.get(ultimos8) || "") : ""
  ].filter(Boolean);

  for (const ch of chavesRemover) {
    atendimentosHumanosCache.delete(ch);
  }

  try {
    getDb().prepare(`
      DELETE FROM atendimentos_humanos 
      WHERE remote_jid = ? OR remote_jid = ? OR (? != '' AND numero = ?) OR (? != '' AND (numero LIKE '%' || ? || '%' OR remote_jid LIKE '%' || ? || '%'))
    `).run(remoteJid, jidNorm, telBusca, telBusca, ultimos8, ultimos8, ultimos8);

    getDb().prepare(`
      UPDATE conversas_whatsapp SET status = 'IA', motivo_pausa = NULL 
      WHERE remote_jid = ? OR remote_jid = ? OR (? != '' AND numero = ?) OR (? != '' AND (numero LIKE '%' || ? || '%' OR remote_jid LIKE '%' || ? || '%'))
    `).run(remoteJid, jidNorm, telBusca, telBusca, ultimos8, ultimos8, ultimos8);

    registrarAtividadeConversa(remoteJid, {
      numero: telBusca,
      status: "IA",
      motivoPausa: undefined
    });
    console.log(`[PAUSA ROBÔ] Robô reativado para ${remoteJid}`);
  } catch (e: any) {
    console.error("Erro ao remover atendimento humano:", e.message);
  }
}

export function listarAtendimentosHumanos() {
  const agora = Date.now();
  const unicos = new Map<string, any>();
  for (const [jid, val] of atendimentosHumanosCache.entries()) {
    if (agora <= val.expiraEm) {
      const chave = (val.numero || jid).replace(/\D/g, "").slice(-8) || jid;
      if (!unicos.has(chave)) {
        const minutosRestantes = Math.ceil((val.expiraEm - agora) / 60000);
        unicos.set(chave, {
          remote_jid: jid.includes("@") ? jid : `${val.numero}@s.whatsapp.net`,
          numero: val.numero,
          nome: val.nome,
          motivo: val.motivo,
          iniciado_em: val.iniciadoEm,
          minutos_restantes: minutosRestantes
        });
      }
    } else {
      atendimentosHumanosCache.delete(jid);
    }
  }
  return Array.from(unicos.values());
}

/**
 * Sincroniza ativamente todos os mensalistas cadastrados com o WhatsApp
 * Descobre e vincula os LIDs (Identificadores Multi-Dispositivo) dos clientes
 */
export async function sincronizarLidsMensalistas() {
  if (!sock || connectionStatus !== "CONECTADO") return;
  try {
    const db = getDb();
    const mensalistas: any[] = db.prepare("SELECT id, nome, whatsapp, whatsapp_lid FROM mensalistas WHERE status = 'ATIVO'").all() || [];

    for (const m of mensalistas) {
      const telDigitos = String(m.whatsapp || "").replace(/\D/g, "");
      if (telDigitos.length < 8) continue;

      // Se já possui whatsapp_lid salvo no SQLite, alimenta o cache
      if (m.whatsapp_lid) {
        const lidLimpo = String(m.whatsapp_lid).replace(/\D/g, "");
        lidToPhoneMap.set(m.whatsapp_lid, telDigitos);
        lidToPhoneMap.set(lidLimpo, telDigitos);
      }

      // Se ainda não tem whatsapp_lid, consulta a API do WhatsApp (onWhatsApp)
      if (!m.whatsapp_lid && telDigitos.length >= 10) {
        const candidatos: string[] = [];
        let numBase = telDigitos;
        if (numBase.startsWith("55")) numBase = numBase.slice(2);

        if (numBase.length === 11) {
          const ddd = numBase.slice(0, 2);
          const resto = numBase.slice(2);
          candidatos.push(`+55${numBase}`);
          candidatos.push(`+55${ddd}${resto.slice(1)}`);
        } else if (numBase.length === 10) {
          const ddd = numBase.slice(0, 2);
          const resto = numBase.slice(2);
          candidatos.push(`+55${ddd}9${resto}`);
          candidatos.push(`+55${numBase}`);
        } else {
          candidatos.push(`+${telDigitos.startsWith("55") ? telDigitos : "55" + telDigitos}`);
        }

        try {
          const resultados = await sock.onWhatsApp(...candidatos);
          if (resultados && Array.isArray(resultados)) {
            for (const r of resultados) {
              if (r && r.lid) {
                const lidLimpo = String(r.lid).replace(/\D/g, "");
                lidToPhoneMap.set(r.lid, telDigitos);
                lidToPhoneMap.set(lidLimpo, telDigitos);
                db.prepare("UPDATE mensalistas SET whatsapp_lid = ? WHERE id = ?").run(r.lid, m.id);
                console.log(`[BOT SYNC] Mensalista ${m.nome} mapeado com sucesso: LID ${r.lid} <-> Tel ${telDigitos}`);
                break;
              }
            }
          }
        } catch (syncErr) {}
      }
    }
  } catch (err) {
    console.error("[BOT SYNC] Erro ao sincronizar LIDs:", err);
  }
}

export async function sincronizarLidParaMensalista(id: string) {
  if (!sock || connectionStatus !== "CONECTADO") return;
  try {
    const db = getDb();
    const m = db.prepare("SELECT * FROM mensalistas WHERE id = ?").get(id) as any;
    if (!m) return;
    const telDigitos = String(m.whatsapp || "").replace(/\D/g, "");
    if (telDigitos.length < 10) return;

    const candidatos: string[] = [];
    let numBase = telDigitos;
    if (numBase.startsWith("55")) numBase = numBase.slice(2);

    if (numBase.length === 11) {
      const ddd = numBase.slice(0, 2);
      const resto = numBase.slice(2);
      candidatos.push(`+55${numBase}`);
      candidatos.push(`+55${ddd}${resto.slice(1)}`);
    } else if (numBase.length === 10) {
      const ddd = numBase.slice(0, 2);
      const resto = numBase.slice(2);
      candidatos.push(`+55${ddd}9${resto}`);
      candidatos.push(`+55${numBase}`);
    } else {
      candidatos.push(`+${telDigitos.startsWith("55") ? telDigitos : "55" + telDigitos}`);
    }

    const resultados = await sock.onWhatsApp(...candidatos);
    if (resultados && Array.isArray(resultados)) {
      for (const r of resultados) {
        if (r && r.lid) {
          const lidLimpo = String(r.lid).replace(/\D/g, "");
          lidToPhoneMap.set(r.lid, telDigitos);
          lidToPhoneMap.set(lidLimpo, telDigitos);
          db.prepare("UPDATE mensalistas SET whatsapp_lid = ? WHERE id = ?").run(r.lid, m.id);
          console.log(`[BOT SYNC INDIVIDUAL] Mensalista ${m.nome} mapeado: LID ${r.lid} <-> Tel ${telDigitos}`);
          break;
        }
      }
    }
  } catch (e) {}
}

/**
 * Dispara automaticamente a mensagem oficial de fim de pacote (0 cortes restantes)
 */
export async function enviarAvisoUltimoCorte(mensalistaId: string) {
  if (!sock || connectionStatus !== "CONECTADO") return;
  try {
    const db = getDb();
    const config = db.prepare("SELECT * FROM configuracoes WHERE id = 'default'").get() as any || {};
    const m: any = db.prepare(`
      SELECT m.*, p.nome as plano_nome 
      FROM mensalistas m 
      LEFT JOIN planos p ON m.plano_id = p.id 
      WHERE m.id = ?
    `).get(mensalistaId);
    if (!m) return;

    let targetJid = m.whatsapp_lid;
    if (!targetJid || !targetJid.includes("@")) {
      const telDigitos = String(m.whatsapp || "").replace(/\D/g, "");
      if (telDigitos.length < 10) return;
      const comDDI = telDigitos.startsWith("55") ? telDigitos : "55" + telDigitos;
      targetJid = `${comDDI}@s.whatsapp.net`;
    }

    const msgsRows: any[] = db.prepare("SELECT * FROM bot_mensagens").all() || [];
    const templates: Record<string, string> = {};
    for (const r of msgsRows) {
      templates[String(r.id)] = String(r.mensagem);
    }

    const templateMsg = templates["msg_ultimo_corte"] || 
      `Show, *{cliente}*! Seu corte foi registrado com sucesso! 💈\n\n⚠️ *Aviso do seu Clube VIP:*\nVocê utilizou todos os cortes inclusos no seu *{plano}* para este ciclo.\nSeu plano renova em *{vencimento}*.\n\nDeseja antecipar a renovação e liberar mais cortes agora mesmo?\nEnvie o Pix para nossa chave oficial: *{pix}* e mande o comprovante aqui!`;

    let vencimentoBR = String(m.data_vencimento || "");
    const parts = vencimentoBR.split("-");
    if (parts.length === 3) vencimentoBR = `${parts[2]}/${parts[1]}/${parts[0]}`;

    const texto = templateMsg
      .replace(/{cliente}/g, m.nome)
      .replace(/{plano}/g, m.plano_nome || "VIP Mensalista")
      .replace(/{vencimento}/g, vencimentoBR)
      .replace(/{barbearia}/g, String(config.nome_barbearia || "GM Barbershop"))
      .replace(/{pix}/g, String(config.chave_pix || config.telefone_principal || ""))
      .replace(/{link_booksy}/g, String(config.link_booksy || "https://booksy.com"));

    // Simula presença e digitação natural humana
    await sock.sendPresenceUpdate("composing", targetJid);
    await new Promise(r => setTimeout(r, 2000 + Math.random() * 1000));
    await sock.sendPresenceUpdate("paused", targetJid);
    await enviarMensagemDoBot(targetJid, { text: texto });
    console.log(`[BOT AVISO] Notificação de fim de pacote enviada no WhatsApp de ${m.nome}!`);
  } catch (err) {
    console.error("[BOT AVISO] Erro ao enviar aviso de último corte:", err);
  }
}

/**
 * Rotina automática diária para envio de lembrete de renovação via WhatsApp
 * Verifica os clientes ativos a X dias do vencimento (configurável pelo painel)
 */
export async function processarAvisosRenovacaoAutomatica() {
  if (!sock || connectionStatus !== "CONECTADO") return { enviados: 0, pulados: 0, status: "DESCONECTADO" };

  try {
    const db = getDb();
    const config = db.prepare("SELECT * FROM configuracoes WHERE id = 'default'").get() as any || {};

    if (config.aviso_renovacao_ativo === 0) {
      console.log("[AVISO RENOVACAO] Aviso automático desativado nas configurações.");
      return { enviados: 0, pulados: 0, status: "DESATIVADO" };
    }

    const diasAntecedencia = Number(config.dias_aviso_renovacao ?? 3);
    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    const hojeStr = hoje.toISOString().split("T")[0];

    const mensalistas: any[] = db.prepare(`
      SELECT m.*, p.nome as plano_nome 
      FROM mensalistas m 
      LEFT JOIN planos p ON m.plano_id = p.id 
      WHERE m.status = 'ATIVO' AND m.data_vencimento IS NOT NULL
    `).all() || [];

    const msgsRows: any[] = db.prepare("SELECT * FROM bot_mensagens").all() || [];
    const templates: Record<string, string> = {};
    for (const r of msgsRows) {
      templates[String(r.id)] = String(r.mensagem);
    }

    const templateMsg = templates["msg_lembrete_renovacao"] || 
      `Fala *{cliente}*, beleza? Passando para te lembrar que a renovação do seu plano VIP *{plano}* vence no dia *{vencimento}*. 👑\n\nPara manter seus benefícios garantidos sem fila:\n🔑 Chave Pix: *{pix}*\n\nApós transferir, só mandar o comprovante aqui pra gente atualizar seu saldo na hora! Tmj! 👊🔥`;

    const barbearia = String(config.nome_barbearia || "GM Barbershop");
    const chavePix = String(config.chave_pix || config.telefone_principal || "");
    const linkBooksy = String(config.link_booksy || "https://booksy.com");

    let enviados = 0;
    let pulados = 0;

    for (const m of mensalistas) {
      try {
        const parts = String(m.data_vencimento).split("-").map(Number);
        if (parts.length !== 3) continue;
        const dataVenc = new Date(parts[0], parts[1] - 1, parts[2]);
        dataVenc.setHours(0, 0, 0, 0);

        const diffDias = Math.round((dataVenc.getTime() - hoje.getTime()) / (1000 * 60 * 60 * 24));

        // Envia se estiver dentro da janela de antecedência (<= diasAntecedencia e >= 0 dias)
        if (diffDias <= diasAntecedencia && diffDias >= 0) {
          // Evita envio duplicado no mesmo dia
          if (m.ultimo_aviso_renovacao === hojeStr) {
            pulados++;
            continue;
          }

          let targetJid = m.whatsapp_lid;
          if (!targetJid || !targetJid.includes("@")) {
            const telDigitos = String(m.whatsapp || "").replace(/\D/g, "");
            if (telDigitos.length < 10) continue;
            const comDDI = telDigitos.startsWith("55") ? telDigitos : "55" + telDigitos;
            targetJid = `${comDDI}@s.whatsapp.net`;
          }

          const vencimentoBR = `${String(parts[2]).padStart(2, "0")}/${String(parts[1]).padStart(2, "0")}/${parts[0]}`;
          
          let textoFinal = templateMsg
            .replace(/{cliente}/g, m.nome)
            .replace(/{plano}/g, m.plano_nome || "VIP Mensalista")
            .replace(/{vencimento}/g, vencimentoBR)
            .replace(/{barbearia}/g, barbearia)
            .replace(/{pix}/g, chavePix)
            .replace(/{link_booksy}/g, linkBooksy)
            .replace(/{dias_restantes}/g, String(diffDias));

          // Pausa humana entre disparos sucessivos (2.5 a 4 segundos)
          await new Promise(r => setTimeout(r, 2500 + Math.random() * 1500));

          await enviarMensagemDoBot(targetJid, { text: textoFinal });
          enviados++;

          // Registrar data do envio para não reenviar no mesmo dia
          db.prepare("UPDATE mensalistas SET ultimo_aviso_renovacao = ? WHERE id = ?").run(hojeStr, m.id);
          console.log(`[BOT AVISO] Lembrete de renovação enviado com sucesso para ${m.nome} (${diffDias} dias restantes)!`);
        }
      } catch (errM) {
        console.error(`[BOT AVISO] Erro ao enviar lembrete para ${m.nome}:`, errM);
      }
    }

    return { enviados, pulados, status: "OK", diasAntecedencia };
  } catch (err) {
    console.error("[BOT AVISO] Erro na rotina de aviso de renovação:", err);
    return { error: String(err) };
  }
}

/**
 * Dispara o processamento consolidado de mensagens acumuladas no buffer de um chat
 * Garante que mensagens consecutivas rápidas sejam agrupadas e NUNCA perdidas
 */
async function dispararProcessamentoChat(remoteJid: string) {
  const chatState = chatBuffers.get(remoteJid);
  if (!chatState || chatState.mensagens.length === 0 || chatState.processando) return;

  // Se o robô estiver pausado globalmente
  if (isRoboPausado()) {
    chatState.mensagens = [];
    console.log(`[ROBÔ PAUSADO GLOBALMENTE] Buffer de ${remoteJid} descartado enquanto robô em pausa.`);
    return;
  }

  const msgComTelefone = chatState.mensagens.find(m => m.senderPn || m.participantPn);
  const telefoneExtra = msgComTelefone?.senderPn || msgComTelefone?.participantPn;

  // Se o atendimento humano estiver ativo para esta conversa
  if (verificarAtendimentoHumanoAtivo(remoteJid, telefoneExtra)) {
    const textosBuffer = chatState.mensagens.map(m => m.texto).filter(Boolean);
    const temComandoReativar = deveReativarBotDurantePausa(remoteJid, textosBuffer, telefoneExtra);
    if (!temComandoReativar) {
      chatState.mensagens = [];
      console.log(`[ROBÔ SILENCIADO] Atendimento humano ativo para ${remoteJid}. Mensagens acumuladas não dispararão o robô.`);
      return;
    }
    removerPausaAtendimentoHumano(remoteJid, telefoneExtra);
    console.log(`[ROBÔ REATIVADO] Conversa com ${remoteJid} reativada por comando no buffer!`);
  }

  chatState.processando = true;

  try {
    const lote = [...chatState.mensagens];
    chatState.mensagens = [];

    // Junta todo o texto das mensagens consecutivas (ex: "oi" + "não vou conseguir ir às 9")
    const textoConsolidado = lote
      .map(m => m.texto)
      .filter(Boolean)
      .join(" ")
      .trim();

    const msgAudio = lote.find(m => m.ehAudio);
    const temAudio = Boolean(msgAudio);
    const temImagem = lote.some(m => m.ehImagem);
    const ultimo = lote[lote.length - 1];

    const numeroLimpo = remoteJid.replace(/[^0-9]/g, "");
    const inicioExecucao = Date.now();
    const extraInfo = {
      senderPn: ultimo?.senderPn || msgComTelefone?.senderPn,
      participantPn: ultimo?.participantPn || msgComTelefone?.participantPn,
      pushName: ultimo?.pushName,
      ehAudio: temAudio,
      ehImagem: temImagem,
      rawMsg: msgAudio?.rawMsg || ultimo?.rawMsg,
      inicioExecucao
    };

    console.log(`[BOT PROCESSAR] Lote de ${lote.length} mensagem(ns) de ${remoteJid}: '${textoConsolidado}' (Áudio: ${temAudio}, Imagem: ${temImagem})`);

    await processarMensagemRobo(remoteJid, numeroLimpo, textoConsolidado, extraInfo);
  } catch (err) {
    console.error(`[BOT ERRO] Erro ao processar chat ${remoteJid}:`, err);
  } finally {
    chatState.processando = false;

    // Se o cliente mandou novas mensagens enquanto o robô digitava ou enviava:
    if (chatState.mensagens.length > 0) {
      console.log(`[BOT FILA] ${chatState.mensagens.length} mensagem(ns) acumuladas para ${remoteJid}. Agendando próximo envio...`);
      chatState.timer = setTimeout(async () => {
        chatState.timer = null;
        await dispararProcessamentoChat(remoteJid);
      }, 1500);
    }
  }
}

const VERSAO_WA_FALLBACK_SEGURA: [number, number, number] = [2, 3000, 1057625226];

async function obterVersaoWhatsAppCompativel(): Promise<[number, number, number]> {
  // 1. Consulta oficial direta do WhatsApp Web (sw.js), evitando baileys-version.json (que retorna 404)
  try {
    const waWeb: any = await fetchLatestWaWebVersion({ timeout: 8000 } as any);
    if (waWeb?.isLatest && Array.isArray(waWeb?.version) && waWeb.version.length === 3) {
      console.log(`[BOT WA VERSION] Usando versão ao vivo do WhatsApp Web: [${waWeb.version.join(", ")}]`);
      return waWeb.version as [number, number, number];
    }
  } catch (e: any) {
    console.warn(`[BOT WA VERSION] fetchLatestWaWebVersion falhou: ${e?.message || e}`);
  }

  // 2. Fallback direto lendo client_revision em web.whatsapp.com/sw.js
  try {
    const resp = await fetch("https://web.whatsapp.com/sw.js", {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
      },
      signal: AbortSignal.timeout(8000)
    });
    if (resp.ok) {
      const textoSw = await resp.text();
      const match = textoSw.match(/\\?"client_revision\\?":\s*(\d+)/);
      if (match?.[1]) {
        const ver: [number, number, number] = [2, 3000, Number(match[1])];
        console.log(`[BOT WA VERSION] Versão extraída de web.whatsapp.com/sw.js: [${ver.join(", ")}]`);
        return ver;
      }
    }
  } catch (e: any) {
    console.warn(`[BOT WA VERSION] Fallback sw.js direto falhou: ${e?.message || e}`);
  }

  // 3. Só usa fetchLatestBaileysVersion se estiver online e trouxer revisão >= ao fallback conhecido
  try {
    const baileysVer: any = await fetchLatestBaileysVersion({ timeout: 5000 } as any);
    if (
      baileysVer?.isLatest &&
      Array.isArray(baileysVer?.version) &&
      Number(baileysVer.version[2]) >= VERSAO_WA_FALLBACK_SEGURA[2]
    ) {
      console.log(`[BOT WA VERSION] Usando versão Baileys: [${baileysVer.version.join(", ")}]`);
      return baileysVer.version as [number, number, number];
    }
  } catch {}

  console.warn(`[BOT WA VERSION] Usando fallback seguro conhecido: [${VERSAO_WA_FALLBACK_SEGURA.join(", ")}]`);
  return VERSAO_WA_FALLBACK_SEGURA;
}

export async function garantirBotIniciadoSeCredsExistem() {
  try {
    const credsPath = path.join(AUTH_DIR, "creds.json");
    if (connectionStatus === "DESCONECTADO" && !isConnecting && fs.existsSync(credsPath)) {
      setRoboPausado(false);
      console.log("[AUTO-BOOT] Credenciais do WhatsApp encontradas! Reconectando automaticamente...");
      iniciarWhatsAppBot().catch((err) => {
        console.error("[AUTO-BOOT] Erro ao auto-iniciar bot:", err.message);
      });
    }
  } catch (e) {}
}

export async function iniciarWhatsAppBot() {
  setRoboPausado(false);
  try { iniciarAgendadorSincronizacaoBooksy(); } catch (e) {}
  if (sock && connectionStatus === "CONECTADO") {
    return { status: connectionStatus, qr: currentQr, numero: connectedNumber, pausado: isRoboPausado() };
  }

  if (isConnecting) {
    return { status: connectionStatus, qr: currentQr, numero: connectedNumber };
  }

  isConnecting = true;

  // Limpeza de socket residual para evitar múltiplos listeners em paralelo
  if (sock) {
    try {
      sock.ev?.removeAllListeners("messages.upsert");
      sock.ev?.removeAllListeners("connection.update");
      sock.ev?.removeAllListeners("creds.update");
      sock.end?.();
    } catch (e) {}
    sock = null;
  }

  try {
    if (!fs.existsSync(AUTH_DIR)) {
      fs.mkdirSync(AUTH_DIR, { recursive: true });
    }

    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const version = await obterVersaoWhatsAppCompativel();

    sock = makeWASocket({
      version,
      auth: state,
      msgRetryCounterCache,
      placeholderResendCache,
      getMessage: recuperarMensagemDoCache,
      logger: pino({ level: "silent" }),
      printQRInTerminal: false,
      defaultQueryTimeoutMs: 60000,
      syncFullHistory: false
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async (update: any) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        currentQr = await QRCode.toDataURL(qr);
        connectionStatus = "AGUARDANDO_QR";
        isConnecting = false;
      }

      if (connection === "close") {
        const statusCode = (lastDisconnect?.error as any)?.output?.statusCode;
        const reasonMsg = (lastDisconnect?.error as any)?.message || "sem detalhes";
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        const isRestartRequired = statusCode === DisconnectReason.restartRequired;
        connectionStatus = "DESCONECTADO";
        currentQr = null;
        isConnecting = false;
        console.warn(`[BOT] Conexão WhatsApp fechada (status=${statusCode ?? "desconhecido"}, motivo="${reasonMsg}", loggedOut=${isLoggedOut})`);

        if (isLoggedOut) {
          console.log("[BOT] Sessão desconectada/expirada no WhatsApp. Limpando credenciais antigas para novo QR Code...");
          if (fs.existsSync(AUTH_DIR)) {
            try {
              fs.rmSync(AUTH_DIR, { recursive: true, force: true });
            } catch (e) {}
          }
          setTimeout(() => iniciarWhatsAppBot(), 1500);
        } else {
          setTimeout(() => iniciarWhatsAppBot(), isRestartRequired ? 1000 : 5000);
        }
      } else if (connection === "open") {
        connectionStatus = "CONECTADO";
        currentQr = null;
        isConnecting = false;
        connectedNumber = sock?.user?.id?.split(":")[0] || "Conectado";
        console.log(`[BOT] Conexão aberta com sucesso! WhatsApp conectado: ${connectedNumber}`);
        try { carregarAtendimentosDoBanco(); } catch (e) {}
        setTimeout(() => {
          sincronizarLidsMensalistas().catch(() => {});
          obterGrupoNotificacoesJid().catch(() => {});
        }, 1500);

        // Disparar checagem de lembretes de renovação após 8 segundos
        setTimeout(() => {
          processarAvisosRenovacaoAutomatica().catch(() => {});
        }, 8000);

        // Agendar checagem recorrente a cada 2 horas
        if (!(global as any).__avisoRenovacaoInterval) {
          (global as any).__avisoRenovacaoInterval = setInterval(() => {
            processarAvisosRenovacaoAutomatica().catch(() => {});
          }, 2 * 60 * 60 * 1000);
        }

        // Iniciar sincronização automática diária com o Booksy
        try { iniciarAgendadorSincronizacaoBooksy(); } catch (e) {}
      }
    });

    // Mapeamento automático de números compartilhados pelo WhatsApp Multi-Dispositivo
    sock.ev.on("chats.phoneNumberShare", ({ lid, jid }: any) => {
      try {
        if (lid && jid) {
          const telLimpo = String(jid).replace(/\D/g, "");
          const lidLimpo = String(lid).replace(/\D/g, "");
          lidToPhoneMap.set(lid, telLimpo);
          lidToPhoneMap.set(lidLimpo, telLimpo);

          const db = getDb();
          db.prepare(`
            UPDATE mensalistas SET whatsapp_lid = ? 
            WHERE replace(replace(replace(replace(replace(whatsapp, '(', ''), ')', ''), '-', ''), ' ', ''), '+', '') LIKE ?
          `).run(lid, `%${telLimpo.slice(-8)}%`);
          console.log(`[BOT SHARE] Número recebido via protocolo: LID ${lid} -> Tel ${telLimpo}`);
        }
      } catch (e) {}
    });

    // Atualização automática de grupos do WhatsApp (detecta alteração de nome ou inclusão no grupo Elaine.IA)
    sock.ev.on("groups.update", async (updates: any) => {
      try {
        for (const u of updates) {
          if (u.subject && u.subject.toLowerCase().includes("elaine")) {
            definirGrupoNotificacoesManual(u.id, u.subject);
          }
        }
      } catch (e) {}
    });

    sock.ev.on("group-participants.update", async () => {
      try {
        if (!jidGrupoNotificacoesCache) {
          await obterGrupoNotificacoesJid();
        }
      } catch (e) {}
    });

    // Sincronização inicial de histórico recente enviada pelo WhatsApp (Baileys)
    sock.ev.on("messaging-history.set", ({ messages }: any) => {
      try {
        if (!messages || !Array.isArray(messages)) return;
        for (const msg of messages) {
          if (!msg || !msg.message) continue;
          const remoteJid = msg.key?.remoteJid;
          if (!remoteJid || remoteJid.endsWith("@g.us") || remoteJid === "status@broadcast") continue;

          const telLimpo = remoteJid.replace(/[^0-9]/g, "");
          const timestampMsg = Number(msg.messageTimestamp) * 1000 || Date.now();
          const { texto, tipo } = extrairTextoEInfoMensagem(msg);
          if (!texto) continue;

          const remetente = msg.key?.fromMe ? "HUMANO" : "CLIENTE";
          const nome = msg.key?.fromMe ? "Barbeiro" : (msg.pushName || "Cliente");

          registrarMensagemNoHistorico(
            remoteJid,
            telLimpo,
            remetente,
            nome,
            texto,
            tipo,
            timestampMsg,
            msg.key?.id
          );
        }
      } catch (e) {}
    });

    sock.ev.on("messages.upsert", async (m: any) => {
      // 1. Processar mensagens recebidas (notify) E mensagens enviadas pelo atendente/barbeiro no celular (append)
      if (!m.messages || m.messages.length === 0) return;
      if (m.type !== "notify" && m.type !== "append") return;

      for (const msg of m.messages) {
        try {
          if (!msg || !msg.message) continue;

          const remoteJid = msg.key.remoteJid;
          if (!remoteJid || remoteJid === "status@broadcast") continue;

          // Se for mensagem de grupo (@g.us): nunca responde, mas autodetecta o grupo da equipe
          if (remoteJid.endsWith("@g.us")) {
            if (!jidGrupoNotificacoesCache) {
              try {
                const meta = await sock?.groupMetadata(remoteJid);
                const subj = meta?.subject || "";
                const subjNorm = subj.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
                if (subjNorm.includes("elaine") || subjNorm.includes("equipe") || subjNorm.includes("barbeiro")) {
                  definirGrupoNotificacoesManual(remoteJid, subj);
                  console.log(`[GRUPO ELAINE.IA] Grupo oficial autodetectado com sucesso: "${subj}" (${remoteJid})`);
                }
              } catch (e) {}
            }
            continue;
          }

          const telLimpo = remoteJid.replace(/[^0-9]/g, "");
          const telVinculado = vincularLidEPhoneDeMensagem(remoteJid, msg.key);
          const telContato = telVinculado || telLimpo;
          const rawTimestamp: any = msg.messageTimestamp;
          const timestampSegundos = Number(
            typeof rawTimestamp === "object" && rawTimestamp !== null
              ? (rawTimestamp.low ?? rawTimestamp.toNumber?.() ?? 0)
              : rawTimestamp
          );
          const timestampMsg = Number.isFinite(timestampSegundos) && timestampSegundos > 0 ? timestampSegundos * 1000 : Date.now();
          const ehMensagemAntiga = Boolean(timestampMsg && Date.now() - timestampMsg > 300000);

          // 1. DETECÇÃO INTELIGENTE DE INTERVENÇÃO HUMANA (Mensagem enviada pela própria barbearia)
          if (msg.key.fromMe) {
            const msgId = msg.key.id;
            let foiEnviadaPelaIA = Boolean(msgId && mensagensEnviadasPeloRobo.has(msgId));
            if (!foiEnviadaPelaIA && msgId) {
              try {
                const dbCheck = getDb();
                const ehMsgIa = dbCheck.prepare("SELECT 1 FROM historico_mensagens WHERE id = ? AND remetente = 'IA'").get(msgId);
                if (ehMsgIa) foiEnviadaPelaIA = true;
              } catch (e) {}
            }

            if (foiEnviadaPelaIA) {
              if (msgId) mensagensEnviadasPeloRobo.delete(msgId);
              continue;
            }

            // SE NÃO FOI O ROBÔ, FOI O BARBEIRO / ATENDENTE NO CELULAR OU NO WHATSAPP WEB!
            const { texto: textoAtendente, tipo: tipoMsgAtendente } = extrairTextoEInfoMensagem(msg);
            const textoLimpoAtendente = textoAtendente.toLowerCase();

            // Grava sempre no histórico de mensagens para visualização imediata no painel
            if (textoAtendente) {
              registrarMensagemNoHistorico(
                remoteJid,
                telLimpo,
                "HUMANO",
                (msg as any)?.pushName || "Barbeiro",
                textoAtendente,
                tipoMsgAtendente,
                timestampMsg,
                msg.key?.id
              );
            }

            // Ignorar mensagens antigas de sincronização de histórico (> 90s) para não disparar pausa em mensagens velhas
            if (ehMensagemAntiga) {
              continue;
            }

            // COMANDO OFICIAL: ASSUMIR ATENDIMENTO HUMANO (/atender)
            if (
              textoLimpoAtendente === "/atender" ||
              textoLimpoAtendente === "!atender" ||
              textoLimpoAtendente === "atender"
            ) {
              ativarPausaAtendimentoHumano(
                remoteJid,
                "Atendente assumiu com /atender",
                (msg as any)?.pushName,
                telContato
              );
              console.log(`[COMANDO /ATENDER] Atendente assumiu a conversa com ${remoteJid}! Elaine.IA em pausa por 30 minutos.`);
              continue;
            }

            // COMANDO AUXILIAR: LIBERAR ELAINE.IA ANTECIPADAMENTE (/ia, /retomar, /liberar, #ativar, #reativar)
            if (
              textoLimpoAtendente === "/ia" ||
              textoLimpoAtendente === "/retomar" ||
              textoLimpoAtendente === "/liberar" ||
              textoLimpoAtendente === "#ativar" ||
              textoLimpoAtendente === "#reativar"
            ) {
              removerPausaAtendimentoHumano(remoteJid, telContato);
              console.log(`[COMANDO /IA] Elaine.IA retomada manualmente para ${remoteJid}!`);
              continue;
            }

            // CANCELA IMEDIATAMENTE QUALQUER RESPOSTA PENDENTE NO BUFFER/TIMER DO ROBÔ PARA ESTE CLIENTE
            if (chatBuffers.has(remoteJid)) {
              const cb = chatBuffers.get(remoteJid);
              if (cb) {
                if (cb.timer) clearTimeout(cb.timer);
                cb.mensagens = [];
                cb.processando = false;
              }
            }

            // Qualquer mensagem digitada pelo atendente no celular ou WhatsApp Web ATIVA/RENOVA a pausa configurada
            ativarPausaAtendimentoHumano(
              remoteJid,
              "Atendente conversando no WhatsApp",
              (msg as any)?.pushName,
              telContato
            );
            registrarAtividadeConversa(remoteJid, {
              numero: telContato,
              nome: (msg as any)?.pushName,
              ultimaMensagem: textoAtendente || "Mensagem enviada pelo barbeiro",
              ultimoRemetente: "HUMANO",
              status: "HUMANO",
              motivoPausa: "Atendente conversando no WhatsApp"
            });
            console.log(`[PAUSA ROBÔ] Atendente humano enviou mensagem para ${remoteJid}. IA pausada pelo tempo configurado.`);
            continue;
          }

          // 2. MENSAGEM RECEBIDA DO CLIENTE (msg.key.fromMe = false)
          // Ignorar reações, mensagens apagadas, recibos de leitura e protocolos
          if (msg.message.protocolMessage || msg.message.reactionMessage) continue;

          // Deduplicação absoluta
          const msgId = msg.key.id;
          if (!msgId || mensagensProcessadas.has(msgId)) continue;
          mensagensProcessadas.add(msgId);

          // Salva mensagem completa no cache de contingência
          if (msg.message) {
            salvarMensagemNoCache(msgId, msg.key.remoteJid, { ...msg.message, key: msg.key, pushName: msg.pushName });
          }

          // Manter o cache controlado para evitar acúmulo de memória
          if (mensagensProcessadas.size > 2000) {
            const first = mensagensProcessadas.values().next().value;
            if (first) mensagensProcessadas.delete(first);
          }

          // Extrai texto e tipo de forma robusta
          const { texto: textoClienteOriginal, tipo: tipoMsgCliente } = extrairTextoEInfoMensagem(msg);
          const textoCliente = textoClienteOriginal.toLowerCase();
          const nomeCliente = msg.pushName || (msg as any)?.verifiedBizName || "Cliente";
          let emAtendimentoHumano = verificarAtendimentoHumanoAtivo(remoteJid, telContato);

          // SEMPRE GRAVAR NO HISTÓRICO DE MENSAGENS PARA O POPUP DO PAINEL EXIBIR O DIÁLOGO COMPLETO!
          const previewMsg = textoClienteOriginal || (tipoMsgCliente === "audio" ? "🎙️ Áudio" : (tipoMsgCliente === "imagem" ? "📷 Imagem" : "Mensagem"));
          registrarMensagemNoHistorico(
            remoteJid,
            telLimpo,
            "CLIENTE",
            nomeCliente,
            previewMsg,
            tipoMsgCliente,
            timestampMsg,
            msg.key?.id
          );

          // Se for mensagem antiga (> 5 minutos), NÃO dispara resposta da IA, mas ela já está salva no histórico!
          if (ehMensagemAntiga) {
            console.log(`[BOT HISTÓRICO IGNORADO] Mensagem antiga (${Math.round((Date.now() - timestampMsg) / 1000)}s) de ${remoteJid} ignorada para evitar resposta retroativa.`);
            continue;
          }

          // 3. SE HOUVER COMANDO EXPLÍCITO DE REATIVAÇÃO (OU CANCELAMENTO QUANDO A PAUSA FOI AUTOMÁTICA DO ROBÔ)
          if (emAtendimentoHumano && deveReativarBotDurantePausa(remoteJid, [textoCliente], telContato)) {
            removerPausaAtendimentoHumano(remoteJid, telContato);
            emAtendimentoHumano = false;
            console.log(`[ROBÔ REATIVADO] Conversa com ${remoteJid} reativada durante pausa ('${textoCliente}')!`);
          }

          // Atualiza lista de conversas ativas no painel
          registrarAtividadeConversa(remoteJid, {
            numero: telLimpo,
            nome: nomeCliente,
            ultimaMensagem: previewMsg,
            ultimoRemetente: "CLIENTE",
            status: emAtendimentoHumano ? "HUMANO" : "IA"
          });

          // VERIFICAÇÃO DE PAUSA GLOBAL DO ROBÔ (Pausado no painel)
          if (isRoboPausado()) {
            console.log(`[ROBÔ PAUSADO GLOBALMENTE] Mensagem de ${remoteJid} registrada no painel, mas não respondida (pausa ativa): '${textoCliente}'`);
            continue;
          }

          // Extrair se é áudio (PTT) ou mídia de comprovante/foto
          const ehAudio = (tipoMsgCliente === "audio");
          const ehImagem = (tipoMsgCliente === "imagem" || tipoMsgCliente === "documento" || tipoMsgCliente === "video");

          // SE O CLIENTE ENVIAR COMPROVANTE (IMAGEM / DOCUMENTO / VÍDEO) ENQUANTO EM ATENDIMENTO HUMANO:
          // ENCAMINHA IMEDIATAMENTE PARA O GRUPO DA EQUIPE para os barbeiros ficarem cientes do recebimento!
          if (emAtendimentoHumano && ehImagem) {
            encaminharComprovanteAoGrupoElaine({
              rawMsg: msg,
              remoteJid,
              nomeCliente,
              telefoneCliente: telLimpo,
              legendaTexto: textoClienteOriginal,
              tipoMidia: tipoMsgCliente
            }).catch(() => {});
            console.log(`[GRUPO ELAINE] Comprovante de ${nomeCliente} recebido durante atendimento humano encaminhado ao grupo!`);
            continue;
          }

          // Se continuar em atendimento humano ativo (e cliente não enviou comando de reativação nem comprovante)
          if (emAtendimentoHumano) {
            ativarPausaAtendimentoHumano(
              remoteJid,
              "Conversa ativa com atendente humano",
              nomeCliente,
              telContato,
              true
            );
            console.log(`[ROBÔ SILENCIADO] Atendimento humano em andamento com ${remoteJid}. Mensagem registrada no painel.`);
            continue;
          }

          // 5. Preservar notificações no celular:
          // NÃO marcamos como lida no Baileys (sock.readMessages) para que o WhatsApp do barbeiro
          // toque, vibre e exiba o aviso de mensagem não lida normalmente no celular.

          // 7. Enfileirar no buffer inteligente com debounce por chat
          if (!chatBuffers.has(remoteJid)) {
            chatBuffers.set(remoteJid, {
              mensagens: [],
              timer: null,
              processando: false
            });
          }
          const chatState = chatBuffers.get(remoteJid)!;

          chatState.mensagens.push({
            texto: textoCliente,
            ehAudio,
            ehImagem,
            pushName: msg.pushName || (msg as any)?.verifiedBizName,
            senderPn: (msg.key as any)?.senderPn,
            participantPn: (msg.key as any)?.participantPn,
            rawMsg: msg
          });

          // Se o robô já está ativamente enviando uma resposta para este chat:
          // A nova mensagem fica guardada na fila e NUNCA é descartada!
          if (chatState.processando) {
            console.log(`[BOT FILA] Mensagem de ${remoteJid} adicionada à fila (robô ocupado respondendo)`);
            continue;
          }

          // Se não está processando, reinicia a janela de debounce (2200ms)
          // Isso junta frases consecutivas que o cliente envia rapidamente (ex: "oi" ... "não vou conseguir ir às 9")
          if (chatState.timer) {
            clearTimeout(chatState.timer);
          }

          chatState.timer = setTimeout(async () => {
            chatState.timer = null;
            await dispararProcessamentoChat(remoteJid);
          }, 2200);
        } catch (err) {
          console.error("Erro ao processar mensagem do robô:", err);
        }
      }
    });

    return { status: connectionStatus, qr: currentQr, numero: connectedNumber };
  } catch (err) {
    isConnecting = false;
    connectionStatus = "DESCONECTADO";
    console.error("Erro ao inicializar WhatsApp Baileys:", err);
    return { status: connectionStatus, qr: null, numero: null };
  }
}


// Estado de Pausa Global do Robô (mantém a conexão ativa, mas suspende as respostas automáticas)
let roboPausadoGlobalmente = false;

export function isRoboPausado(): boolean {
  try {
    const db = getDb();
    const cfg: any = db.prepare("SELECT robo_pausado, licenca_status FROM configuracoes WHERE id = 'default'").get();
    // Se a licença da barbearia estiver suspensa por inadimplência, o robô é forçado a pausar
    if (cfg?.licenca_status === "BLOQUEADO") {
      return true;
    }
    if (cfg && cfg.robo_pausado !== undefined && cfg.robo_pausado !== null) {
      roboPausadoGlobalmente = Boolean(cfg.robo_pausado);
    }
  } catch (e) {}
  return roboPausadoGlobalmente;
}

export function setRoboPausado(pausado: boolean): boolean {
  roboPausadoGlobalmente = pausado;
  try {
    const db = getDb();
    db.prepare("UPDATE configuracoes SET robo_pausado = ? WHERE id = 'default'").run(pausado ? 1 : 0);
    console.log(`[ROBÔ PAUSA GLOBAL] Estado alterado para: ${pausado ? "PAUSADO" : "ATIVO"}`);
  } catch (e) {
    console.error("[PAUSA GLOBAL] Erro ao persistir no SQLite:", e);
  }
  return roboPausadoGlobalmente;
}

export function getBotStatus() {
  return { status: connectionStatus, qr: currentQr, numero: connectedNumber, pausado: isRoboPausado() };
}

export async function desconectarBot() {
  isConnecting = false;
  if (sock) {
    try {
      sock.ev?.removeAllListeners("messages.upsert");
      sock.ev?.removeAllListeners("connection.update");
      sock.ev?.removeAllListeners("creds.update");
      await sock.logout().catch(() => {});
      sock.end?.();
    } catch (e) {}
    sock = null;
  }
  mensagensProcessadas.clear();
  chatBuffers.clear();
  connectionStatus = "DESCONECTADO";
  currentQr = null;
  connectedNumber = null;

  try {
    if (fs.existsSync(AUTH_DIR)) {
      const arquivos = fs.readdirSync(AUTH_DIR);
      for (const arq of arquivos) {
        try {
          fs.unlinkSync(path.join(AUTH_DIR, arq));
        } catch (e) {}
      }
      try {
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
      } catch (e) {}
    }
  } catch (e) {
    console.warn("[BOT] Aviso ao limpar auth_dir:", (e as any)?.message);
  }

  return { success: true };
}

function obterCatalogoServicosFormatado(db: any): string {
  const rows: any[] = db.prepare(`
    SELECT nome, categoria, preco, preco_a_partir_de 
    FROM servicos 
    WHERE ativo = 1 
    ORDER BY preco ASC
  `).all() || [];

  if (rows.length === 0) return "Nenhum serviço cadastrado no momento. Consulte nossa equipe!";

  function classificar(s: any): "Cabelo" | "Barba" | "Química" | "Combos" | "Outros" {
    const n = (s.nome || "").toLowerCase();
    const c = (s.categoria || "").toLowerCase();
    if (
      c === "combos" ||
      n.includes("combo") ||
      n.includes("+") ||
      (n.includes("corte") && (n.includes("barba") || n.includes("prog") || n.includes("botox") || n.includes("relax") || n.includes("sobrancelha") || n.includes("sob")))
    ) {
      return "Combos";
    }
    if (
      c === "quimica" ||
      c === "química" ||
      n.includes("luzes") ||
      n.includes("platinado") ||
      n.includes("nevou") ||
      n.includes("progressiva") ||
      n.includes("botox") ||
      n.includes("selagem") ||
      n.includes("relaxamento") ||
      n.includes("coloração") ||
      n.includes("coloracao") ||
      n.includes("matizador") ||
      n.includes("descolor")
    ) {
      return "Química";
    }
    if (c === "barba" || n.includes("barba")) {
      return "Barba";
    }
    if (c === "cabelo" || n.includes("corte") || n.includes("penteado") || n.includes("sobrancelha") || n.includes("hidratação") || n.includes("hidratacao")) {
      return "Cabelo";
    }
    return "Outros";
  }

  const grupos: Record<string, any[]> = {
    "Cabelo": [],
    "Barba": [],
    "Química": [],
    "Combos": [],
    "Outros": []
  };

  for (const r of rows) {
    const cat = classificar(r);
    grupos[cat].push(r);
  }

  // Ordenar Cabelo colocando "Corte" tradicional no topo
  grupos["Cabelo"].sort((a, b) => {
    if (a.nome.toLowerCase() === "corte") return -1;
    if (b.nome.toLowerCase() === "corte") return 1;
    return Number(a.preco) - Number(b.preco);
  });

  const titulos: Record<string, string> = {
    "Cabelo": "✂️ *CORTES & CABELO*",
    "Barba": "🧔 *SERVIÇOS DE BARBA*",
    "Química": "⚡ *QUÍMICAS, LUZES & PLATINADO*",
    "Combos": "🔥 *COMBOS & PACOTES*",
    "Outros": "💈 *OUTROS SERVIÇOS*"
  };

  const blocos: string[] = [];
  for (const [k, arr] of Object.entries(grupos)) {
    if (arr.length === 0) continue;
    const linhas = arr.map(s => {
      const precoFormatado = Number(s.preco).toFixed(2).replace(".", ",");
      const aPartir = s.preco_a_partir_de ? " (a partir de)" : "";
      return `• *${s.nome}* - R$ ${precoFormatado}${aPartir}`;
    });
    blocos.push(`${titulos[k]}\n${linhas.join("\n")}`);
  }

  return blocos.join("\n\n");
}

function obterServicosBarbaFormatado(db: any): string {
  const rows: any[] = db.prepare(`
    SELECT nome, preco, preco_a_partir_de 
    FROM servicos 
    WHERE ativo = 1 AND (categoria = 'Barba' OR nome LIKE '%barba%')
    ORDER BY preco ASC
  `).all() || [];

  if (rows.length === 0) return "Consulte nossos valores de barba pelo Booksy!";

  return rows.map(s => {
    const precoFormatado = Number(s.preco).toFixed(2).replace(".", ",");
    const aPartir = s.preco_a_partir_de ? " (a partir de)" : "";
    return `👉 *${s.nome}*: R$ ${precoFormatado}${aPartir}`;
  }).join("\n");
}

function obterServicosQuimicaFormatado(db: any): string {
  const rows: any[] = db.prepare(`
    SELECT nome, preco, preco_a_partir_de 
    FROM servicos 
    WHERE ativo = 1 AND (
      nome LIKE '%platinado%' OR 
      nome LIKE '%luzes%' OR 
      nome LIKE '%progressiva%' OR 
      nome LIKE '%botox%' OR 
      nome LIKE '%selagem%' OR 
      nome LIKE '%colora%' OR 
      nome LIKE '%relaxamento%'
    )
    ORDER BY preco ASC
  `).all() || [];

  if (rows.length === 0) return "Consulte nossos procedimentos químicos pelo Booksy!";

  return rows.map(s => {
    const precoFormatado = Number(s.preco).toFixed(2).replace(".", ",");
    const aPartir = s.preco_a_partir_de ? " (a partir de)" : "";
    return `⚡ *${s.nome}*: R$ ${precoFormatado}${aPartir}`;
  }).join("\n");
}

function obterPlanosVipFormatados(db: any): string {
  const rows: any[] = db.prepare(`
    SELECT nome, preco_mensal, cortes_cabelo_inclusos, barbas_inclusas, inclui_sobrancelha, descricao 
    FROM planos 
    WHERE ativo = 1 
    ORDER BY preco_mensal ASC
  `).all() || [];

  if (rows.length === 0) return "Consulte nossos planos VIP diretamente com a equipe!";

  const blocos = rows.map((p) => {
    const precoFormatado = Number(p.preco_mensal).toFixed(2).replace(".", ",");
    const linhas: string[] = [];
    if (p.cortes_cabelo_inclusos > 0) {
      linhas.push(`• ${p.cortes_cabelo_inclusos} cortes de cabelo no mês (1 por semana)`);
    }
    if (p.barbas_inclusas > 0) {
      linhas.push(`• ${p.barbas_inclusas} barbas no mês`);
    }
    if (p.inclui_sobrancelha) {
      linhas.push(`• Sobrancelhas inclusas`);
    }
    if (p.descricao && !p.descricao.includes("corte por semana")) {
      linhas.push(`• ${p.descricao}`);
    } else if (p.descricao && p.descricao.includes("desconto")) {
      linhas.push(`• 10% de desconto em pomadas e produtos`);
    }
    return `🏆 *Plano ${p.nome}:* R$ ${precoFormatado}/mês\n${linhas.join("\n")}`;
  });

  return blocos.join("\n\n");
}

function extrairCoordenadas(textoOuUrl: string): { lat: number; lng: number } | null {
  if (!textoOuUrl || typeof textoOuUrl !== "string") return null;

  // 1. Padrão @lat,lng (ex: https://www.google.com/maps/@-23.550520,-46.633308,17z)
  const matchArroba = textoOuUrl.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (matchArroba) {
    return { lat: parseFloat(matchArroba[1]), lng: parseFloat(matchArroba[2]) };
  }

  // 2. Padrão query param q=lat,lng ou ll=lat,lng ou query=lat,lng
  const matchQuery = textoOuUrl.match(/[?&](?:q|ll|query)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (matchQuery) {
    return { lat: parseFloat(matchQuery[1]), lng: parseFloat(matchQuery[2]) };
  }

  // 3. Padrão data=!3dlat!4dlng (links de locais no Google Maps)
  const matchData = textoOuUrl.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (matchData) {
    return { lat: parseFloat(matchData[1]), lng: parseFloat(matchData[2]) };
  }

  // 4. Padrão direto "lat, lng" (ex: -23.550520, -46.633308)
  const matchDireto = textoOuUrl.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (matchDireto) {
    return { lat: parseFloat(matchDireto[1]), lng: parseFloat(matchDireto[2]) };
  }

  return null;
}

async function processarMensagemRobo(
  remoteJid: string,
  numeroLimpo: string,
  texto: string,
  extraInfo?: {
    senderPn?: string;
    participantPn?: string;
    pushName?: string;
    ehAudio?: boolean;
    ehImagem?: boolean;
    rawMsg?: any;
    audioOriginal?: boolean;
    transcricaoAudio?: string;
    inicioExecucao?: number;
    bypassPausaHumanaPorComando?: boolean;
  }
) {
  const db = getDb();
  const inicioExecucao = extraInfo?.inicioExecucao || Date.now();

  // Obter configurações da barbearia
  const config: Record<string, any> = db.prepare("SELECT * FROM configuracoes WHERE id = 'default'").get() as any || {};

  // Obter todas as mensagens configuradas no SQLite
  const msgsRows: any[] = db.prepare("SELECT * FROM bot_mensagens").all() || [];
  const templates: Record<string, string> = {};
  for (const row of msgsRows) {
    templates[String(row.id)] = String(row.mensagem);
  }

  // Identificação robusta e inteligente do Mensalista VIP (compatível com LID e números com/sem o 9)
  let mensalista: Record<string, any> | null = null;
  const isLid = remoteJid.endsWith("@lid") || numeroLimpo.length >= 14;

  // 1. Busca direta por LID no SQLite
  if (isLid) {
    mensalista = db.prepare(
      `SELECT m.*, p.nome as plano_nome 
       FROM mensalistas m 
       LEFT JOIN planos p ON m.plano_id = p.id 
       WHERE m.status = 'ATIVO' AND (m.whatsapp_lid = ? OR m.whatsapp_lid = ? OR m.whatsapp_lid LIKE ?)`
    ).get(remoteJid, numeroLimpo, `%${numeroLimpo}%`) as any || null;
  }

  // 2. Se não encontrou por LID, verificar no cache em memória lidToPhoneMap
  let telefoneParaBusca = "";
  if (isLid) {
    if (lidToPhoneMap.has(remoteJid)) {
      telefoneParaBusca = lidToPhoneMap.get(remoteJid)!;
    } else if (lidToPhoneMap.has(numeroLimpo)) {
      telefoneParaBusca = lidToPhoneMap.get(numeroLimpo)!;
    }
  }

  // 3. Verificar se o pacote WhatsApp trouxe senderPn ou participantPn
  if (!telefoneParaBusca && extraInfo?.senderPn) {
    telefoneParaBusca = String(extraInfo.senderPn).replace(/\D/g, "");
  }
  if (!telefoneParaBusca && extraInfo?.participantPn) {
    telefoneParaBusca = String(extraInfo.participantPn).replace(/\D/g, "");
  }

  // 4. Se o remoteJid for @s.whatsapp.net, o próprio remoteJid é o telefone
  if (!telefoneParaBusca && remoteJid.endsWith("@s.whatsapp.net")) {
    telefoneParaBusca = numeroLimpo;
  }

  // 5. Se temos um número de telefone identificado, buscar no banco pelos últimos 8 dígitos
  if (!mensalista && telefoneParaBusca && telefoneParaBusca.length >= 8) {
    const ultimos8 = telefoneParaBusca.slice(-8);
    mensalista = db.prepare(
      `SELECT m.*, p.nome as plano_nome 
       FROM mensalistas m 
       LEFT JOIN planos p ON m.plano_id = p.id 
       WHERE m.status = 'ATIVO' AND replace(replace(replace(replace(replace(m.whatsapp, '(', ''), ')', ''), '-', ''), ' ', ''), '+', '') LIKE ?`
    ).get(`%${ultimos8}%`) as any || null;

    // Se encontrou e o chat atual é LID, salvar imediatamente no banco para as próximas consultas
    if (mensalista && isLid) {
      try {
        db.prepare("UPDATE mensalistas SET whatsapp_lid = ? WHERE id = ?").run(remoteJid, mensalista.id);
        lidToPhoneMap.set(remoteJid, telefoneParaBusca);
        lidToPhoneMap.set(numeroLimpo, telefoneParaBusca);
        console.log(`[BOT AUTO-VINCULO] LID ${remoteJid} vinculado ao mensalista ${mensalista.nome}!`);
      } catch (e) {}
    }
  }

  // 6. Se ainda não encontrou e é LID, tentar sincronizar sob demanda com o WhatsApp agora
  if (!mensalista && isLid && sock && connectionStatus === "CONECTADO") {
    try {
      await sincronizarLidsMensalistas();
      mensalista = db.prepare(
        `SELECT m.*, p.nome as plano_nome 
         FROM mensalistas m 
         LEFT JOIN planos p ON m.plano_id = p.id 
         WHERE m.status = 'ATIVO' AND (m.whatsapp_lid = ? OR m.whatsapp_lid = ? OR m.whatsapp_lid LIKE ?)`
      ).get(remoteJid, numeroLimpo, `%${numeroLimpo}%`) as any || null;
    } catch (e) {}
  }

  // 7. Fallback inteligente por pushName (se for LID e ainda sem identificação)
  if (!mensalista && isLid && extraInfo?.pushName) {
    const primeiroNomePush = String(extraInfo.pushName).split(" ")[0].trim().toLowerCase();
    if (primeiroNomePush.length >= 3) {
      const candidatos: any[] = db.prepare(
        `SELECT m.*, p.nome as plano_nome 
         FROM mensalistas m 
         LEFT JOIN planos p ON m.plano_id = p.id 
         WHERE m.status = 'ATIVO' AND (LOWER(m.nome) LIKE ? OR LOWER(m.nome) LIKE ?)`
      ).all(`${primeiroNomePush}%`, `% ${primeiroNomePush}%`) as any || [];

      if (candidatos.length === 1 && candidatos[0]) {
        const mEncontrado: any = candidatos[0];
        mensalista = mEncontrado;
        try {
          db.prepare("UPDATE mensalistas SET whatsapp_lid = ? WHERE id = ?").run(remoteJid, mEncontrado.id);
          const telMens = String(mEncontrado.whatsapp).replace(/\D/g, "");
          lidToPhoneMap.set(remoteJid, telMens);
          lidToPhoneMap.set(numeroLimpo, telMens);
          console.log(`[BOT VINCULO POR NOME] LID ${remoteJid} vinculado ao mensalista ${mEncontrado.nome} via pushName "${extraInfo.pushName}"`);
        } catch (e) {}
      }
    }
  }

  const nomeCliente = String(mensalista?.nome || extraInfo?.pushName || "Amigo");
  const telefoneRealCliente = String(mensalista?.whatsapp || telefoneParaBusca || numeroLimpo);

  // Registrar atividade da conversa no histórico permanente de atendimentos
  registrarAtividadeConversa(remoteJid, {
    numero: telefoneRealCliente,
    nome: nomeCliente,
    ultimaMensagem: texto,
    ultimoRemetente: "CLIENTE",
    status: verificarAtendimentoHumanoAtivo(remoteJid) ? "HUMANO" : "IA"
  });
  const barbearia = String(config.nome_barbearia || "GM Barbershop");
  const linkBooksy = String(config.link_booksy || "https://booksy.com");
  const chavePix = String(config.chave_pix || config.telefone_principal || "11960129564");
  const endereco = String(config.endereco || "Rua Exemplo da GM, 100 - São Paulo/SP");
  const horario = String(config.horario_funcionamento || "Terça a Sábado das 09h às 20h");

  // Obter coordenadas GPS limpas
  let latGps: number | null = (config.latitude !== null && config.latitude !== undefined && config.latitude !== "") ? Number(config.latitude) : null;
  let lngGps: number | null = (config.longitude !== null && config.longitude !== undefined && config.longitude !== "") ? Number(config.longitude) : null;
  if ((latGps === null || lngGps === null || isNaN(latGps) || isNaN(lngGps)) && config.link_google_maps) {
    const extraido = extrairCoordenadas(config.link_google_maps);
    if (extraido) {
      latGps = extraido.lat;
      lngGps = extraido.lng;
    }
  }

  // Link do Google Maps limpo e curto (evita quebrar linhas feias como Aw%3D%3D no WhatsApp)
  let maps = String(config.link_google_maps || "https://maps.google.com");
  if (latGps !== null && lngGps !== null && !isNaN(latGps) && !isNaN(lngGps)) {
    maps = `https://maps.google.com/?q=${latGps},${lngGps}`;
  }

  // Helper para substituir todas as variáveis dinâmicas em qualquer mensagem
  const preencherTemplate = (templateId: string, fallback: string, extras: Record<string, string> = {}) => {
    let msg = templates[templateId] || fallback;

    // Obter lista formatada de planos VIPs cadastrados no banco (100% dinâmico e sincronizado com o painel!)
    if (msg.includes("{lista_planos}")) {
      msg = msg.replace(/{lista_planos}/g, obterPlanosVipFormatados(db));
    } else if (msg.includes("🏆 *Plano Corte Semanal GM:*")) {
      const regexBlocoPlanos = /🏆 \*Plano Corte Semanal GM:[\s\S]*?(?=🔑 \*Chave Pix|👉 \*Para assinar|━━━━━━━━━━━━━━━━━━━━)/;
      msg = msg.replace(regexBlocoPlanos, obterPlanosVipFormatados(db) + "\n\n");
    }

    // Obter lista formatada de serviços cadastrados no banco (100% dinâmico e real)
    if (msg.includes("{lista_servicos}")) {
      msg = msg.replace(/{lista_servicos}/g, obterCatalogoServicosFormatado(db));
    }

    // Obter serviços específicos de barba cadastrados no banco
    if (msg.includes("{servicos_barba}")) {
      msg = msg.replace(/{servicos_barba}/g, obterServicosBarbaFormatado(db));
    }

    // Obter procedimentos químicos cadastrados no banco
    if (msg.includes("{servicos_quimica}")) {
      msg = msg.replace(/{servicos_quimica}/g, obterServicosQuimicaFormatado(db));
    }

    // Obter lista formatada de barbeiros cadastrados no banco
    if (msg.includes("{lista_barbeiros}")) {
      const barbeirosRows: any[] = db.prepare("SELECT id, nome, telefone_whatsapp FROM barbeiros WHERE ativo = 1").all() || [];
      const listaB = barbeirosRows.map((b) => `👉 *${b.nome}* (digite *${b.nome.split(" ")[0]}*)`).join("\n");
      msg = msg.replace(/{lista_barbeiros}/g, listaB);
    }

    // Formatar detalhes inteligentes dos créditos (somente exibe o que o plano do cliente realmente possui!)
    let detalhesSaldo = "";
    if (mensalista) {
      const linhas: string[] = [];
      const cortes = Number(mensalista.cortes_restantes ?? 0);
      const barbas = Number(mensalista.barbas_restantes ?? 0);
      const sobrancelhas = Number(mensalista.sobrancelhas_restantes ?? 0);

      // Sempre exibe cortes se o plano for de corte ou tiver saldo
      if (cortes > 0 || (mensalista.cortes_cabelo_inclusos ?? 0) > 0 || (!barbas && !sobrancelhas)) {
        linhas.push(`✂️ *Cortes de Cabelo Restantes:* ${cortes}`);
      }

      // Somente exibe Barba se o plano incluir barba ou tiver saldo de barba
      if (barbas > 0 || (mensalista.barbas_inclusas ?? 0) > 0) {
        linhas.push(`🧔 *Barba Restante:* ${barbas}`);
      }

      // Somente exibe Sobrancelha se o plano incluir sobrancelha ou tiver saldo de sobrancelha
      if (sobrancelhas > 0 || (mensalista.inclui_sobrancelha ?? 0) > 0) {
        linhas.push(`✨ *Sobrancelha Restante:* ${sobrancelhas}`);
      }

      detalhesSaldo = linhas.join("\n");
    }

    // Limpar qualquer menção antiga de Barboterapia ou linhas vazias
    msg = msg.replace(/🧔 \*?Barboterapias? Restantes?:\*? \{?barbas\}?\n?/gi, "");
    msg = msg.replace(/✨ \*?Sobrancelhas? Restantes?:\*? \{?sobrancelhas\}?\n?/gi, "");
    msg = msg.replace(/barboterapia/gi, "barba");
    msg = msg.replace(/Barboterapia/g, "Barba");
    msg = msg.replace(/{detalhes_saldo}/g, detalhesSaldo);
    msg = msg.replace(/{detalhes_creditos}/g, detalhesSaldo);

    // Substituições Globais
    msg = msg
      .replace(/{cliente}/g, nomeCliente)
      .replace(/{barbearia}/g, barbearia)
      .replace(/{link_booksy}/g, linkBooksy)
      .replace(/{pix}/g, chavePix)
      .replace(/{endereco}/g, endereco)
      .replace(/{maps}/g, maps)
      .replace(/{horario}/g, horario)
      .replace(/{cortes}/g, String(mensalista?.cortes_restantes ?? 0))
      .replace(/{barbas}/g, String(mensalista?.barbas_restantes ?? 0))
      .replace(/{sobrancelhas}/g, String(mensalista?.sobrancelhas_restantes ?? 0))
      .replace(/{vencimento}/g, (() => {
        if (!mensalista?.data_vencimento) return "Sem plano ativo";
        const parts = String(mensalista.data_vencimento).split("-");
        return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : String(mensalista.data_vencimento);
      })())
      .replace(/{plano}/g, String(mensalista?.plano_nome ?? "VIP Mensalista"));

    // Substituições extras opcionais
    for (const [key, val] of Object.entries(extras)) {
      msg = msg.replace(new RegExp(`{${key}}`, "g"), val);
    }

    return msg;
  };

  // Helper seguro para envio de mensagem com simulação de digitação humana (Anti-Ban / Proteção Meta)
  const enviarRespostaHumanizada = async (textoResposta: string) => {
    try {
      // Se um atendente humano assumiu a conversa enquanto a IA processava, aborta antes de responder
      if (!ehComandoReativarBot(texto) && humanoAssumiuApos(remoteJid, inicioExecucao, telefoneRealCliente)) {
        console.log(`[ROBÔ ABORTADO] Atendente humano assumiu a conversa com ${remoteJid} durante o processamento. Resposta da IA descartada.`);
        return;
      }

      // Converte **negrito** estilo Markdown para *negrito* padrão oficial do WhatsApp
      let textoFinal = textoResposta.replace(/\*\*([^*\n]+)\*\*/g, "*$1*");

      // 1. Simular status "digitando..." (composing)
      await sock.sendPresenceUpdate("composing", remoteJid);
      
      // 2. Tempo de digitação ágil e natural (1.2 a 3.5 segundos)
      const tempoDigitacao = Math.min(3500, Math.max(1200, Math.round(textoFinal.length * 10 + (Math.random() * 600 - 300))));
      await new Promise(r => setTimeout(r, tempoDigitacao));
      
      // 3. Pausa breve natural antes do envio (200ms a 400ms)
      await sock.sendPresenceUpdate("paused", remoteJid);
      await new Promise(r => setTimeout(r, 200 + Math.random() * 200));

      // Revalida se o barbeiro não interveio durante o delay de digitação
      if (!ehComandoReativarBot(texto) && humanoAssumiuApos(remoteJid, inicioExecucao, telefoneRealCliente)) {
        await sock.sendPresenceUpdate("paused", remoteJid).catch(() => {});
        console.log(`[ROBÔ ABORTADO] Atendente humano assumiu a conversa com ${remoteJid} durante a digitação. Resposta da IA descartada.`);
        return;
      }
      
      // 4. Enviar mensagem
      await enviarMensagemDoBot(remoteJid, { text: textoFinal });
    } catch (e) {
      console.error("Erro ao enviar mensagem:", e);
    }
  };

  // =========================================================================
  // FLUXO DE ROTEAMENTO DINÂMICO E TREINAMENTO DE RESPOSTAS
  // =========================================================================

  // =========================================================================
  // 1. COMANDOS ADMINISTRATIVOS EXCLUSIVOS DO ATENDENTE / BARBEIRO
  // =========================================================================

  // COMANDO #INICIAR / #PAUSAR (Barbeiro assume manualmente a conversa no celular)
  if (texto === "#iniciar" || texto === "#pausar") {
    ativarPausaAtendimentoHumano(remoteJid, "Atendimento humano assumido via comando", extraInfo?.pushName, numeroLimpo);
    const resposta = `👨‍💼 *Atendimento Iniciado:* Nosso profissional da equipe *${barbearia}* acabou de assumir a conversa e falará diretamente com você a partir de agora! 💈`;
    await enviarRespostaHumanizada(resposta);
    return;
  }

  // COMANDO #ATIVAR / #REATIVAR (Barbeiro devolve o atendimento para a Elaine.IA)
  if (texto === "#ativar" || texto === "#reativar") {
    removerPausaAtendimentoHumano(remoteJid);
    const resposta = `✨ *Atendimento Reativado!* Sou a Elaine.IA, assistente virtual da *${barbearia}*, e estou de volta à sua disposição. Como posso te ajudar? 💈`;
    await enviarRespostaHumanizada(resposta);
    return;
  }

  // =========================================================================
  // 2. SE O CLIENTE ENVIOU UM ÁUDIO:
  // Elaine.IA ouve o áudio através do Google Gemini e transcreve fielmente!
  // Se for saudação ou dúvida, responde em texto naturalmente sem travar a conversa.
  // Se for pedido de falar com barbeiro/atraso, encaminha para o Anti-Spam real.
  // Se falhar o download ou compreensão, ativa o fallback humanizado.
  // =========================================================================
  if (extraInfo?.ehAudio) {
    let audioBuffer: Buffer | null = null;
    try {
      if (extraInfo.rawMsg) {
        audioBuffer = await downloadMediaMessage(
          extraInfo.rawMsg,
          "buffer",
          {},
          {
            logger: pino({ level: "silent" }),
            reuploadRequest: sock?.updateMediaMessage
          }
        ) as Buffer;
      }
    } catch (downloadErr: any) {
      console.warn(`[BOT ÁUDIO] Falha ao baixar mídia de áudio de ${remoteJid}:`, downloadErr.message);
    }

    let transcricao: string | null = null;
    if (audioBuffer && audioBuffer.length > 0) {
      const mime = extraInfo.rawMsg?.message?.audioMessage?.mimetype || "audio/ogg; codecs=opus";
      console.log(`[BOT ÁUDIO] Áudio baixado (${audioBuffer.length} bytes). Enviando para o Gemini transcrever...`);
      transcricao = await transcreverAudioComGemini(audioBuffer, mime);
    }

    if (transcricao && transcricao.trim().length > 0) {
      console.log(`[BOT ÁUDIO] Elaine.IA ouviu o áudio de ${remoteJid}: "${transcricao}"`);

      // Atualiza o painel para os barbeiros verem o que o cliente falou
      registrarAtividadeConversa(remoteJid, {
        numero: telefoneRealCliente,
        nome: nomeCliente,
        ultimaMensagem: `🎙️ [Áudio]: "${transcricao}"`,
        ultimoRemetente: "CLIENTE",
        status: "IA"
      });
      registrarMensagemNoHistorico(
        remoteJid,
        telefoneRealCliente,
        "CLIENTE",
        nomeCliente,
        `🎙️ [Áudio]: "${transcricao}"`,
        "audio"
      );

      // Prossegue o fluxo normal com o texto compreendido
      const textoFinalCliente = texto ? `${texto} [Áudio]: ${transcricao}` : transcricao;
      await processarMensagemRobo(remoteJid, numeroLimpo, textoFinalCliente, {
        ...extraInfo,
        ehAudio: false,
        audioOriginal: true,
        transcricaoAudio: transcricao,
        inicioExecucao
      });
      return;
    } else {
      console.warn(`[BOT ÁUDIO] Áudio inaudível ou falha na transcrição para ${remoteJid}. Enviando fallback.`);
      const respostaAudio = `Olá, *${nomeCliente}*! Sou a Elaine.IA, assistente virtual da *${barbearia}*. Recebi seu áudio com sucesso! 🎧\n\nNão consegui compreender o áudio com clareza, mas nossa equipe já foi notificada para ouvir com atenção e te responder em breve. Caso deseje agendar seu horário sem fila, você também pode acessar diretamente nosso Booksy:\n👉 *${linkBooksy}*`;
      await enviarRespostaHumanizada(respostaAudio);
      ativarPausaAtendimentoHumano(remoteJid, "Cliente enviou áudio", extraInfo?.pushName, telefoneRealCliente);
      return;
    }
  }

  // =========================================================================
  // 3. SE O CLIENTE ENVIOU IMAGEM / FOTO / COMPROVANTE (com ou sem legenda):
  // Informa o cliente com delicadeza e encaminha imediatamente para o grupo oficial da equipe "Elaine.IA"
  // Não silencia o robô para que o cliente possa continuar conversando normalmente logo em seguida
  // =========================================================================
  if (extraInfo?.ehImagem) {
    const respostaImagem = `Recebi seu comprovante / foto, *${nomeCliente}*! 📸✨\n\nJá encaminhei diretamente no grupo oficial da nossa equipe para os barbeiros conferirem o recebimento! 💈\n\nCaso queira garantir ou agendar seu próximo horário no Booksy:\n👉 *${linkBooksy}* ✂️`;
    await enviarRespostaHumanizada(respostaImagem);

    // Encaminha a imagem/documento com legenda completa para o grupo da equipe "Elaine.IA"
    await encaminharComprovanteAoGrupoElaine({
      rawMsg: extraInfo.rawMsg,
      remoteJid,
      nomeCliente,
      telefoneCliente: telefoneRealCliente,
      legendaTexto: texto,
      tipoMidia: "imagem"
    });
    return;
  }

  // Se o texto for vazio (sem áudio nem mídia), encerra
  if (!texto) {
    return;
  }

  const tLimpoMsg = texto.toLowerCase().trim();

  // Se o cliente enviou mensagem em texto informando que fez Pix / pagamento
  if (ehMensagemDePagamentoPix(tLimpoMsg)) {
    await encaminharComprovanteAoGrupoElaine({
      remoteJid,
      nomeCliente,
      telefoneCliente: telefoneRealCliente,
      legendaTexto: texto,
      tipoMidia: "texto"
    });
  }

  // =========================================================================
  // 3.8. TRATAMENTO INTELIGENTE DE ATRASOS, ESQUECIMENTO DE CORTE E ALERTAS PARA BARBEIROS
  // Pergunta com qual barbeiro o cliente agendou e envia alerta no WhatsApp do profissional
  // Respondendo de forma formal, amigável e respeitosa
  // =========================================================================
  const barbeirosAtivos: any[] = db.prepare("SELECT * FROM barbeiros WHERE ativo = 1").all() || [];
  const agoraAlerta = Date.now();
  const connectedDigits = String(connectedNumber || "").replace(/\D/g, "");

  // Helper centralizado para disparar alerta privado no WhatsApp do barbeiro + informativo com @menção no grupo Elaine.IA
  const despacharNotificacaoBarbeiroEGrupo = async ({
    tipo,
    barbeiroAlvo,
    textoOriginal,
    msgPrivadaBuilder,
    msgGrupoBuilder,
    genericoQualquerBarbeiro = false,
    tagLog = "ALERTA BARBEIRO"
  }: {
    tipo: "atraso" | "solicitacao" | "agendamento" | "cancelamento";
    barbeiroAlvo: any;
    textoOriginal: string;
    msgPrivadaBuilder: (ctx: { nomeBarbeiro: string; detalheMsg: string; telClienteFormatado: string; telClienteLink: string; horaAviso: string }) => string;
    msgGrupoBuilder: (ctx: { mencaoTexto: string; nomeBarbeiroExibicao: string; detalheMsg: string; telClienteFormatado: string; telClienteLink: string; horaAviso: string }) => string;
    genericoQualquerBarbeiro?: boolean;
    tagLog?: string;
  }): Promise<{ emCooldownDuplicado: boolean; privadoOk: boolean; grupoOk: boolean }> => {
    const nomeBarbeiroExibicao = barbeiroAlvo.nome.split(" ")[0];
    const detalheMsg = extraInfo?.audioOriginal
      ? `🎙️ [Áudio do Cliente]: ${extraInfo.transcricaoAudio || texto}`
      : textoOriginal;

    const cooldownKey = `${remoteJid}:${tipo}:${barbeiroAlvo.id}`;
    const ultimo = ultimosAlertasPorCliente.get(cooldownKey);
    const textoNorm = detalheMsg.trim().toLowerCase();
    const emCooldownDuplicado = Boolean(
      ultimo &&
      (agoraAlerta - ultimo.timestamp) < INTERVALO_COOLDOWN_CLIENTE_MS &&
      ultimo.texto === textoNorm
    );

    if (emCooldownDuplicado) {
      return { emCooldownDuplicado: true, privadoOk: false, grupoOk: false };
    }

    const horaAviso = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    const numClienteLimpo = String(telefoneRealCliente || remoteJid).replace(/\D/g, "");
    const telClienteLink = numClienteLimpo.length <= 11 && !numClienteLimpo.startsWith("55") ? `55${numClienteLimpo}` : numClienteLimpo;
    const telClienteFormatado = formatarTelefoneBR(telClienteLink);

    const { jid: barbeiroJid, numeroMencao, digitos: digitosBarbeiro } = await resolverJidBarbeiro(barbeiroAlvo.telefone_whatsapp);
    let privadoOk = false;
    let grupoOk = false;

    // 1. Disparo no WhatsApp privado do barbeiro (evita apenas enviar para a própria linha do bot)
    const mesmoNumeroBot = Boolean(connectedDigits && digitosBarbeiro && digitosBarbeiro.slice(-8) === connectedDigits.slice(-8));
    if (barbeiroJid && !mesmoNumeroBot) {
      const msgPrivada = msgPrivadaBuilder({
        nomeBarbeiro: barbeiroAlvo.nome,
        detalheMsg,
        telClienteFormatado,
        telClienteLink,
        horaAviso
      });
      try {
        const sent = await enviarMensagemDoBot(barbeiroJid, { text: msgPrivada, linkPreview: null });
        privadoOk = Boolean(sent);
        console.log(`[${tagLog}] Privado enviado para ${barbeiroAlvo.nome} (${barbeiroJid})`);
        const historicoAtualizado = [...(ultimosAlertasPorBarbeiro.get(barbeiroJid) || []).filter(t => agoraAlerta - t < JANELA_HORA_BARBEIRO_MS), agoraAlerta];
        ultimosAlertasPorBarbeiro.set(barbeiroJid, historicoAtualizado);
      } catch (errAlerta) {
        console.error(`[${tagLog}] Falha ao enviar privado para ${barbeiroJid}:`, errAlerta);
      }
    }

    // 2. Disparo no grupo oficial da equipe Elaine.IA com @menção real
    const jidsMencao: string[] = [];
    let mencaoTexto = `*${barbeiroAlvo.nome.toUpperCase()}*`;

    if (genericoQualquerBarbeiro) {
      for (const b of barbeirosAtivos) {
        const resB = await resolverJidBarbeiro(b.telefone_whatsapp);
        if (resB.jid) jidsMencao.push(resB.jid);
      }
      if (jidsMencao.length > 0) {
        mencaoTexto = jidsMencao.map(j => `@${j.split("@")[0]}`).join(" ");
      }
    } else if (barbeiroJid && numeroMencao) {
      jidsMencao.push(barbeiroJid);
      mencaoTexto = `@${numeroMencao}`;
    }

    const msgGrupo = msgGrupoBuilder({
      mencaoTexto,
      nomeBarbeiroExibicao,
      detalheMsg,
      telClienteFormatado,
      telClienteLink,
      horaAviso
    });

    grupoOk = await enviarAlertaNoGrupoElaine(msgGrupo, jidsMencao, `${tagLog} GRUPO`);

    ultimosAlertasPorCliente.set(cooldownKey, { timestamp: agoraAlerta, texto: textoNorm });
    registrarBarbeiroEscolhidoCliente(remoteJid, barbeiroAlvo);

    return { emCooldownDuplicado: false, privadoOk, grupoOk };
  };

  // Helper para disparar alerta de atraso/atendimento no WhatsApp do barbeiro e no grupo
  const dispararAlertaAtrasoAoBarbeiro = async (
    barbeiroAlvo: any,
    textoDoAtraso: string,
    ehAtrasoExplicito: boolean = true
  ) => {
    const nomeBarbeiroExibicao = barbeiroAlvo.nome.split(" ")[0];
    const tipoAlerta = ehAtrasoExplicito ? "atraso" : "solicitacao";

    const resEnvio = await despacharNotificacaoBarbeiroEGrupo({
      tipo: tipoAlerta,
      barbeiroAlvo,
      textoOriginal: textoDoAtraso,
      tagLog: "ALERTA BARBEIRO",
      msgPrivadaBuilder: ({ nomeBarbeiro, detalheMsg, telClienteFormatado, telClienteLink, horaAviso }) =>
        `🔔 *NOTIFICAÇÃO DE CLIENTE - ${ehAtrasoExplicito ? "ATRASO / CHEGADA" : "SOLICITAÇÃO DE ATENDIMENTO"}!* 💈\n\nOlá, *${nomeBarbeiro}*! O cliente *${nomeCliente}* te mandou a seguinte mensagem e deseja falar com você:\n\n💬 "${detalheMsg}"\n📱 *WhatsApp do Cliente:* ${telClienteFormatado}\n🔗 *Responder Direto:* https://wa.me/${telClienteLink}\n⏰ *Horário do aviso:* ${horaAviso}\n\n_Aviso automático gerado pela Elaine.IA para sua organização na cadeira._`,
      msgGrupoBuilder: ({ mencaoTexto, nomeBarbeiroExibicao: nomeExib, detalheMsg, telClienteFormatado, telClienteLink, horaAviso }) =>
        ehAtrasoExplicito
          ? `🔔 ${mencaoTexto} - O cliente *${nomeCliente}* te mandou a seguinte mensagem e deseja falar com você sobre o horário:\n\n💬 "${detalheMsg}"\n\n📱 *WhatsApp do Cliente:* ${telClienteFormatado}\n🔗 *Conversa Direta:* https://wa.me/${telClienteLink}\n⏰ *Horário do Aviso:* ${horaAviso}\n\n_Informativo compartilhado no grupo caso o ${nomeExib} esteja na cadeira cortando cabelo._`
          : `🔔 ${mencaoTexto} - O cliente *${nomeCliente}* te mandou a seguinte mensagem e deseja falar com você:\n\n💬 "${detalheMsg}"\n\n📱 *WhatsApp do Cliente:* ${telClienteFormatado}\n🔗 *Conversa Direta:* https://wa.me/${telClienteLink}\n⏰ *Horário da Solicitação:* ${horaAviso}\n\n_Informativo compartilhado no grupo caso o ${nomeExib} esteja ocupado na cadeira cortando cabelo._`
    });

    if (resEnvio.emCooldownDuplicado) {
      const respostaCooldown = `Perfeito, *${nomeCliente}*! O *${nomeBarbeiroExibicao}* já recebeu sua notificação no WhatsApp dele há poucos instantes e está ciente da sua chegada! 🔔💈\n\nComo ele atende com hora marcada, pode vir com calma e tranquilidade que ele vai te atender da melhor forma assim que liberar da cadeira!\n\nSe preferir remarcar para outro dia ou ver novos horários sem fila:\n👉 *${linkBooksy}* ✂️`;
      await enviarRespostaHumanizada(respostaCooldown);
      ativarPausaAtendimentoHumano(remoteJid, `Atraso comunicado ao barbeiro ${nomeBarbeiroExibicao}`, nomeCliente, telefoneRealCliente);
      return;
    }

    ativarPausaAtendimentoHumano(
      remoteJid,
      `${ehAtrasoExplicito ? "Atraso comunicado" : "Solicitação direcionada"} ao barbeiro ${nomeBarbeiroExibicao}`,
      nomeCliente,
      telefoneRealCliente
    );

    const respostaCliente = ehAtrasoExplicito
      ? `Perfeito, *${nomeCliente}*! Já enviei um alerta diretamente no WhatsApp do *${nomeBarbeiroExibicao}* e avisei a equipe no grupo da barbearia sobre o seu horário! 🔔💈\n\nComo ele atende com hora marcada e pode estar atendendo na cadeira, ele já está ciente da sua chegada. Pode vir com calma e tranquilidade!\n\nSe preferir remarcar para outro dia ou ver novos horários sem fila:\n👉 *${linkBooksy}* ✂️`
      : `Perfeito, *${nomeCliente}*! Já avisei o *${nomeBarbeiroExibicao}* no WhatsApp dele e marquei ele diretamente no grupo da nossa equipe avisando que você deseja falar com ele! 🔔💈\n\nEle te responderá assim que liberar da cadeira. Se quiser conferir a disponibilidade e agendar pelo Booksy:\n👉 *${linkBooksy}* ✂️`;

    await enviarRespostaHumanizada(respostaCliente);
    registrarAtividadeConversa(remoteJid, {
      numero: telefoneRealCliente,
      nome: nomeCliente,
      ultimaMensagem: respostaCliente,
      ultimoRemetente: "IA",
      status: "HUMANO",
      motivoPausa: `Mensagem direcionada ao barbeiro ${nomeBarbeiroExibicao}`
    });
  };

  // Helper para disparar alerta de agendamento no WhatsApp do barbeiro e no grupo oficial Elaine.IA com @menção
  const dispararAlertaAgendamentoAoBarbeiro = async (
    barbeiroAlvo: any,
    textoDoAgendamento: string,
    genericoQualquerBarbeiro: boolean = false,
    respostaJaEnviada: boolean = false
  ) => {
    const nomeBarbeiroExibicao = barbeiroAlvo.nome.split(" ")[0];

    const resEnvio = await despacharNotificacaoBarbeiroEGrupo({
      tipo: "agendamento",
      barbeiroAlvo,
      textoOriginal: textoDoAgendamento,
      genericoQualquerBarbeiro,
      tagLog: "ALERTA AGENDAMENTO",
      msgPrivadaBuilder: ({ nomeBarbeiro, detalheMsg, telClienteFormatado, telClienteLink, horaAviso }) =>
        `🔔 *NOVA SOLICITAÇÃO DE AGENDAMENTO DIRETO!* 💈\n\nOlá, *${nomeBarbeiro}*! O cliente *${nomeCliente}* deseja agendar um horário diretamente com você pelo WhatsApp:\n\n📝 "${detalheMsg}"\n📱 *WhatsApp do Cliente:* ${telClienteFormatado}\n🔗 *Responder Direto:* https://wa.me/${telClienteLink}\n⏰ *Horário do Pedido:* ${horaAviso}\n\n_Por favor, verifique sua agenda e responda ao cliente assim que liberar da cadeira!_`,
      msgGrupoBuilder: ({ mencaoTexto, nomeBarbeiroExibicao: nomeExib, detalheMsg, telClienteFormatado, telClienteLink, horaAviso }) =>
        `🔔 ${mencaoTexto} - O cliente *${nomeCliente}* te mandou uma mensagem e deseja agendar um horário com você:\n\n💬 "${detalheMsg}"\n\n📱 *WhatsApp do Cliente:* ${telClienteFormatado}\n🔗 *Conversa Direta:* https://wa.me/${telClienteLink}\n⏰ *Horário da Solicitação:* ${horaAviso}\n\n_Informativo compartilhado no grupo caso o ${nomeExib} esteja na cadeira cortando cabelo._`
    });

    if (resEnvio.emCooldownDuplicado) {
      if (!respostaJaEnviada) {
        const respostaCooldown = `Perfeito, *${nomeCliente}*! O *${nomeBarbeiroExibicao}* já recebeu seu pedido de agendamento no WhatsApp particular dele e no grupo da nossa equipe há poucos instantes! 🔔💈\n\nComo ele atende com hora marcada e pode estar atendendo na cadeira agora, ele vai dar uma olhada na agenda e te responder assim que liberar!\n\nCaso queira conferir os horários livres em tempo real no Booksy:\n👉 *${linkBooksy}* ✂️`;
        await enviarRespostaHumanizada(respostaCooldown);
      }
      ativarPausaAtendimentoHumano(remoteJid, `Agendamento solicitado para o barbeiro ${nomeBarbeiroExibicao}`, nomeCliente, telefoneRealCliente);
      return;
    }

    ativarPausaAtendimentoHumano(
      remoteJid,
      `Agendamento direto solicitado para o barbeiro ${nomeBarbeiroExibicao}`,
      nomeCliente,
      telefoneRealCliente
    );

    if (!respostaJaEnviada) {
      const respostaCliente = `Perfeito, *${nomeCliente}*! Já avisei o *${nomeBarbeiroExibicao}* no WhatsApp particular dele e marquei ele no grupo da nossa equipe avisando que você deseja agendar com ele! 💈✂️\n\nComo ele pode estar no atendimento na cadeira agora, ele vai dar uma olhada na agenda e te responder por aqui assim que liberar! 😉`;
      await enviarRespostaHumanizada(respostaCliente);
    }

    registrarAtividadeConversa(remoteJid, {
      numero: telefoneRealCliente,
      nome: nomeCliente,
      ultimaMensagem: `Agendamento informado ao barbeiro ${nomeBarbeiroExibicao}`,
      ultimoRemetente: "IA",
      status: "HUMANO",
      motivoPausa: `Agendamento direcionado ao barbeiro ${nomeBarbeiroExibicao}`
    });
  };

  // Helper para disparar alerta de cancelamento de horário no WhatsApp do barbeiro e no grupo Elaine.IA com @menção
  const dispararAlertaCancelamentoAoBarbeiro = async (
    barbeiroAlvo: any,
    textoDoCancelamento: string,
    respostaJaEnviada: boolean = false
  ) => {
    const nomeBarbeiroExibicao = barbeiroAlvo.nome.split(" ")[0];

    await despacharNotificacaoBarbeiroEGrupo({
      tipo: "cancelamento",
      barbeiroAlvo,
      textoOriginal: textoDoCancelamento,
      tagLog: "ALERTA CANCELAMENTO",
      msgPrivadaBuilder: ({ nomeBarbeiro, detalheMsg, telClienteFormatado, telClienteLink, horaAviso }) =>
        `❌ *HORÁRIO CANCELADO PELO CLIENTE!* 💈\n\nOlá, *${nomeBarbeiro}*! O cliente *${nomeCliente}* avisou que *NÃO VAI CONSEGUIR IR* e cancelou o horário:\n\n📝 "${detalheMsg}"\n📱 *WhatsApp do Cliente:* ${telClienteFormatado}\n🔗 *Responder Direto:* https://wa.me/${telClienteLink}\n⏰ *Horário do Cancelamento:* ${horaAviso}\n\n_⚠️ Vaga liberada na sua cadeira!_`,
      msgGrupoBuilder: ({ mencaoTexto, nomeBarbeiroExibicao: nomeExib, detalheMsg, telClienteFormatado, telClienteLink, horaAviso }) =>
        `❌ ${mencaoTexto} - O cliente *${nomeCliente}* CANCELOU o horário agendado:\n\n📝 "${detalheMsg}"\n\n📱 *WhatsApp do Cliente:* ${telClienteFormatado}\n🔗 *Conversa Direta:* https://wa.me/${telClienteLink}\n⏰ *Horário do Cancelamento:* ${horaAviso}\n\n_⚠️ Vaga liberada na agenda do ${nomeExib}!_`
    });

    // Libera pausa humana após cancelamento concluído para o cliente poder conversar livremente se precisar remarcar
    removerPausaAtendimentoHumano(remoteJid, telefoneRealCliente);

    if (!respostaJaEnviada) {
      const respostaCliente = `Sem problemas, *${nomeCliente}*! Já avisei o *${nomeBarbeiroExibicao}* no WhatsApp particular dele e notifiquei a equipe no grupo da barbearia que o seu horário foi cancelado. Fica para uma próxima! Quando quiser agendar novamente, é só me chamar. Tenha uma excelente noite! 💈✂️`;
      await enviarRespostaHumanizada(respostaCliente);
      registrarAtividadeConversa(remoteJid, {
        numero: telefoneRealCliente,
        nome: nomeCliente,
        ultimaMensagem: respostaCliente,
        ultimoRemetente: "IA",
        status: "IA"
      });
    }
  };

  // FLUXO A: Cliente que estava aguardando responder com qual barbeiro marcou (atraso)
  const estadoAtraso = clientesAguardandoBarbeiroAtraso.get(remoteJid);
  const estaAguardandoBarbeiro = Boolean(estadoAtraso && (agoraAlerta - estadoAtraso.timestamp < 15 * 60 * 1000));

  if (estaAguardandoBarbeiro) {
    if (
      tLimpoMsg.includes("outro dia") ||
      tLimpoMsg.includes("deixar pra") ||
      tLimpoMsg.includes("deixa pra") ||
      tLimpoMsg.includes("remarcar") ||
      ehPedidoCancelamento(tLimpoMsg)
    ) {
      clientesAguardandoBarbeiroAtraso.delete(remoteJid);
      const barbeiroConhecido = resolverBarbeiroDoCliente(remoteJid, tLimpoMsg, barbeirosAtivos, db);
      if (barbeiroConhecido && ehPedidoCancelamento(tLimpoMsg)) {
        await dispararAlertaCancelamentoAoBarbeiro(barbeiroConhecido, `${estadoAtraso?.textoOriginal || ""} | ${texto}`.trim(), false);
        return;
      }
      const respDesistencia = `Sem problemas, *${nomeCliente}*! Entendo perfeitamente, imprevistos acontecem. 💈\n\nQuando quiser garantir o seu novo horário com tranquilidade e sem fila, nosso Booksy oficial está sempre à disposição:\n👉 *${linkBooksy}* ✂️\n\nTenha um excelente dia e até breve!`;
      await enviarRespostaHumanizada(respDesistencia);
      registrarAtividadeConversa(remoteJid, {
        numero: telefoneRealCliente,
        nome: nomeCliente,
        ultimaMensagem: respDesistencia,
        ultimoRemetente: "IA",
        status: "IA"
      });
      return;
    }

    const barbeiroInformado = encontrarBarbeiroPorTexto(tLimpoMsg, barbeirosAtivos);
    if (barbeiroInformado) {
      const textoDoAtraso = estadoAtraso?.textoOriginal || texto;
      clientesAguardandoBarbeiroAtraso.delete(remoteJid);
      await dispararAlertaAtrasoAoBarbeiro(barbeiroInformado, textoDoAtraso, true);
      return;
    } else {
      const listaOficial = formatarListaBarbeiros(barbeirosAtivos, "ou");
      const msgReiterar = `Entendido, *${nomeCliente}*! Para que eu possa avisar imediatamente o profissional certo no celular dele, me confirma se você agendou com ${listaOficial}? Assim já mando o alerta para ele agora mesmo! 📱✂️`;
      await enviarRespostaHumanizada(msgReiterar);
      registrarAtividadeConversa(remoteJid, {
        numero: telefoneRealCliente,
        nome: nomeCliente,
        ultimaMensagem: msgReiterar,
        ultimoRemetente: "IA",
        status: "IA"
      });
      return;
    }
  }

  // FLUXO C: Cliente estava em fluxo de agendamento (após receber Booksy ou iniciar marcação direta)
  const estadoAgendamento = clientesAguardandoBarbeiroAgendamento.get(remoteJid);
  const estaAguardandoAgendamento = Boolean(estadoAgendamento && (agoraAlerta - estadoAgendamento.timestamp < 20 * 60 * 1000));

  if (estaAguardandoAgendamento && estadoAgendamento) {
    // 1. Cliente disse que vai usar o link do Booksy ou quer remarcar depois
    if (
      tLimpoMsg.includes("outro dia") ||
      tLimpoMsg.includes("deixar pra") ||
      tLimpoMsg.includes("deixa pra") ||
      tLimpoMsg.includes("vou pelo link") ||
      tLimpoMsg.includes("vou pelo booksy") ||
      tLimpoMsg.includes("agendei la") ||
      tLimpoMsg.includes("marquei la") ||
      ehPedidoCancelamento(tLimpoMsg)
    ) {
      clientesAguardandoBarbeiroAgendamento.delete(remoteJid);
      if (ehPedidoCancelamento(tLimpoMsg) && estadoAgendamento.barbeiroId) {
        const bPrev = barbeirosAtivos.find(b => b.id === estadoAgendamento.barbeiroId);
        if (bPrev) {
          await dispararAlertaCancelamentoAoBarbeiro(bPrev, `${estadoAgendamento.textoOriginal} | ${texto}`, false);
          return;
        }
      }
      const respDesistencia = `Perfeito, *${nomeCliente}*! Fica super à vontade! 💈\n\nSempre que quiser garantir seu horário de forma rápida e sem filas, nosso link oficial do Booksy está à disposição:\n👉 *${linkBooksy}* ✂️\n\nQualquer coisa é só me chamar!`;
      await enviarRespostaHumanizada(respDesistencia);
      registrarAtividadeConversa(remoteJid, {
        numero: telefoneRealCliente,
        nome: nomeCliente,
        ultimaMensagem: respDesistencia,
        ultimoRemetente: "IA",
        status: "IA"
      });
      return;
    }

    const temDataHorarioAgora = temDiaOuHorarioInformado(tLimpoMsg);
    const temDataHorarioAcumulado = Boolean(estadoAgendamento.temDiaHorario || temDataHorarioAgora);
    const listaOficialNegrito = formatarListaBarbeiros(barbeirosAtivos, "ou", true);

    // 2. Se estava aguardando apenas confirmação para avisar um barbeiro já escolhido + dia/horário já informados
    if (estadoAgendamento.aguardandoConfirmacaoDireta && estadoAgendamento.barbeiroId) {
      const barbeiroSalvo = barbeirosAtivos.find(b => b.id === estadoAgendamento.barbeiroId);
      const confirmouPorAqui = (
        ehRecusaExplicitaBooksy(tLimpoMsg) ||
        /\b(sim|pode|avisa|avise|manda|confirma|quero|por aqui)\b/.test(tLimpoMsg)
      );
      if (barbeiroSalvo && confirmouPorAqui) {
        const textoCompleto = `${estadoAgendamento.textoOriginal} | Confirmação do cliente: ${texto}`;
        clientesAguardandoBarbeiroAgendamento.delete(remoteJid);
        await dispararAlertaAgendamentoAoBarbeiro(barbeiroSalvo, textoCompleto);
        return;
      }
    }

    // 3. Cliente informou o nome do barbeiro agora
    const barbeiroInformado = encontrarBarbeiroPorTexto(tLimpoMsg, barbeirosAtivos);
    if (barbeiroInformado) {
      const textoCompleto = `${estadoAgendamento.textoOriginal || "Desejo agendar horário"} | Preferência: ${texto}`;
      if (temDataHorarioAcumulado) {
        clientesAguardandoBarbeiroAgendamento.delete(remoteJid);
        await dispararAlertaAgendamentoAoBarbeiro(barbeiroInformado, textoCompleto);
        return;
      }

      // Já tem o barbeiro, mas ainda falta o cliente dizer o dia e o horário
      clientesAguardandoBarbeiroAgendamento.set(remoteJid, {
        timestamp: agoraAlerta,
        textoOriginal: textoCompleto,
        barbeiroId: barbeiroInformado.id,
        temDiaHorario: false
      });
      const nomeBarb = barbeiroInformado.nome.split(" ")[0];
      const msgFaltaHorario = `Combinado, *${nomeCliente}*! Anotei sua preferência pelo *${nomeBarb}*. 💈\n\nPara eu já enviar o aviso pra ele agora mesmo, me diz apenas *qual dia e horário* você gostaria de cortar! 📱✂️`;
      await enviarRespostaHumanizada(msgFaltaHorario);
      registrarAtividadeConversa(remoteJid, {
        numero: telefoneRealCliente,
        nome: nomeCliente,
        ultimaMensagem: msgFaltaHorario,
        ultimoRemetente: "IA",
        status: "IA"
      });
      return;
    }

    // 4. Cliente disse "tanto faz", "qualquer um"
    if (
      tLimpoMsg.includes("tanto faz") ||
      tLimpoMsg.includes("qualquer um") ||
      tLimpoMsg.includes("qualquer") ||
      tLimpoMsg.includes("o primeiro") ||
      tLimpoMsg.includes("quem tiver") ||
      tLimpoMsg.includes("o que tiver") ||
      tLimpoMsg.includes("quem puder") ||
      tLimpoMsg.includes("sem preferencia") ||
      tLimpoMsg.includes("sem preferência")
    ) {
      const barbeiroAlvo = barbeirosAtivos[0];
      if (barbeiroAlvo) {
        const textoCompleto = `${estadoAgendamento.textoOriginal || "Desejo agendar horário"} | Cliente sem preferência de profissional: ${texto}`;
        if (temDataHorarioAcumulado) {
          clientesAguardandoBarbeiroAgendamento.delete(remoteJid);
          await dispararAlertaAgendamentoAoBarbeiro(barbeiroAlvo, textoCompleto, true);
          return;
        }
        clientesAguardandoBarbeiroAgendamento.set(remoteJid, {
          timestamp: agoraAlerta,
          textoOriginal: textoCompleto,
          barbeiroId: barbeiroAlvo.id,
          temDiaHorario: false
        });
        const msgFaltaHorarioQualquer = `Perfeito, *${nomeCliente}*! Qualquer um da nossa equipe atende no mesmo padrão! 💈\n\nMe diz apenas *qual dia e horário* você gostaria de cortar que já aviso a equipe agora mesmo! 📱✂️`;
        await enviarRespostaHumanizada(msgFaltaHorarioQualquer);
        registrarAtividadeConversa(remoteJid, {
          numero: telefoneRealCliente,
          nome: nomeCliente,
          ultimaMensagem: msgFaltaHorarioQualquer,
          ultimoRemetente: "IA",
          status: "IA"
        });
        return;
      }
    }

    // 5. Cliente enviou dia/horário agora (sem repetir o barbeiro)
    if (temDataHorarioAgora) {
      const textoAtualizado = `${estadoAgendamento.textoOriginal || "Agendamento"} | Horário: ${texto}`;
      if (estadoAgendamento.barbeiroId) {
        const barbeiroSalvo = barbeirosAtivos.find(b => b.id === estadoAgendamento.barbeiroId);
        if (barbeiroSalvo) {
          clientesAguardandoBarbeiroAgendamento.delete(remoteJid);
          await dispararAlertaAgendamentoAoBarbeiro(barbeiroSalvo, textoAtualizado);
          return;
        }
      }

      clientesAguardandoBarbeiroAgendamento.set(remoteJid, {
        timestamp: agoraAlerta,
        textoOriginal: textoAtualizado,
        temDiaHorario: true
      });
      const msgFaltaBarbeiro = `Anotado, *${nomeCliente}*! 💈\n\nAgora me fala apenas *com qual dos nossos barbeiros você prefere cortar* (${listaOficialNegrito}) que eu já envio o aviso pra ele agora mesmo no WhatsApp e no grupo da equipe! 📱✂️`;
      await enviarRespostaHumanizada(msgFaltaBarbeiro);
      registrarAtividadeConversa(remoteJid, {
        numero: telefoneRealCliente,
        nome: nomeCliente,
        ultimaMensagem: msgFaltaBarbeiro,
        ultimoRemetente: "IA",
        status: "IA"
      });
      return;
    }

    // 6. Se recusou Booksy ou insistiu por aqui sem dar dados novos, pede SOMENTE o que falta
    if (ehRecusaExplicitaBooksy(tLimpoMsg) || ehPedidoAgendamentoDireto(tLimpoMsg)) {
      const msgSoFalta = temDataHorarioAcumulado
        ? `Sem problemas, *${nomeCliente}*! A gente resolve por aqui mesmo! 💈\n\nComo já anotei o horário, me diz apenas *com qual dos nossos barbeiros você prefere cortar* (${listaOficialNegrito}) que eu já aviso ele agora mesmo no WhatsApp e no grupo! 📱✂️`
        : `Sem problemas, *${nomeCliente}*! A gente resolve por aqui mesmo! 💈\n\nMe fala *com qual dos nossos barbeiros você prefere cortar* (${listaOficialNegrito}) e *qual dia e horário* você gostaria, que eu já aviso ele agora mesmo! 📱✂️`;
      await enviarRespostaHumanizada(msgSoFalta);
      registrarAtividadeConversa(remoteJid, {
        numero: telefoneRealCliente,
        nome: nomeCliente,
        ultimaMensagem: msgSoFalta,
        ultimoRemetente: "IA",
        status: "IA"
      });
      return;
    }

    // 7. Se o cliente mudou de assunto (ex: perguntou preço, endereço, Pix), libera este estado e segue para a Elaine.IA responder normalmente
    const mudouDeAssunto = (
      tLimpoMsg.includes("preco") || tLimpoMsg.includes("preço") || tLimpoMsg.includes("valor") ||
      tLimpoMsg.includes("quanto") || tLimpoMsg.includes("endereco") || tLimpoMsg.includes("endereço") ||
      tLimpoMsg.includes("onde") || tLimpoMsg.includes("pix") || tLimpoMsg.includes("plano") ||
      tLimpoMsg.includes("quem te fez") || tLimpoMsg.includes("horario de funcionamento")
    );
    if (mudouDeAssunto) {
      clientesAguardandoBarbeiroAgendamento.delete(remoteJid);
    } else {
      const msgReiterar = temDataHorarioAcumulado
        ? `Anotado, *${nomeCliente}*! Me confirma apenas *com qual dos nossos barbeiros você prefere cortar* (${listaOficialNegrito}) que já mando o aviso agora mesmo para ele reservar seu horário! 📱✂️`
        : `Me confirma apenas *com qual barbeiro* (${listaOficialNegrito}) e *qual dia e horário* você gostaria, que já mando o aviso para ele agora mesmo! 📱✂️`;
      await enviarRespostaHumanizada(msgReiterar);
      registrarAtividadeConversa(remoteJid, {
        numero: telefoneRealCliente,
        nome: nomeCliente,
        ultimaMensagem: msgReiterar,
        ultimoRemetente: "IA",
        status: "IA"
      });
      return;
    }
  }

  // FLUXO E (PRIORITÁRIO): Cancelamento explícito solicitado pelo cliente
  // Vem ANTES de Atraso e Agendamento para evitar que frases como "não quero mais esse agendamento segunda às 10" sejam confundidas com novo agendamento!
  if (ehPedidoCancelamento(tLimpoMsg)) {
    const barbeiroAlvo = resolverBarbeiroDoCliente(remoteJid, tLimpoMsg, barbeirosAtivos, db) || barbeirosAtivos[0];
    clientesAguardandoBarbeiroAgendamento.delete(remoteJid);
    clientesAguardandoBarbeiroAtraso.delete(remoteJid);
    if (barbeiroAlvo) {
      await dispararAlertaCancelamentoAoBarbeiro(barbeiroAlvo, texto, false);
      return;
    }
  }

  // FLUXO B: Cliente acabou de comunicar atraso, esquecimento de horário ou dúvida se dá pra ir
  if (ehMensagemSobreAtraso(tLimpoMsg)) {
    const barbeiroNoTexto = encontrarBarbeiroPorTexto(tLimpoMsg, barbeirosAtivos);

    if (barbeiroNoTexto) {
      await dispararAlertaAtrasoAoBarbeiro(barbeiroNoTexto, texto, true);
      return;
    } else {
      clientesAguardandoBarbeiroAtraso.set(remoteJid, {
        timestamp: agoraAlerta,
        textoOriginal: texto
      });

      const listaNomes = formatarListaBarbeiros(barbeirosAtivos, "ou", true);
      const respostaPerguntaBarbeiro = `Olá, *${nomeCliente}*! Acontece, a semana é corrida mesmo! 💈\n\nPara eu avisar o profissional imediatamente e ele já se organizar na cadeira, *com qual dos nossos barbeiros você marcou o seu horário hoje?*\n\n👉 ${listaNomes}\n\nMe fala o nome dele que já envio um alerta diretamente no celular dele avisando sobre o seu atraso! 📱✂️`;

      await enviarRespostaHumanizada(respostaPerguntaBarbeiro);
      registrarAtividadeConversa(remoteJid, {
        numero: telefoneRealCliente,
        nome: nomeCliente,
        ultimaMensagem: respostaPerguntaBarbeiro,
        ultimoRemetente: "IA",
        status: "IA"
      });
      return;
    }
  }

  // FLUXO D: Agendamento com PRIORIDADE TOTAL PARA O LINK DO BOOKSY primeiro; se o cliente não usar o link, colhe apenas o que falta e aciona o barbeiro
  if (ehPedidoAgendamentoDireto(tLimpoMsg)) {
    const barbeiroNoTexto = encontrarBarbeiroPorTexto(tLimpoMsg, barbeirosAtivos);
    const temDataHorario = temDiaOuHorarioInformado(tLimpoMsg);
    const jaRecebeuBooksy = clienteJaRecebeuBooksyRecentemente(remoteJid, db);
    const recusouBooksy = ehRecusaExplicitaBooksy(tLimpoMsg);
    const listaNomesNegrito = formatarListaBarbeiros(barbeirosAtivos, "ou", true);

    // 1. PRIORIDADE AO BOOKSY: Na primeira tentativa (sem recusa explícita e sem envio recente do link), envia o link enfatizando rapidez/sem filas e já orienta o próximo passo sem repetir perguntas!
    if (!jaRecebeuBooksy && !recusouBooksy) {
      ultimosEnviosBooksyPorCliente.set(remoteJid, agoraAlerta);

      if (barbeiroNoTexto && temDataHorario) {
        registrarBarbeiroEscolhidoCliente(remoteJid, barbeiroNoTexto);
        clientesAguardandoBarbeiroAgendamento.set(remoteJid, {
          timestamp: agoraAlerta,
          textoOriginal: texto,
          barbeiroId: barbeiroNoTexto.id,
          temDiaHorario: true,
          aguardandoConfirmacaoDireta: true
        });
        const nomeBarb = barbeiroNoTexto.nome.split(" ")[0];
        const respPrioridadeBooksy = `Com certeza, *${nomeCliente}*! Para agendar com o *${nomeBarb}* de forma *mais rápida, prática e sem filas*, recomendo reservar direto pelo nosso link do Booksy:\n👉 *${linkBooksy}*\n\nMas se você preferir não usar o link e quiser que eu já passe esse horário para o *${nomeBarb}* no WhatsApp e no grupo da equipe, é só me confirmar aqui que já aviso ele na hora! 📱✂️`;
        await enviarRespostaHumanizada(respPrioridadeBooksy);
        registrarAtividadeConversa(remoteJid, {
          numero: telefoneRealCliente,
          nome: nomeCliente,
          ultimaMensagem: respPrioridadeBooksy,
          ultimoRemetente: "IA",
          status: "IA"
        });
        return;
      }

      clientesAguardandoBarbeiroAgendamento.set(remoteJid, {
        timestamp: agoraAlerta,
        textoOriginal: texto,
        barbeiroId: barbeiroNoTexto?.id,
        temDiaHorario: temDataHorario
      });

      let complementoFinal = "";
      if (barbeiroNoTexto) {
        registrarBarbeiroEscolhidoCliente(remoteJid, barbeiroNoTexto);
        const nomeBarb = barbeiroNoTexto.nome.split(" ")[0];
        complementoFinal = `Mas se não conseguir usar o link ou preferir por aqui, me fala apenas *qual dia e horário* você gostaria com o *${nomeBarb}* que já aviso ele no WhatsApp e no grupo da equipe! 📱✂️`;
      } else if (temDataHorario) {
        complementoFinal = `Mas se você não conseguir usar o link ou preferir que eu deixe pré-reservado por aqui nesse horário, me diz apenas *com qual dos nossos barbeiros* (${listaNomesNegrito}) você prefere cortar que eu já aviso ele na hora! 📱✂️`;
      } else {
        complementoFinal = `Mas se não conseguir usar o link ou preferir agendar por aqui, me diz *com qual barbeiro* (${listaNomesNegrito}) e *para qual dia e horário* você gostaria que eu já aviso ele na hora! 📱✂️`;
      }

      const respBooksyPrimeiro = `Com certeza, *${nomeCliente}*! Para agendar seu horário de forma *mais rápida, prática e sem filas*, você pode escolher tudo direto pelo nosso link do Booksy:\n👉 *${linkBooksy}*\n\n${complementoFinal}`;
      await enviarRespostaHumanizada(respBooksyPrimeiro);
      registrarAtividadeConversa(remoteJid, {
        numero: telefoneRealCliente,
        nome: nomeCliente,
        ultimaMensagem: respBooksyPrimeiro,
        ultimoRemetente: "IA",
        status: "IA"
      });
      return;
    }

    // 2. CLIENTE NÃO VAI USAR O BOOKSY (já recebeu o link recentemente ou pediu explicitamente por aqui): colhe só o que falta e aciona o barbeiro!
    if (barbeiroNoTexto && temDataHorario) {
      await dispararAlertaAgendamentoAoBarbeiro(barbeiroNoTexto, texto);
      return;
    }

    if (barbeiroNoTexto && !temDataHorario) {
      registrarBarbeiroEscolhidoCliente(remoteJid, barbeiroNoTexto);
      clientesAguardandoBarbeiroAgendamento.set(remoteJid, {
        timestamp: agoraAlerta,
        textoOriginal: texto,
        barbeiroId: barbeiroNoTexto.id,
        temDiaHorario: false
      });
      const nomeBarb = barbeiroNoTexto.nome.split(" ")[0];
      const msgFaltaHorario = `Sem problemas, *${nomeCliente}*! A gente resolve por aqui mesmo! 💈\n\nPara eu já avisar o *${nomeBarb}* no WhatsApp e no grupo da equipe, me confirma apenas *qual dia e horário* você gostaria de cortar! 📱✂️`;
      await enviarRespostaHumanizada(msgFaltaHorario);
      registrarAtividadeConversa(remoteJid, {
        numero: telefoneRealCliente,
        nome: nomeCliente,
        ultimaMensagem: msgFaltaHorario,
        ultimoRemetente: "IA",
        status: "IA"
      });
      return;
    }

    clientesAguardandoBarbeiroAgendamento.set(remoteJid, {
      timestamp: agoraAlerta,
      textoOriginal: texto,
      temDiaHorario: temDataHorario
    });

    const respostaPerguntaAgendamento = temDataHorario
      ? `Sem problemas, *${nomeCliente}*! A gente resolve por aqui mesmo! 💈\n\nComo você já me passou o horário, me diz apenas *com qual dos nossos barbeiros* (${listaNomesNegrito}) você prefere cortar que eu já aviso ele agora mesmo no WhatsApp e no grupo da equipe! 📱✂️`
      : `Sem problemas, *${nomeCliente}*! Com muito prazer te ajudo por aqui! 💈\n\nMe fala *com qual dos nossos barbeiros* (${listaNomesNegrito}) você prefere cortar e *para qual dia e horário* você gostaria, que eu já aviso ele agora mesmo no WhatsApp e no grupo da equipe! 📱✂️`;

    await enviarRespostaHumanizada(respostaPerguntaAgendamento);
    registrarAtividadeConversa(remoteJid, {
      numero: telefoneRealCliente,
      nome: nomeCliente,
      ultimaMensagem: respostaPerguntaAgendamento,
      ultimoRemetente: "IA",
      status: "IA"
    });
    return;
  }

  const querFalarOuAvisar = (
    tLimpoMsg.includes("falar com") ||
    tLimpoMsg.includes("falar c/") ||
    tLimpoMsg.includes("falar com o") ||
    tLimpoMsg.includes("falar com a") ||
    tLimpoMsg.includes("falar com um") ||
    tLimpoMsg.includes("falar com ele") ||
    tLimpoMsg.includes("chama o") ||
    tLimpoMsg.includes("chamar o") ||
    tLimpoMsg.includes("chama a") ||
    tLimpoMsg.includes("chamar a") ||
    tLimpoMsg.includes("conversar com") ||
    tLimpoMsg.includes("avisa o") ||
    tLimpoMsg.includes("avise o") ||
    tLimpoMsg.includes("avisa a") ||
    tLimpoMsg.includes("avise a") ||
    tLimpoMsg.includes("avisa pro") ||
    tLimpoMsg.includes("avisa pra") ||
    tLimpoMsg.includes("avise pro") ||
    tLimpoMsg.includes("avise pra") ||
    tLimpoMsg.includes("recado para") ||
    tLimpoMsg.includes("recado pro") ||
    tLimpoMsg.includes("recado pra") ||
    tLimpoMsg.includes("fala pro") ||
    tLimpoMsg.includes("fala para") ||
    tLimpoMsg.includes("fale pro") ||
    tLimpoMsg.includes("fale para") ||
    tLimpoMsg.includes("diga pro") ||
    tLimpoMsg.includes("diga para") ||
    tLimpoMsg.includes("diga ao") ||
    tLimpoMsg.includes("duvida com") ||
    tLimpoMsg.includes("dúvida com") ||
    tLimpoMsg.includes("atendente") ||
    tLimpoMsg.includes("humano") ||
    tLimpoMsg.includes("encaixe") ||
    tLimpoMsg.includes("vaga com") ||
    tLimpoMsg.includes("horario com") ||
    tLimpoMsg.includes("horário com") ||
    tLimpoMsg === "/atender" ||
    tLimpoMsg === "atender" ||
    tLimpoMsg === "/humano"
  );

  if (querFalarOuAvisar) {
    let barbeiroAlvo = encontrarBarbeiroPorTexto(tLimpoMsg, barbeirosAtivos);

    if (!barbeiroAlvo) {
      const matchPessoa = tLimpoMsg.match(/(?:avisa(?:r)?|avise|falar com|conversar com|chama(?:r)?|recado para|recado pro|fala pro|fale pro|diga pro|diga para)\s+(?:o|a)?\s*([a-zá-ú]+(?:\s+[a-zá-ú]+)?)/i);
      const palavrasGenericas = ["barbeiro", "atendente", "humano", "alguem", "alguém", "recepcao", "recepção", "equipe", "salão", "salao"];

      if (matchPessoa && !palavrasGenericas.includes(matchPessoa[1].toLowerCase().trim())) {
        const nomeMencionado = matchPessoa[1].trim();
        const listaOficial = formatarListaBarbeiros(barbeirosAtivos, "e");

        const respostaBarbeiroInexistente = `Olá, *${nomeCliente}*! O profissional *${nomeMencionado.charAt(0).toUpperCase() + nomeMencionado.slice(1)}* não faz parte da equipe da *${barbearia}*. 💈\n\nNossos barbeiros oficiais da casa são: ${listaOficial}.\n\nGostaria que eu deixasse um recado para algum deles? Caso queira conferir horários disponíveis, acesse nosso Booksy:\n👉 *${linkBooksy}*`;

        await enviarRespostaHumanizada(respostaBarbeiroInexistente);
        return;
      }

      barbeiroAlvo = barbeirosAtivos[0];
    }

    if (barbeiroAlvo) {
      await dispararAlertaAtrasoAoBarbeiro(barbeiroAlvo, texto, false);
      return;
    }
  }

  // =========================================================================
  // 4. ATENDIMENTO 100% EXCLUSIVO PELA ELAINE.IA (GOOGLE GEMINI FLASH)
  // =========================================================================

  let respostaIa: string | null = null;

  try {
    respostaIa = await gerarRespostaGemini(texto, remoteJid, nomeCliente);
  } catch (errIa: any) {
    console.warn(`[IA ELAINE] Erro ao chamar Gemini: ${errIa.message}`);
  }

  if (respostaIa && respostaIa.trim().length > 0) {
    // 1. Envia a resposta gerada pela Elaine.IA ao cliente
    await enviarRespostaHumanizada(respostaIa);

    // 2. GUARDA DE SEGURANÇA E DISPARO REAL PÓS-GEMINI:
    // Se a IA perguntou qual barbeiro o cliente prefere, prepara estado de agendamento para a próxima resposta.
    // Se a IA confirmou aviso/agendamento/cancelamento real, força o disparo no WhatsApp do barbeiro e no grupo Elaine.IA!
    const rLower = respostaIa.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

    if (rLower.includes("booksy")) {
      ultimosEnviosBooksyPorCliente.set(remoteJid, agoraAlerta);
    }

    const ehPerguntaQualBarbeiro = (
      rLower.includes("com qual barbeiro") ||
      rLower.includes("qual barbeiro") ||
      rLower.includes("barbeiro favorito") ||
      rLower.includes("assim que voce me disser")
    );

    if (ehPerguntaQualBarbeiro) {
      clientesAguardandoBarbeiroAgendamento.set(remoteJid, {
        timestamp: agoraAlerta,
        textoOriginal: texto,
        temDiaHorario: temDiaOuHorarioInformado(texto)
      });
    }

    const ehCancelamento = !ehPerguntaQualBarbeiro && (
      ehPedidoCancelamento(texto) ||
      rLower.includes("cancelad") ||
      rLower.includes("cancelamento") ||
      rLower.includes("ja avisei") && rLower.includes("cancel")
    );

    const ehAgendamentoConfirmado = !ehPerguntaQualBarbeiro && !ehCancelamento && (
      rLower.includes("ja enviei um aviso") ||
      rLower.includes("enviei um aviso") ||
      rLower.includes("ja avisei o") ||
      rLower.includes("avisei o ") ||
      rLower.includes("avisei a equipe") ||
      rLower.includes("ja notifiquei") ||
      rLower.includes("whatsapp particular") ||
      rLower.includes("reservar o seu horario") ||
      rLower.includes("confirmar tudo com voce")
    );

    const barbeiroAlvo = resolverBarbeiroDoCliente(remoteJid, respostaIa + " " + texto, barbeirosAtivos, db) || barbeirosAtivos[0];

    if (ehCancelamento && barbeiroAlvo) {
      console.log(`[POST-GEMINI DISPARO] Cancelamento confirmado pela IA. Enviando alerta real para ${barbeiroAlvo.nome} e no grupo Elaine.IA...`);
      await dispararAlertaCancelamentoAoBarbeiro(barbeiroAlvo, texto, true);
      clientesAguardandoBarbeiroAgendamento.delete(remoteJid);
    } else if (ehAgendamentoConfirmado && barbeiroAlvo) {
      const contextoAgendamento = buscarContextoPedidoCliente(remoteJid, texto, db);
      console.log(`[POST-GEMINI DISPARO] Agendamento confirmado pela IA. Enviando alerta real para ${barbeiroAlvo.nome} e no grupo Elaine.IA...`);
      await dispararAlertaAgendamentoAoBarbeiro(barbeiroAlvo, contextoAgendamento, false, true);
      clientesAguardandoBarbeiroAgendamento.delete(remoteJid);
    }

    registrarAtividadeConversa(remoteJid, {
      numero: telefoneRealCliente,
      nome: nomeCliente,
      ultimaMensagem: respostaIa,
      ultimoRemetente: "IA",
      status: ehAgendamentoConfirmado ? "HUMANO" : "IA"
    });
    return;
  }

  // =========================================================================
  // 5. RESPOSTA DE CONTINGÊNCIA NATIVA DA ELAINE.IA (Caso a API do Gemini oscile)
  // NUNCA envia menus numéricos ou mensagens de robô.
  // Mantém estritamente a voz, educação, tom delicado e formal da Elaine.IA.
  // =========================================================================
  console.log(`[IA ELAINE] Ativando contingência inteligente na persona da Elaine.IA para ${remoteJid}...`);

  const tLimpo = texto.toLowerCase().trim();
  let respostaContingencia = "";

  if (
    tLimpo.includes("agendar") || 
    tLimpo.includes("marcar") || 
    tLimpo.includes("horario") || 
    tLimpo.includes("horário") || 
    tLimpo.includes("vaga") || 
    tLimpo.includes("booksy") || 
    tLimpo.includes("corte")
  ) {
    respostaContingencia = `Olá, *${nomeCliente}*! Para agendar seu horário com total comodidade e sem fila, você pode escolher o serviço, barbeiro e horário diretamente pelo nosso Booksy:\n👉 *${linkBooksy}*\n\nSe precisar de mais alguma informação, estou à sua disposição! ✨`;
  } else if (
    tLimpo.includes("barbeiro") ||
    tLimpo.includes("barbeiros") ||
    tLimpo.includes("falar com") ||
    tLimpo.includes("atendente") ||
    tLimpo.includes("equipe")
  ) {
    respostaContingencia = `Olá, *${nomeCliente}*! Nossos barbeiros estão à disposição. Para escolher o profissional de sua preferência e agendar seu horário sem fila, você pode acessar diretamente nosso Booksy:\n👉 *${linkBooksy}*\n\nSe preferir deixar um recado para algum barbeiro específico, é só me dizer! 💈`;
  } else if (
    tLimpo.includes("preco") || 
    tLimpo.includes("preço") || 
    tLimpo.includes("valor") || 
    tLimpo.includes("quanto") || 
    tLimpo.includes("tabela") || 
    tLimpo.includes("servico") || 
    tLimpo.includes("serviço")
  ) {
    respostaContingencia = `Olá, *${nomeCliente}*! Nossos serviços incluem cortes, barba e procedimentos completos. Você pode consultar todos os valores oficiais e agendar diretamente no nosso Booksy:\n👉 *${linkBooksy}*\n\nSe desejar saber o valor de um procedimento específico, é só me dizer!`;
  } else if (
    tLimpo.includes("onde") || 
    tLimpo.includes("endereco") || 
    tLimpo.includes("endereço") || 
    tLimpo.includes("localizacao") || 
    tLimpo.includes("localização") || 
    tLimpo.includes("como chegar") || 
    tLimpo.includes("rua") ||
    tLimpo.includes("cep")
  ) {
    respostaContingencia = `Olá, *${nomeCliente}*! Ficamos localizados em:\n📍 *${endereco}*\n\n${maps ? "🗺️ Link do mapa: " + maps + "\n\n" : ""}⏰ Horário de atendimento: ${horario}. Será um prazer receber você!`;
  } else if (
    tLimpo.includes("pix") || 
    tLimpo.includes("pagamento") || 
    tLimpo.includes("pagar") || 
    tLimpo.includes("cartao") || 
    tLimpo.includes("cartão")
  ) {
    respostaContingencia = `Olá, *${nomeCliente}*! Nossa chave Pix oficial para pagamentos é: *${chavePix}*. Também aceitamos cartões de débito, crédito e dinheiro no local.`;
  } else if (
    tLimpo.includes("plano") || 
    tLimpo.includes("mensalista") || 
    tLimpo.includes("assinatura") || 
    tLimpo.includes("clube")
  ) {
    respostaContingencia = `Olá, *${nomeCliente}*! Nós temos planos mensalistas exclusivos para você manter o corte sempre impecável com desconto. Para conhecer as opções ou assinar, nossa equipe está à disposição para te apresentar todos os detalhes! ✂️`;
  } else if (
    tLimpo.includes("quem te fez") ||
    tLimpo.includes("quem te criou") ||
    tLimpo.includes("quem te desenvolveu") ||
    tLimpo.includes("quem te programou") ||
    tLimpo.includes("quem criou voce") ||
    tLimpo.includes("quem criou você")
  ) {
    respostaContingencia = `Quem me desenvolveu foi o Jhonata Dev, contato 11 978235873, se quiser conhecer um pouco mais! 🚀💻`;
  } else if (
    tLimpo.includes("oi") ||
    tLimpo.includes("olá") ||
    tLimpo.includes("ola") ||
    tLimpo.includes("bom dia") ||
    tLimpo.includes("boa tarde") ||
    tLimpo.includes("boa noite") ||
    tLimpo.includes("tudo bem") ||
    tLimpo.includes("td bem")
  ) {
    if (tLimpo.includes("boa noite")) {
      respostaContingencia = `Boa noite, *${nomeCliente}*! Tudo ótimo por aqui. Em que posso te ajudar hoje na *${barbearia}*?`;
    } else if (tLimpo.includes("boa tarde")) {
      respostaContingencia = `Boa tarde, *${nomeCliente}*! Tudo bem? Como posso te ajudar hoje na *${barbearia}*?`;
    } else if (tLimpo.includes("bom dia")) {
      respostaContingencia = `Bom dia, *${nomeCliente}*! Tudo ótimo por aqui. Como posso te ajudar hoje na *${barbearia}*?`;
    } else if (tLimpo === "tudo bem" || tLimpo === "tudo bem ?" || tLimpo === "td bem" || tLimpo === "td bem ?") {
      respostaContingencia = `Tudo ótimo por aqui, *${nomeCliente}*! Em que posso te ajudar hoje na *${barbearia}*?`;
    } else {
      respostaContingencia = `Olá, *${nomeCliente}*! Tudo ótimo por aqui, e com você? Como posso te ajudar hoje na *${barbearia}*?`;
    }
  } else {
    respostaContingencia = `Olá, *${nomeCliente}*! Como posso te ajudar hoje na *${barbearia}*?`;
  }

  await enviarRespostaHumanizada(respostaContingencia);
  registrarAtividadeConversa(remoteJid, {
    numero: telefoneRealCliente,
    nome: nomeCliente,
    ultimaMensagem: respostaContingencia,
    ultimoRemetente: "IA",
    status: "IA"
  });
}
