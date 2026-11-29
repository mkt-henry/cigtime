import test from "node:test";
import assert from "node:assert/strict";
import { roomInviteUrl, socialShareLinks } from "./share.ts";

test("friend invitation preserves each room destination", () => {
  for (const slug of ["rooftop", "let-it-out", "unsent-replies", "tiny-rants", "silent"]) {
    const url = new URL(roomInviteUrl("https://cigtime.com", slug));
    assert.equal(url.pathname, `/room/${slug}`);
    assert.equal(url.searchParams.get("utm_medium"), "friend_invite");
  }
});

test("social destinations receive the complete room URL and safely encoded text", () => {
  const url = roomInviteUrl("https://cigtime.com", "rooftop");
  const text = "친구 & 함께 #break";
  const links = socialShareLinks(url, text);
  assert.equal(links.length, 5);
  for (const link of links) {
    const target = new URL(link.href);
    const values = [...target.searchParams.values()];
    assert.ok(values.some((value) => value.includes(url)), link.name);
    assert.equal(target.protocol, "https:");
    if (["X", "WhatsApp", "Telegram"].includes(link.name)) assert.ok(values.some((value) => value.includes(text)));
  }
});
