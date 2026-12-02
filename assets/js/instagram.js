/* ===========================================================
   instagram.js — 인스타 섹션에 최근 게시물 표시
   게시물 목록(data/instagram.json)은 배포할 때 Feedframer 에서 가져와 만듭니다
   (scripts/instagram-from-feedframer.mjs). Feedframer 키는 사이트에 올라가지 않습니다.

   - 인스타 섹션 근처까지 스크롤했을 때만 불러옵니다 (원본 사진이 큼).
   - 목록이 비었거나 불러오기에 실패하면 HTML 의 자리표시 그림을 그대로 둡니다.
   =========================================================== */

(function () {
  "use strict";

  const BADGES = {
    VIDEO: "영상",
    CAROUSEL_ALBUM: "여러 장",
  };

  function isInstagramLink(url) {
    return /^https:\/\/(www\.)?instagram\.com\//.test(url || "");
  }

  function isHttps(url) {
    return /^https:\/\//.test(url || "");
  }

  /** 사진을 불러와 보고 성공한 것만 돌려줍니다. 실패하면 null. */
  function loadImage(src) {
    return new Promise(function (resolve) {
      const img = new Image();
      // 사진 서버에 어느 페이지에서 왔는지 보내지 않습니다.
      img.referrerPolicy = "no-referrer";
      img.decoding = "async";
      img.onload = function () {
        resolve(img);
      };
      img.onerror = function () {
        resolve(null);
      };
      img.src = src;
    });
  }

  /**
   * 앞에서부터 limit 개를 불러오고, 실패한 칸만큼 다음 게시물로 채웁니다.
   * 순서(최신순)는 유지합니다.
   */
  async function loadTiles(posts, limit) {
    const tiles = [];
    let index = 0;
    while (tiles.length < limit && index < posts.length) {
      const batch = posts.slice(index, index + (limit - tiles.length));
      index += batch.length;
      const results = await Promise.all(
        batch.map(function (post) {
          return loadImage(post.image).then(function (img) {
            return img ? { post: post, img: img } : null;
          });
        })
      );
      results.forEach(function (tile) {
        if (tile) tiles.push(tile);
      });
    }
    return tiles;
  }

  function buildTile(post, img) {
    const link = document.createElement("a");
    link.className = "insta__post";
    link.href = post.link;
    link.target = "_blank";
    link.rel = "noopener";

    img.alt = post.alt || "인스타그램 게시물";
    link.appendChild(img);

    const badge = BADGES[String(post.type || "").toUpperCase()];
    if (badge) {
      const tag = document.createElement("span");
      tag.className = "insta__badge";
      tag.textContent = badge;
      link.appendChild(tag);
    }
    return link;
  }

  async function render(target) {
    const list = await window.App.getJSON("data/instagram.json");
    const posts = (Array.isArray(list) ? list : []).filter(function (post) {
      return post && isInstagramLink(post.link) && isHttps(post.image);
    });
    if (!posts.length) return; // 자리표시 그림 유지

    const limit = Number(target.dataset.limit) || 4;
    const tiles = await loadTiles(posts, limit);
    if (!tiles.length) return;

    target.innerHTML = "";
    tiles.forEach(function (tile) {
      target.appendChild(buildTile(tile.post, tile.img));
    });
  }

  /** 화면 근처에 오면 한 번만 실행합니다. */
  function whenNear(node, callback) {
    if (!("IntersectionObserver" in window)) {
      callback();
      return;
    }
    const observer = new IntersectionObserver(
      function (entries) {
        if (!entries.some(function (entry) { return entry.isIntersecting; })) return;
        observer.disconnect();
        callback();
      },
      { rootMargin: "400px 0px" }
    );
    observer.observe(node);
  }

  const target = document.querySelector("[data-instagram]");
  if (target && window.App) {
    whenNear(target, function () {
      render(target);
    });
  }
})();
