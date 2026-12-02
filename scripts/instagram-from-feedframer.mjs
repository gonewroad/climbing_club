/* ===========================================================
   instagram-from-feedframer.mjs — 동아리 인스타 최근 게시물로 data/instagram.json 을 만듭니다.
   배포 워크플로(.github/workflows/deploy-pages.yml)가 배포 직전에 실행하며,
   결과는 배포되는 사이트에만 들어가고 저장소에는 커밋하지 않습니다.

   - Feedframer 키(저장소 Secret)는 이 스크립트에서만 씁니다. 사이트에는 키가 올라가지
     않고, 게시물 링크·사진 주소·종류·설명만 올라갑니다.
   - Feedframer 무료 플랜은 하루 한 번 인스타를 확인하므로, 배포 때(그리고 6시간마다)
     가져와도 새 게시물이 늦게 뜨는 일은 없습니다.
   - 가져오지 못하면 지금 사이트에 떠 있는 게시물을 그대로 씁니다. 배포는 막지 않습니다.

   환경 변수
     FEEDFRAMER_API_KEY   Feedframer API 토큰 (저장소 Secret)
     LIVE_INSTAGRAM_URL   (선택) 지금 사이트의 data/instagram.json 주소. 실패 시 이걸 유지합니다.
     FEEDFRAMER_API_URL   (선택) 테스트용. 주면 이 주소에서 게시물을 읽습니다.
   =========================================================== */

import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const OUT_FILE = "data/instagram.json";
const MAX_POSTS = 12;
const API_URL = process.env.FEEDFRAMER_API_URL || "https://feedframer.com/api/v1/me";

function warn(message) {
  console.log("::warning::" + message);
}

/* ---------- 게시물 정리 ---------- */

function isImageUrl(url) {
  if (!/^https:\/\//.test(url || "")) return false;
  try {
    // 여러 장 게시물의 첫 장이 영상이면 mediaUrl 이 영상 파일입니다.
    return !/\.(mp4|mov|webm)$/i.test(new URL(url).pathname);
  } catch (err) {
    return false;
  }
}

function imageOf(post) {
  const type = String(post.mediaType || "").toUpperCase();
  const candidates = type === "VIDEO" ? [post.thumbnailUrl] : [post.mediaUrl, post.thumbnailUrl];
  return candidates.find(isImageUrl) || "";
}

function altOf(post) {
  const text = String(post.altText || post.caption || "").replace(/\s+/g, " ").trim();
  if (!text) return "인스타그램 게시물";
  return text.length > 100 ? text.slice(0, 99) + "…" : text;
}

/** Feedframer 응답에서 사이트에 필요한 것만 남깁니다. */
export function toPosts(feed) {
  const posts = Array.isArray(feed && feed.posts) ? feed.posts : [];
  return posts
    .filter((post) => /^https:\/\/(www\.)?instagram\.com\//.test(post.permalink || "") && imageOf(post))
    .slice(0, MAX_POSTS)
    .map((post) => ({
      link: post.permalink,
      image: imageOf(post),
      type: String(post.mediaType || "").toUpperCase(),
      alt: altOf(post),
    }));
}

/* ---------- 실패하면 지금 사이트의 게시물 유지 ---------- */

async function write(list) {
  await writeFile(OUT_FILE, JSON.stringify(list, null, 2) + "\n", "utf8");
}

async function keepCurrent(reason) {
  warn(`인스타 게시물을 가져오지 못했습니다 (${reason}). 지금 사이트의 게시물을 그대로 씁니다.`);

  const live = (process.env.LIVE_INSTAGRAM_URL || "").trim();
  if (live) {
    try {
      const res = await fetch(live, { signal: AbortSignal.timeout(15000) });
      const list = res.ok ? await res.json() : null;
      if (Array.isArray(list) && list.length) {
        await write(list);
        console.log(`사이트에 떠 있던 게시물 ${list.length}개를 유지합니다.`);
        return;
      }
    } catch (err) {
      // 사이트 게시물도 못 읽으면 빈 목록 → 인스타 섹션에 자리표시 그림이 보입니다.
    }
  }
  await write([]);
  console.log("인스타 섹션에 자리표시 그림이 보입니다.");
}

/* ---------- 실행 ---------- */

async function main() {
  const key = (process.env.FEEDFRAMER_API_KEY || "").replace(/\s+/g, "");
  if (!key) {
    warn("FEEDFRAMER_API_KEY 가 없어 인스타 섹션에 자리표시 그림이 보입니다.");
    await write([]);
    return;
  }

  const url = new URL(API_URL);
  url.searchParams.set("api_key", key);

  let feed;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) return keepCurrent(`Feedframer 응답 ${res.status}`);
    feed = await res.json();
  } catch (err) {
    return keepCurrent("Feedframer 에 연결하지 못함");
  }

  const posts = toPosts(feed);
  if (!posts.length) return keepCurrent("보여줄 게시물이 없음");

  await write(posts);
  console.log(`인스타 게시물 ${posts.length}개를 넣었습니다.`);
}

// 테스트에서 import 할 때는 실행하지 않습니다.
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((err) => keepCurrent(err.message));
}
