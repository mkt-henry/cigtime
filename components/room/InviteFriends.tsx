"use client";

import { useRef, useState } from "react";
import { Users, X, Link as LinkIcon, Check } from "lucide-react";
import type { Lang } from "@/lib/i18n";
import { roomInviteUrl, socialShareLinks } from "@/lib/share";
import { SITE_URL } from "@/lib/site";
import { ShareCard } from "./ShareCard";

const COPY: Record<Lang, { invite: string; description: string; copy: string; copied: string; close: string; error: string }> = {
  en: { invite: "Take a break with a friend", description: "Send this link to meet in this room. This is a public room, not a private chat.", copy: "Copy room link", copied: "Link copied", close: "Close", error: "Could not copy. Select the link below." },
  es: { invite: "Descansa con un amigo", description: "Envía este enlace para encontrarse en esta sala pública. No es un chat privado.", copy: "Copiar enlace", copied: "Enlace copiado", close: "Cerrar", error: "No se pudo copiar. Selecciona el enlace." },
  ko: { invite: "친구랑 같이 피우기", description: "링크를 보내면 친구도 이 방으로 들어와. 둘만의 비밀방은 아니야.", copy: "방 링크 복사", copied: "링크 복사했어", close: "닫기", error: "복사하지 못했어. 아래 링크를 선택해 줘." },
  ja: { invite: "友だちと一服する", description: "リンクを送ると友だちもこの部屋へ。公開の部屋で、非公開チャットではありません。", copy: "リンクをコピー", copied: "コピーしました", close: "閉じる", error: "コピーできませんでした。下のリンクを選択してください。" },
  zh: { invite: "和朋友一起休息", description: "发送链接，让朋友进入这个公共房间。这不是私人聊天。", copy: "复制房间链接", copied: "链接已复制", close: "关闭", error: "无法复制。请选择下方链接。" },
  pt: { invite: "Faça uma pausa com um amigo", description: "Envie o link para se encontrarem nesta sala pública. Não é um chat privado.", copy: "Copiar link da sala", copied: "Link copiado", close: "Fechar", error: "Não foi possível copiar. Selecione o link abaixo." },
  de: { invite: "Mach Pause mit Freunden", description: "Teile den Link zu diesem öffentlichen Raum. Dies ist kein privater Chat.", copy: "Raumlink kopieren", copied: "Link kopiert", close: "Schließen", error: "Kopieren fehlgeschlagen. Wähle den Link unten aus." },
  fr: { invite: "Fais une pause avec un ami", description: "Envoie ce lien pour vous retrouver dans cette salle publique. Ce n’est pas un chat privé.", copy: "Copier le lien", copied: "Lien copié", close: "Fermer", error: "Impossible de copier. Sélectionne le lien ci-dessous." },
  tr: { invite: "Bir arkadaşınla mola ver", description: "Bu herkese açık odada buluşmak için bağlantıyı gönder. Özel sohbet değildir.", copy: "Oda bağlantısını kopyala", copied: "Bağlantı kopyalandı", close: "Kapat", error: "Kopyalanamadı. Aşağıdaki bağlantıyı seç." },
};

export function InviteFriends({ lang, roomSlug, onShare }: { lang: Lang; roomSlug: string; onShare: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<"idle" | "copied" | "error">("idle");
  const copy = COPY[lang];
  const url = roomInviteUrl(SITE_URL, roomSlug);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setStatus("copied");
      onShare();
    } catch {
      setStatus("error");
    }
  }

  return (
    <div className="order-last flex w-full justify-center" onClick={(event) => event.stopPropagation()}>
      <button type="button" onClick={() => { setStatus("idle"); dialog.current?.showModal(); }} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-sodium/50 bg-asphalt/80 px-5 py-2 text-sm font-semibold text-sodium shadow-lg backdrop-blur-md transition hover:bg-asphalt">
        <Users size={18} aria-hidden />{copy.invite}
      </button>
      <dialog ref={dialog} aria-labelledby="invite-title" aria-describedby="invite-description" className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-3xl border border-white/15 bg-asphalt p-6 text-mist shadow-2xl backdrop:bg-black/70" onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
        <div className="flex items-start justify-between gap-3">
          <h2 id="invite-title" className="text-xl font-semibold">{copy.invite}</h2>
          <button type="button" onClick={() => dialog.current?.close()} aria-label={copy.close} className="-mr-2 -mt-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-white/10"><X size={20} aria-hidden /></button>
        </div>
        <p id="invite-description" className="mt-3 text-sm leading-relaxed text-fog">{copy.description}</p>
        <div className="mt-5 grid grid-cols-2 gap-2">
          {socialShareLinks(url, copy.invite).map((social) => <a key={social.name} href={social.href} target="_blank" rel="noopener noreferrer" onClick={onShare} className="flex min-h-11 items-center justify-center rounded-xl border border-white/15 px-3 text-sm transition hover:bg-white/10">{social.name}</a>)}
          <button type="button" onClick={copyLink} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-sodium/40 px-3 text-sm text-sodium">{status === "copied" ? <Check size={16} aria-hidden /> : <LinkIcon size={16} aria-hidden />}{status === "copied" ? copy.copied : copy.copy}</button>
        </div>
        <p role="status" className="mt-3 text-sm text-fog">{status === "error" ? copy.error : status === "copied" ? copy.copied : ""}</p>
        <input aria-label={copy.copy} readOnly value={url} onFocus={(event) => event.target.select()} className="mt-2 w-full rounded-lg border border-white/15 bg-black/20 p-3 text-xs text-fog" />
        <div className="mt-3 flex justify-center"><ShareCard lang={lang} onShare={onShare} roomSlug={roomSlug} thought={null} /></div>
      </dialog>
    </div>
  );
}
