import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { 
  listarGruposWhatsApp, 
  sincronizarGrupoElaine, 
  definirGrupoNotificacoesManual 
} from "@/lib/whatsapp-bot";

export async function GET() {
  try {
    const db = getDb();
    const cfg: any = db.prepare("SELECT id_grupo_notificacoes, nome_grupo_notificacoes FROM configuracoes WHERE id = 'default'").get() || {};
    
    // Tenta sincronizar automaticamente se ainda não tiver grupo definido
    let grupoAtivoId = cfg.id_grupo_notificacoes || null;
    let grupoAtivoNome = cfg.nome_grupo_notificacoes || null;

    if (!grupoAtivoId) {
      const sync = await sincronizarGrupoElaine();
      if (sync) {
        grupoAtivoId = sync.jid;
        grupoAtivoNome = sync.nome;
      }
    }

    const grupos = await listarGruposWhatsApp();

    return NextResponse.json({
      success: true,
      grupoAtivo: {
        jid: grupoAtivoId,
        nome: grupoAtivoNome || (grupoAtivoId ? "Elaine.IA" : "Nenhum grupo vinculado")
      },
      grupos,
      totalGrupos: grupos.length
    });
  } catch (error: any) {
    console.error("ERRO GET /api/whatsapp/grupos:", error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { jid, nome } = body;

    if (!jid) {
      return NextResponse.json({ success: false, error: "JID do grupo é obrigatório." }, { status: 400 });
    }

    definirGrupoNotificacoesManual(jid, nome || "Elaine.IA");

    return NextResponse.json({
      success: true,
      message: `Grupo "${nome || 'Elaine.IA'}" configurado com sucesso como canal oficial de notificações!`,
      grupo: { jid, nome: nome || "Elaine.IA" }
    });
  } catch (error: any) {
    console.error("ERRO POST /api/whatsapp/grupos:", error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
