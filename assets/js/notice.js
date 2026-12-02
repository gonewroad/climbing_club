/* ===========================================================
   notice.js — 공지 팝업 (메인 · 가입 페이지)
   내용은 data/notice.json 에서 고칩니다.

     show   false 면 띄우지 않습니다
     id     공지마다 다른 이름. 바꾸면 "오늘 하루 보지 않기"를 누른 사람에게도 다시 뜹니다
     until  이 날짜(YYYY-MM-DD)가 지나면 자동으로 띄우지 않습니다. 비워 두면 계속
     title  제목
     lines  본문 줄. "▪︎" 로 시작하면 항목, "*" 로 시작하면 작은 안내 글씨로 보입니다

   - "닫기": 이번 방문 동안 다시 뜨지 않습니다.
   - "오늘 하루 보지 않기": 오늘 자정까지 뜨지 않습니다.
   =========================================================== */

(function () {
  "use strict";

  if (!window.App) return;

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function today() {
    const d = new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  // 사생활 보호 모드 등에서 저장소를 못 쓰면 그냥 매번 띄웁니다.
  function read(store, key) {
    try {
      return window[store].getItem(key);
    } catch (err) {
      return null;
    }
  }

  function write(store, key, value) {
    try {
      window[store].setItem(key, value);
    } catch (err) {
      // 저장 못 해도 팝업은 닫힙니다.
    }
  }

  function linesOf(notice) {
    return (Array.isArray(notice.lines) ? notice.lines : [])
      .map(function (line) {
        return String(line).trim();
      })
      .filter(Boolean);
  }

  function shouldShow(notice, id) {
    if (!notice || notice.show === false) return false;
    if (!notice.title && !linesOf(notice).length) return false;
    if (notice.until && today() > String(notice.until)) return false;
    if (read("sessionStorage", "notice-closed:" + id)) return false;
    if (read("localStorage", "notice-skip:" + id) === today()) return false;
    return true;
  }

  function lineClass(line) {
    if (/^[▪•·]/.test(line)) return "notice__item";
    if (/^\*/.test(line)) return "notice__fine";
    return "notice__text";
  }

  function open(notice, id) {
    const lastFocused = document.activeElement;

    const overlay = document.createElement("div");
    overlay.className = "notice";

    const box = document.createElement("div");
    box.className = "notice__box";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", "notice-title");

    const title = document.createElement("h2");
    title.className = "notice__title";
    title.id = "notice-title";
    title.textContent = notice.title || "공지";
    box.appendChild(title);

    const body = document.createElement("div");
    body.className = "notice__body";
    linesOf(notice).forEach(function (line) {
      const p = document.createElement("p");
      p.className = lineClass(line);
      p.textContent = line;
      body.appendChild(p);
    });
    box.appendChild(body);

    const actions = document.createElement("div");
    actions.className = "notice__actions";

    const skip = document.createElement("button");
    skip.type = "button";
    skip.className = "notice__skip";
    skip.textContent = "오늘 하루 보지 않기";

    const close = document.createElement("button");
    close.type = "button";
    close.className = "btn btn--primary notice__close";
    close.textContent = "닫기";

    actions.append(skip, close);
    box.appendChild(actions);
    overlay.appendChild(box);

    function dismiss() {
      write("sessionStorage", "notice-closed:" + id, "1");
      overlay.remove();
      document.body.classList.remove("is-locked");
      document.removeEventListener("keydown", onKey);
      if (lastFocused && typeof lastFocused.focus === "function") lastFocused.focus();
    }

    function onKey(event) {
      if (event.key === "Escape") dismiss();
      // 팝업 안에서만 Tab 이 돌게 합니다.
      if (event.key === "Tab") {
        const first = skip;
        const last = close;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }

    skip.addEventListener("click", function () {
      write("localStorage", "notice-skip:" + id, today());
      dismiss();
    });
    close.addEventListener("click", dismiss);
    // 팝업 바깥(어두운 부분)을 누르면 닫습니다.
    overlay.addEventListener("click", function (event) {
      if (event.target === overlay) dismiss();
    });
    document.addEventListener("keydown", onKey);

    document.body.appendChild(overlay);
    document.body.classList.add("is-locked");
    close.focus();
  }

  window.App.getJSON("data/notice.json").then(function (notice) {
    if (!notice) return;
    const id = String(notice.id || notice.title || "notice");
    if (shouldShow(notice, id)) open(notice, id);
  });
})();
