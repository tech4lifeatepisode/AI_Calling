/*
 * Cara chat button for Episode websites. Add once per page:
 *   <script src="https://YOUR-SERVICE/assets/widget.js" data-test="true" defer></script>
 * data-test="true": the button only shows after opening a page with ?cara=1. Remove it to go live.
 * data-language="es" or "en": optional. Otherwise the page's own language is used.
 * data-position="left": optional. Keeps the button clear of another chat at the bottom right.
 */
(function () {
  "use strict";
  var script = document.currentScript;
  if (!script || window.__caraWidget) return;
  window.__caraWidget = true;

  var service = new URL(script.src).origin;
  var query = new URLSearchParams(window.location.search);

  if (script.dataset.test === "true") {
    try {
      if (query.get("cara") === "1") window.sessionStorage.setItem("cara-test", "1");
      if (window.sessionStorage.getItem("cara-test") !== "1") return;
    } catch (_error) {
      if (query.get("cara") !== "1") return;
    }
  }

  function language() {
    var value = script.dataset.language || query.get("lang") || document.documentElement.lang || "en";
    return value.toLowerCase().indexOf("es") === 0 ? "es" : "en";
  }

  // Only the kind of page and the stay are shared. Payment tokens, names and emails in the address never are.
  function pageDetails() {
    var current = new URLSearchParams(window.location.search);
    var section = (window.location.pathname.match(/\/(madrid|reservar|pago)(?=\/|$)/) || [])[1] || "home";
    var details = new URLSearchParams({ lang: language(), page: section });
    [
      ["checkIn", "checkIn"],
      ["checkOut", "checkOut"],
      ["people", "people"],
      ["sharingType", "room"],
    ].forEach(function (pair) {
      var value = section === "pago" ? null : current.get(pair[0]);
      if (value && value.length <= 40) details.set(pair[1], value);
    });
    return details.toString();
  }

  var labels = {
    en: { open: "Chat with Cara", close: "Close chat", title: "Chat with Cara, Episode's AI assistant" },
    es: { open: "Chatea con Cara", close: "Cerrar el chat", title: "Chat con Cara, la asistente de IA de Episode" },
  };

  function start() {
    var host = document.createElement("div");
    host.id = "cara-widget";
    var root = host.attachShadow({ mode: "open" });
    var style = document.createElement("style");
    var side = script.dataset.position === "left" ? "left" : "right";
    style.textContent =
      ":host{all:initial}" +
      "button{position:fixed;" + side + ":20px;bottom:20px;z-index:2147483000;display:flex;align-items:center;gap:8px;min-height:52px;padding:0 20px;border:0;border-radius:26px;background:#25449f;color:#fff;font:600 15px/1 system-ui,-apple-system,'Segoe UI',sans-serif;cursor:pointer;box-shadow:0 6px 24px rgba(0,0,0,.24)}" +
      "button:hover{background:#1c3580}" +
      "button:focus-visible{outline:3px solid #fff;box-shadow:0 0 0 6px #25449f}" +
      "svg{width:20px;height:20px;flex:none}" +
      "iframe{position:fixed;" + side + ":20px;bottom:84px;z-index:2147483000;width:390px;height:min(640px,calc(100vh - 104px));border:0;border-radius:16px;background:#fff;box-shadow:0 12px 48px rgba(0,0,0,.28)}" +
      "iframe[hidden]{display:none}" +
      "@media (max-width:520px){iframe{inset:0;width:100%;height:100%;height:100dvh;border-radius:0}button.open{display:none}}" +
      "@media print{:host{display:none}}";

    var button = document.createElement("button");
    button.type = "button";
    button.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H4l2-3.2A8 8 0 1 1 21 12Z"/></svg><span></span>';
    var label = button.querySelector("span");
    var frame = null;

    function update(open) {
      label.textContent = open ? labels[language()].close : labels[language()].open;
      button.setAttribute("aria-expanded", String(open));
      button.className = open ? "open" : "";
    }
    function toggle(open) {
      if (open && !frame) {
        frame = document.createElement("iframe");
        frame.src = service + "/widget?" + pageDetails();
        frame.title = labels[language()].title;
        frame.referrerPolicy = "origin";
        root.appendChild(frame);
      }
      if (frame) frame.hidden = !open;
      update(open);
      if (open) {
        frame.focus();
        frame.contentWindow.postMessage({ type: "cara:opened" }, service);
      } else {
        button.focus();
      }
    }

    button.addEventListener("click", function () {
      toggle(!frame || frame.hidden);
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && frame && !frame.hidden) toggle(false);
    });
    window.addEventListener("message", function (event) {
      if (frame && event.origin === service && event.source === frame.contentWindow && event.data && event.data.type === "cara:close") {
        toggle(false);
      }
    });

    // A site can change data-language when the visitor switches language.
    new MutationObserver(function () {
      update(Boolean(frame && !frame.hidden));
    }).observe(script, { attributes: true, attributeFilter: ["data-language"] });

    update(false);
    root.append(style, button);
    document.body.appendChild(host);
  }

  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
