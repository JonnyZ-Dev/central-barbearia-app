// ==============================================================================
// CONFIGURAÇÃO CENTRALIZADA DA API DO BOOKSY - GM BARBERSHOP
// ==============================================================================
// Este arquivo é o local único para você colocar as chaves reais quando o Booksy
// aprovar sua solicitação de parceria/API. 
// Você pode preencher diretamente aqui ou usar variáveis de ambiente (.env.local).
// ==============================================================================

export interface BooksyConfig {
  /** Modo da API: 'mock' (simulação local) ou 'live' (produção Booksy) */
  modo: 'mock' | 'live';

  /** URL base da API Booksy */
  apiBaseUrl: string;

  /** Identificador da empresa no Booksy (ex: 'gm-barbershop-sp') */
  businessId: string;

  /** Client ID fornecido pela equipe de parcerias do Booksy */
  clientId: string;

  /** Client Secret ou RSA Private Key em formato PEM/string */
  clientSecretOuRsaKey: string;

  /** Token de validação de Webhooks para conferir assinatura das requisições recebidas */
  webhookSecret: string;

  /** Segundos de trava preventiva contra overbooking concorrente */
  lockTimeoutSeconds: number;
}

export const booksyConfig: BooksyConfig = {
  modo: (process.env.NEXT_PUBLIC_BOOKSY_MODE as 'mock' | 'live') || 'mock',
  apiBaseUrl: process.env.BOOKSY_API_BASE_URL || 'https://api.booksy.com/v1',
  businessId: process.env.BOOKSY_BUSINESS_ID || 'gm_barbershop_sp',
  clientId: process.env.BOOKSY_CLIENT_ID || 'demo_booksy_client_id',
  clientSecretOuRsaKey: process.env.BOOKSY_RSA_KEY || 'demo_booksy_key',
  webhookSecret: process.env.BOOKSY_WEBHOOK_SECRET || 'gm_secret_webhook_123',
  lockTimeoutSeconds: 60,
};

// ==============================================================================
// TABELA DE-PARA: NOSSOS BARBEIROS <-> IDS BOOKSY
// ==============================================================================
// Quando você tiver os IDs do Booksy, basta atualizar os valores abaixo:
export const MAPEAMENTO_BARBEIROS_BOOKSY: Record<string, { booksyStaffId: string; nome: string }> = {
  'barbeiro-gabriel': { booksyStaffId: 'bk_101', nome: 'Gabriel' },
  'barbeiro-erick':   { booksyStaffId: 'bk_102', nome: 'Erick' },
  'barbeiro-matheus': { booksyStaffId: 'bk_103', nome: 'Matheus' },
  'barbeiro-thiago':  { booksyStaffId: 'bk_104', nome: 'Thiago' },
  'barbeiro-bruno':   { booksyStaffId: 'bk_105', nome: 'Bruno' },
};

// ==============================================================================
// TABELA DE-PARA: NOSSOS SERVIÇOS <-> IDS BOOKSY
// ==============================================================================
export const MAPEAMENTO_SERVICOS_BOOKSY: Record<string, { booksyServiceId: string; nome: string }> = {
  'serv-1': { booksyServiceId: 'bk_srv_corte',          nome: 'Corte Degrade / Tradicional' },
  'serv-2': { booksyServiceId: 'bk_srv_barba',          nome: 'Barba Terapia' },
  'serv-3': { booksyServiceId: 'bk_srv_combo',          nome: 'Combo Cabelo + Barba' },
  'serv-4': { booksyServiceId: 'bk_srv_sobrancelha',    nome: 'Sobrancelha' },
  'serv-5': { booksyServiceId: 'bk_srv_corte_infantil', nome: 'Corte Infantil' },
  'serv-6': { booksyServiceId: 'bk_srv_pezinho',        nome: 'Pezinho / Acabamento' },
  'serv-7': { booksyServiceId: 'bk_srv_luzes',          nome: 'Luzes / Platinado' },
  'serv-8': { booksyServiceId: 'bk_srv_pigmentacao',    nome: 'Pigmentação' },
};
