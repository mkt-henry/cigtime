export function roomInviteUrl(siteUrl: string, roomSlug: string) {
  const url = new URL(`/room/${encodeURIComponent(roomSlug)}`, siteUrl);
  url.searchParams.set("utm_source", "share");
  url.searchParams.set("utm_medium", "friend_invite");
  return url.toString();
}

export function socialShareLinks(url: string, text: string) {
  const u = encodeURIComponent(url);
  const t = encodeURIComponent(text);
  return [
    { name: "X", href: `https://twitter.com/intent/tweet?text=${t}&url=${u}` },
    { name: "Facebook", href: `https://www.facebook.com/sharer/sharer.php?u=${u}` },
    { name: "WhatsApp", href: `https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}` },
    { name: "Telegram", href: `https://t.me/share/url?url=${u}&text=${t}` },
    { name: "LINE", href: `https://social-plugins.line.me/lineit/share?url=${u}` },
  ];
}
